// A model test of `DevicePreferences`: random sequences of `setPreferred` and
// `deprioritize`, in one tab or in two tabs that share the storage.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DevicePreferences } from "../../effect/client/DevicePreferences";
import { makeDevice } from "../fakes/FakeMedia";

import type {
  DeviceReference,
  PreferenceStorage
} from "../../effect/client/DevicePreferences";

class FakeStorage {
  readonly items = new Map<string, string>();
  private readonly events = new EventTarget();

  readonly storage: PreferenceStorage = {
    getItem: (key) => this.items.get(key) ?? null,
    setItem: (key, value) => {
      this.items.set(key, value);
    },
    changes: Stream.fromEventListener(this.events, "storage"),
    notify: () => this.events.dispatchEvent(new Event("storage"))
  };
}

const kinds = ["audioinput", "audiooutput", "videoinput"] as const;

type Command = {
  readonly tab: 0 | 1;
  readonly action: "setPreferred" | "deprioritize";
  readonly device: MediaDeviceInfo;
};

const device = fc
  .record({
    kind: fc.constantFrom(...kinds),
    label: fc.constantFrom("A", "B", "C", "", "Virtual")
  })
  .map(({ kind, label }) => makeDevice(kind, label));

const command = (tabs: 1 | 2): fc.Arbitrary<Command> =>
  fc.record({
    tab:
      tabs === 1
        ? fc.constant(0 as const)
        : fc.constantFrom(0 as const, 1 as const),
    action: fc.constantFrom("setPreferred" as const, "deprioritize" as const),
    device
  });

interface KindModel {
  preferred: DeviceReference | undefined;
  choices: readonly DeviceReference[];
  deprioritized: DeviceReference[];
}

const same = (a: DeviceReference, b: DeviceReference) =>
  a.kind === b.kind && a.deviceId === b.deviceId;

/** What the documentation of `DevicePreferences` says. */
function model(commands: ReadonlyArray<Command>) {
  const state = new Map<MediaDeviceKind, KindModel>(
    kinds.map((kind) => [
      kind,
      { preferred: undefined, choices: [], deprioritized: [] }
    ])
  );
  for (const { action, device } of commands) {
    const entry = state.get(device.kind);
    if (!device.label || entry === undefined) continue;
    const reference = {
      kind: device.kind,
      label: device.label,
      deviceId: device.deviceId
    };
    entry.deprioritized = entry.deprioritized.filter(
      (item) => !same(item, reference)
    );
    if (action === "setPreferred") {
      entry.preferred = reference;
      entry.choices = [
        reference,
        ...entry.choices.filter((item) => !same(item, reference))
      ];
    } else entry.deprioritized.push(reference);
  }
  return state;
}

const read = Effect.gen(function* () {
  const preferences = yield* DevicePreferences;
  const result = new Map<MediaDeviceKind, KindModel>();
  for (const kind of kinds) {
    result.set(kind, {
      choices: (yield* preferences.ranking(kind).get).choices,
      preferred: yield* preferences.preferred(kind).get,
      deprioritized: (yield* preferences.deprioritized(kind).get).map(
        ({ kind, label, deviceId }) => ({
          kind,
          label,
          ...(deviceId ? { deviceId } : {})
        })
      )
    });
  }
  return result;
});

/** Lets the fibers that follow the storage run. */
const settle = Effect.promise<void>(
  () => new Promise((resolve) => setTimeout(resolve, 0))
);

const tabs = (storage: FakeStorage) =>
  Effect.gen(function* () {
    const layer = Layer.fresh(DevicePreferences.layerStorage(storage.storage));
    const first = yield* Layer.build(layer);
    const second = yield* Layer.build(layer);
    yield* settle;
    return [first, second] as const;
  });

const runCommands = (storage: FakeStorage, commands: ReadonlyArray<Command>) =>
  Effect.gen(function* () {
    const contexts = yield* tabs(storage);
    for (const { tab, action, device } of commands) {
      yield* Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences[action](device);
      }).pipe(Effect.provide(contexts[tab]));
      yield* settle;
    }
    return {
      first: yield* read.pipe(Effect.provide(contexts[0])),
      second: yield* read.pipe(Effect.provide(contexts[1])),
      reloaded: yield* read.pipe(
        Effect.provide(DevicePreferences.layerStorage(storage.storage))
      )
    };
  }).pipe(Effect.scoped);

describe("DevicePreferences (model)", () => {
  it("one tab has the values of the model, and a new page reads the same values", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command(1), { maxLength: 10 }),
        async (commands) => {
          const storage = new FakeStorage();
          const { first, reloaded } = await Effect.runPromise(
            runCommands(storage, commands)
          );
          expect(first).toEqual(model(commands));
          expect(reloaded).toEqual(model(commands));
        }
      ),
      { numRuns: 200 }
    );
  });

  it("two tabs that take turns agree with the model", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command(2), { maxLength: 10 }),
        async (commands) => {
          const storage = new FakeStorage();
          const { first, second, reloaded } = await Effect.runPromise(
            runCommands(storage, commands)
          );
          expect(first).toEqual(model(commands));
          expect(second).toEqual(model(commands));
          expect(reloaded).toEqual(model(commands));
        }
      ),
      { numRuns: 200 }
    );
  });
});
