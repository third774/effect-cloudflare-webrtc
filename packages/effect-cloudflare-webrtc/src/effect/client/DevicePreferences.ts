import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as Clock from "effect/Clock";
import { resolveDevice, type DeviceFailure } from "./internal/devicePriority";

import type { Subscribable } from "./Subscribable";
import type { DeviceReference } from "./internal/devicePriority";

export type { DeviceFailure, DeviceReference } from "./internal/devicePriority";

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

export interface DeviceRanking {
  readonly choices: readonly DeviceReference[];
  readonly deprioritized: readonly DeviceFailure[];
}

type Preferences = Readonly<Record<MediaDeviceKind, DeviceRanking>>;

const minute = 60_000;
const day = 24 * 60 * minute;
const kinds = ["audioinput", "audiooutput", "videoinput"] as const;

const preferredKey = (kind: MediaDeviceKind) =>
  `effect-cloudflare-webrtc:${kind}-preferred-device`;
const deprioritizedKey = (kind: MediaDeviceKind) =>
  `effect-cloudflare-webrtc:${kind}-deprioritized-devices`;

const isKind = (value: unknown): value is MediaDeviceKind =>
  kinds.some((kind) => kind === value);

// Older records may contain only kind and label.
function toReference(value: unknown): DeviceReference | undefined {
  if (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "label" in value &&
    isKind(value.kind) &&
    typeof value.label === "string"
  ) {
    return {
      kind: value.kind,
      label: value.label,
      ...("deviceId" in value &&
      typeof value.deviceId === "string" &&
      value.deviceId
        ? { deviceId: value.deviceId }
        : {})
    };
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
  const saved = readJson(storage, preferredKey(kind));
  const history =
    typeof saved === "object" &&
    saved &&
    "history" in saved &&
    Array.isArray(saved.history)
      ? saved.history
      : [];
  const choices = [saved, ...history]
    .map(toReference)
    .filter((r): r is DeviceReference => r?.kind === kind && !!r.label);
  return {
    choices,
    deprioritized: Array.isArray(list)
      ? list.flatMap((item) => {
          const ref = toReference(item);
          if (
            ref?.kind !== kind ||
            !Number.isFinite(item.retryAt) ||
            !Number.isSafeInteger(item.failures) ||
            item.failures < 1
          )
            return [];
          return [
            {
              ...ref,
              retryAt: Number(item.retryAt),
              failures: Number(item.failures)
            }
          ];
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
  value: DeviceRanking
) {
  try {
    const [first, ...history] = value.choices;
    if (first) {
      storage.setItem(
        preferredKey(kind),
        JSON.stringify({ ...first, history })
      );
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
) =>
  a?.kind === b?.kind && a?.label === b?.label && a?.deviceId === b?.deviceId;
const sameFailures = (
  a: readonly DeviceFailure[],
  b: readonly DeviceFailure[]
) =>
  a.length === b.length &&
  a.every(
    (f, i) =>
      sameReference(f, b[i]) &&
      f.retryAt === b[i]?.retryAt &&
      f.failures === b[i]?.failures
  );
const sameRanking = (a: DeviceRanking, b: DeviceRanking) =>
  a.choices.length === b.choices.length &&
  a.choices.every((r, i) => sameReference(r, b.choices[i])) &&
  sameFailures(a.deprioritized, b.deprioritized);
const samePreferences = (a: Preferences, b: Preferences) =>
  kinds.every((kind) => sameRanking(a[kind], b[kind]));
const reference = (device: MediaDeviceInfo): DeviceReference => ({
  kind: device.kind,
  label: device.label,
  ...(device.deviceId ? { deviceId: device.deviceId } : {})
});
type Change = (
  device: MediaDeviceInfo,
  devices?: readonly MediaDeviceInfo[]
) => Effect.Effect<void>;
/** The preferred device and the deprioritized devices of the user. */
export class DevicePreferences extends Context.Service<
  DevicePreferences,
  {
    readonly ranking: (kind: MediaDeviceKind) => Subscribable<DeviceRanking>;
    readonly recovered: Change;
    /** Most recent explicit choice. */
    readonly preferred: (
      kind: MediaDeviceKind
    ) => Subscribable<DeviceReference | undefined>;
    /** Recorded failures, including expired entries retained for backoff. See ranking for retry times. */
    readonly deprioritized: (
      kind: MediaDeviceKind
    ) => Subscribable<ReadonlyArray<DeviceFailure>>;
    /** Also removes the device from the deprioritized devices. */
    readonly setPreferred: Change;
    readonly deprioritize: Change;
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
      f: (value: DeviceRanking) => DeviceRanking
    ) =>
      SubscriptionRef.update(state, (current) => {
        const next = f(current[kind]);
        write(storage, kind, next);
        return { ...current, [kind]: next };
      });

    const change =
      (action: "select" | "fail" | "recover"): Change =>
      (device, available) => {
        if (!device.label) return Effect.void;
        const ref = reference(device);
        const matches = (item: DeviceReference) =>
          (item.deviceId && item.deviceId === ref.deviceId) ||
          ((available !== undefined || !item.deviceId) &&
            resolveDevice(available ?? [device], item)?.deviceId ===
              device.deviceId);
        return Effect.flatMap(Clock.currentTimeMillis, (now) =>
          update(device.kind, (value) => {
            const previous = value.deprioritized.find(matches);
            const deprioritized = value.deprioritized.filter(
              (item) => !matches(item) && item.retryAt + day > now
            );
            if (action === "fail") {
              const failures =
                (previous && previous.retryAt + day > now
                  ? previous.failures
                  : 0) + 1;
              deprioritized.push({
                ...ref,
                failures,
                retryAt: now + Math.min(day, minute * 2 ** (failures - 1))
              });
            }
            return {
              choices:
                action === "select"
                  ? [ref, ...value.choices.filter((item) => !matches(item))]
                  : value.choices,
              deprioritized
            };
          })
        );
      };
    return DevicePreferences.of({
      ranking: (kind) => ({
        get: Effect.map(SubscriptionRef.get(state), (all) => all[kind]),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.map((all) => all[kind]),
          Stream.changesWith(sameRanking)
        )
      }),
      preferred: (kind) => ({
        get: Effect.map(
          SubscriptionRef.get(state),
          (all) => all[kind].choices[0]
        ),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.map((all) => all[kind].choices[0]),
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
          Stream.changesWith(sameFailures)
        )
      }),
      setPreferred: change("select"),
      deprioritize: change("fail"),
      recovered: change("recover")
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
