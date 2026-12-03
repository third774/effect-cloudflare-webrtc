import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { matchesDevice } from "./internal/devicePriority";

import type { Subscribable } from "./Subscribable";
import type { DeviceReference } from "./internal/devicePriority";

export type { DeviceReference } from "./internal/devicePriority";

/** Where the preferences are kept. The default is `localStorage`. */
export interface PreferenceStorage {
  /** Can throw. */
  readonly getItem: (key: string) => string | null;
  /** Can throw. */
  readonly setItem: (key: string, value: string) => void;
  /** Each change that a different tab or a different instance made. */
  readonly changes: Stream.Stream<unknown>;
  /** Tells the other instances of this page about a change. */
  readonly notify: () => void;
}

interface KindPreferences {
  readonly preferred: DeviceReference | undefined;
  readonly deprioritized: ReadonlyArray<DeviceReference>;
}

type Preferences = Readonly<Record<MediaDeviceKind, KindPreferences>>;

const kinds = ["audioinput", "audiooutput", "videoinput"] as const;

const preferredKey = (kind: MediaDeviceKind) =>
  `effect-cloudflare-webrtc:${kind}-preferred-device`;
const deprioritizedKey = (kind: MediaDeviceKind) =>
  `effect-cloudflare-webrtc:${kind}-deprioritized-devices`;

const isKind = (value: unknown): value is MediaDeviceKind =>
  kinds.some((kind) => kind === value);

// Version 0 kept the full `MediaDeviceInfo`. Only kind and label are used.
function toReference(value: unknown): DeviceReference | undefined {
  if (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "label" in value &&
    isKind(value.kind) &&
    typeof value.label === "string"
  ) {
    return { kind: value.kind, label: value.label };
  }
  return undefined;
}

function readJson(storage: PreferenceStorage, key: string): unknown {
  try {
    const item = storage.getItem(key);
    return item === null ? undefined : JSON.parse(item);
  } catch {
    return undefined;
  }
}

function read(storage: PreferenceStorage, kind: MediaDeviceKind) {
  const list = readJson(storage, deprioritizedKey(kind));
  return {
    preferred: toReference(readJson(storage, preferredKey(kind))),
    deprioritized: Array.isArray(list)
      ? list.flatMap((item) => {
          const reference = toReference(item);
          return reference === undefined ? [] : [reference];
        })
      : []
  };
}

const readAll = (storage: PreferenceStorage): Preferences => ({
  audioinput: read(storage, "audioinput"),
  audiooutput: read(storage, "audiooutput"),
  videoinput: read(storage, "videoinput")
});

function write(
  storage: PreferenceStorage,
  kind: MediaDeviceKind,
  value: KindPreferences
) {
  try {
    if (value.preferred !== undefined) {
      storage.setItem(preferredKey(kind), JSON.stringify(value.preferred));
    }
    storage.setItem(
      deprioritizedKey(kind),
      JSON.stringify(value.deprioritized)
    );
    storage.notify();
  } catch {
    // The storage is not available. The preferences stay in memory.
  }
}

const sameReference = (
  a: DeviceReference | undefined,
  b: DeviceReference | undefined
) => a?.kind === b?.kind && a?.label === b?.label;

const sameReferences = (
  a: ReadonlyArray<DeviceReference>,
  b: ReadonlyArray<DeviceReference>
) =>
  a.length === b.length &&
  a.every((item, index) => sameReference(item, b[index]));

const samePreferences = (a: Preferences, b: Preferences) =>
  kinds.every(
    (kind) =>
      sameReference(a[kind].preferred, b[kind].preferred) &&
      sameReferences(a[kind].deprioritized, b[kind].deprioritized)
  );

const reference = (device: MediaDeviceInfo): DeviceReference => ({
  kind: device.kind,
  label: device.label
});

/** The preferred device and the deprioritized devices of the user. */
export class DevicePreferences extends Context.Service<
  DevicePreferences,
  {
    /** The device that is tried first. */
    readonly preferred: (
      kind: MediaDeviceKind
    ) => Subscribable<DeviceReference | undefined>;
    /** The devices that are tried after the others. */
    readonly deprioritized: (
      kind: MediaDeviceKind
    ) => Subscribable<ReadonlyArray<DeviceReference>>;
    /** Also removes the device from the deprioritized devices. */
    readonly setPreferred: (device: MediaDeviceInfo) => Effect.Effect<void>;
    readonly deprioritize: (device: MediaDeviceInfo) => Effect.Effect<void>;
  }
>()("effect-cloudflare-webrtc/DevicePreferences") {
  static layerStorage = (
    storage: PreferenceStorage
  ): Layer.Layer<DevicePreferences> =>
    Layer.effect(DevicePreferences, make(storage));

  /** The preferences are lost when the page closes. */
  static layerMemory: Layer.Layer<DevicePreferences> = Layer.effect(
    DevicePreferences,
    Effect.suspend(() => make(memoryStorage()))
  );

  /**
   * Keeps the preferences in `localStorage`, and follows the changes of
   * other tabs. If `localStorage` is not available, the preferences stay in
   * memory.
   */
  static layerLocalStorage: Layer.Layer<DevicePreferences> = Layer.effect(
    DevicePreferences,
    Effect.suspend(() => make(browserStorage))
  );
}

const make = (storage: PreferenceStorage) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make(readAll(storage));

    yield* storage.changes.pipe(
      Stream.runForEach(() =>
        SubscriptionRef.update(state, (current) => {
          const next = readAll(storage);
          return samePreferences(current, next) ? current : next;
        })
      ),
      Effect.forkScoped
    );

    const update = (
      kind: MediaDeviceKind,
      f: (value: KindPreferences) => KindPreferences
    ) =>
      SubscriptionRef.update(state, (current) => {
        const next = f(current[kind]);
        write(storage, kind, next);
        return { ...current, [kind]: next };
      });

    return DevicePreferences.of({
      preferred: (kind) => ({
        get: Effect.map(
          SubscriptionRef.get(state),
          (all) => all[kind].preferred
        ),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.map((all) => all[kind].preferred),
          Stream.changesWith(sameReference)
        )
      }),
      deprioritized: (kind) => ({
        get: Effect.map(
          SubscriptionRef.get(state),
          (all) => all[kind].deprioritized
        ),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.map((all) => all[kind].deprioritized),
          Stream.changesWith(sameReferences)
        )
      }),
      setPreferred: (device) =>
        update(device.kind, (value) => ({
          preferred: reference(device),
          deprioritized: value.deprioritized.filter(
            (item) => !matchesDevice(item, device)
          )
        })),
      deprioritize: (device) =>
        update(device.kind, (value) => ({
          preferred: value.preferred,
          deprioritized: value.deprioritized
            .filter((item) => !matchesDevice(item, device))
            .concat(reference(device))
        }))
    });
  });

const memoryStorage = (): PreferenceStorage => {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    changes: Stream.never,
    notify: () => {}
  };
};

const browserStorage: PreferenceStorage = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  changes: Stream.suspend(() => Stream.fromEventListener(window, "storage")),
  // The browser sends the `storage` event only to other tabs.
  notify: () => window.dispatchEvent(new Event("storage"))
};
