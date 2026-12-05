import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { DevicePreferences } from "../effect/client/DevicePreferences";
import {
  rankDevices,
  sortByPriority
} from "../effect/client/internal/devicePriority";
import { makeDevice } from "./fakes/FakeMedia";
import { advance, eventuallyEffect } from "./helpers";

import type { PreferenceStorage } from "../effect/client/DevicePreferences";

/** A storage that two instances can share, as two tabs share `localStorage`. */
class FakeStorage {
  readonly items = new Map<string, string>();
  available = true;
  private readonly events = new EventTarget();

  readonly storage: PreferenceStorage = {
    getItem: (key) => {
      if (!this.available) throw new Error("SecurityError");
      return this.items.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (!this.available) throw new Error("SecurityError");
      this.items.set(key, value);
    },
    changes: Stream.fromEventListener(this.events, "storage"),
    notify: () => this.events.dispatchEvent(new Event("storage"))
  };
}

const builtIn = makeDevice("audioinput", "Built-in Microphone");
const headset = makeDevice("audioinput", "Headset");
const usb = makeDevice("audioinput", "USB Microphone");
const camera = makeDevice("videoinput", "Camera");

const labels = (devices: ReadonlyArray<{ readonly label: string }>) =>
  devices.map((device) => device.label);

describe("DevicePreferences", () => {
  it.effect(
    "PREF-01 the preferred device is kept in the storage with the key of version 0",
    () => {
      const fake = new FakeStorage();
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.setPreferred(headset);
        expect(yield* preferences.preferred("audioinput").get).toEqual({
          kind: "audioinput",
          label: "Headset",
          deviceId: headset.deviceId
        });
        expect(yield* preferences.preferred("videoinput").get).toBeUndefined();
        expect(
          JSON.parse(
            fake.items.get(
              "effect-cloudflare-webrtc:audioinput-preferred-device"
            ) ?? ""
          )
        ).toEqual({
          kind: "audioinput",
          label: "Headset",
          deviceId: headset.deviceId,
          history: []
        });
      }).pipe(Effect.provide(DevicePreferences.layerStorage(fake.storage)));
    }
  );

  it.effect("PREF-01 a value that version 0 stored is read", () => {
    const fake = new FakeStorage();
    fake.items.set(
      "effect-cloudflare-webrtc:videoinput-preferred-device",
      JSON.stringify(camera)
    );
    fake.items.set(
      "effect-cloudflare-webrtc:audioinput-deprioritized-devices",
      JSON.stringify([usb, "not a device"])
    );
    return Effect.gen(function* () {
      const preferences = yield* DevicePreferences;
      expect(yield* preferences.preferred("videoinput").get).toEqual({
        kind: "videoinput",
        label: "Camera",
        deviceId: camera.deviceId
      });
      expect(yield* preferences.deprioritized("audioinput").get).toEqual([]);
    }).pipe(Effect.provide(DevicePreferences.layerStorage(fake.storage)));
  });

  it.effect(
    "PREF-03 BUG-24 a deprioritized device is added, and the others stay",
    () =>
      Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.deprioritize(usb);
        yield* preferences.deprioritize(headset);
        yield* preferences.deprioritize(usb);
        expect(
          labels(yield* preferences.deprioritized("audioinput").get)
        ).toEqual(["Headset", "USB Microphone"]);
      }).pipe(Effect.provide(DevicePreferences.layerMemory))
  );

  it.effect(
    "PREF-04 BUG-24 the preferred device is removed from the deprioritized devices, and the others stay",
    () =>
      Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.deprioritize(usb);
        yield* preferences.deprioritize(headset);
        yield* preferences.setPreferred(usb);
        expect(
          labels(yield* preferences.deprioritized("audioinput").get)
        ).toEqual(["Headset"]);
      }).pipe(Effect.provide(DevicePreferences.layerMemory))
  );

  it.effect("BUG-47 selecting a failed device again makes it first", () =>
    Effect.gen(function* () {
      const preferences = yield* DevicePreferences;
      yield* preferences.setPreferred(builtIn);
      yield* preferences.deprioritize(builtIn);
      const priority = Effect.gen(function* () {
        return sortByPriority(
          [builtIn, headset],
          yield* preferences.preferred("audioinput").get,
          yield* preferences.deprioritized("audioinput").get
        );
      });
      expect(labels(yield* priority)).toEqual([
        "Headset",
        "Built-in Microphone"
      ]);
      yield* preferences.setPreferred(builtIn);
      expect(labels(yield* priority)).toEqual([
        "Built-in Microphone",
        "Headset"
      ]);
    }).pipe(Effect.provide(DevicePreferences.layerMemory))
  );

  it.effect(
    "PREF-06 a change is seen by a different instance on the same storage",
    () => {
      const fake = new FakeStorage();
      const layer = DevicePreferences.layerStorage(fake.storage);
      return Effect.gen(function* () {
        const instance = Layer.build(Layer.fresh(layer)).pipe(
          Effect.map(Context.get(DevicePreferences))
        );
        const first = yield* instance;
        const second = yield* instance;
        yield* advance(1);
        yield* first.setPreferred(headset);
        const seen = yield* eventuallyEffect(
          second.preferred("audioinput").get
        );
        expect(seen.label).toBe("Headset");
      });
    }
  );

  it.effect(
    "PREF-07 with no storage, the preferences are kept in memory",
    () => {
      const fake = new FakeStorage();
      fake.available = false;
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.setPreferred(headset);
        yield* preferences.deprioritize(usb);
        expect((yield* preferences.preferred("audioinput").get)?.label).toBe(
          "Headset"
        );
        expect(
          labels(yield* preferences.deprioritized("audioinput").get)
        ).toEqual(["USB Microphone"]);
      }).pipe(Effect.provide(DevicePreferences.layerStorage(fake.storage)));
    }
  );
});

describe("sortByPriority", () => {
  const reference = (device: MediaDeviceInfo) => ({
    kind: device.kind,
    label: device.label
  });

  it("distinguishes identical labels and ignores ambiguous legacy choices", () => {
    const other = makeDevice("audioinput", headset.label, "other");
    const devices = [headset, other];
    expect(sortByPriority(devices, other, [])).toEqual([other, headset]);
    expect(sortByPriority(devices, undefined, [headset])).toEqual([
      other,
      headset
    ]);
    expect(
      rankDevices(devices, [reference(headset)], []).map((d) => d.reason)
    ).toEqual(["default", "default"]);
  });
  it.effect(
    "remembers explicit choices in order and doubles the cooldown until recovery",
    () =>
      Effect.gen(function* () {
        const prefs = yield* DevicePreferences;
        yield* prefs.setPreferred(usb);
        yield* prefs.setPreferred(headset);
        yield* prefs.deprioritize(headset);
        yield* prefs.deprioritize(headset);
        const state = yield* prefs.ranking("audioinput").get;
        expect(state.deprioritized[0]).toMatchObject({
          failures: 2,
          retryAt: 120000
        });
        expect(
          rankDevices(
            [builtIn, usb, headset],
            state.choices,
            state.deprioritized,
            builtIn
          ).map((d) => d.reason)
        ).toEqual(["previously-selected", "local-fallback", "recent-failure"]);
        yield* prefs.recovered(headset);
        expect(yield* prefs.deprioritized("audioinput").get).toEqual([]);
      }).pipe(Effect.provide(DevicePreferences.layerMemory))
  );
  it("PREF-01 the preferred device is first", () => {
    expect(
      labels(sortByPriority([builtIn, headset, usb], reference(usb), []))
    ).toEqual(["USB Microphone", "Built-in Microphone", "Headset"]);
  });

  it("PREF-02 a rotated ID falls back to a unique label", () => {
    const replugged = makeDevice("audioinput", "Headset", "a-new-id");
    const sameLabel = makeDevice("audiooutput", "Headset");
    expect(
      sortByPriority([builtIn, sameLabel, replugged], headset, [])
    ).toEqual([replugged, builtIn, sameLabel]);
  });

  it("PREF-03 the deprioritized devices go after the others", () => {
    expect(
      labels(
        sortByPriority([builtIn, headset, usb], undefined, [reference(builtIn)])
      )
    ).toEqual(["Headset", "USB Microphone", "Built-in Microphone"]);
  });

  it("BUG-47 a preferred device that failed is ranked after the other devices", () => {
    expect(
      labels(
        sortByPriority([builtIn, headset, usb], reference(builtIn), [
          reference(builtIn)
        ])
      )
    ).toEqual(["Headset", "USB Microphone", "Built-in Microphone"]);
  });

  it("PREF-05 BUG-25 virtual devices go to the end in each input sequence", () => {
    const virtual = makeDevice("audioinput", "Virtual Cable");
    const phone = makeDevice("audioinput", "Kevin's iPhone Microphone");
    const expected = [
      "Built-in Microphone",
      "Headset",
      "Virtual Cable",
      "Kevin's iPhone Microphone"
    ];
    expect(
      labels(sortByPriority([virtual, builtIn, phone, headset], undefined, []))
    ).toEqual(expected);
    expect(
      labels(sortByPriority([builtIn, virtual, headset, phone], undefined, []))
    ).toEqual(expected);
    expect(
      labels(
        sortByPriority([virtual, builtIn, headset], undefined, [
          reference(builtIn)
        ])
      )
    ).toEqual(["Headset", "Built-in Microphone", "Virtual Cable"]);
  });

  it("PREF-05 a virtual device that is preferred is first", () => {
    const virtual = makeDevice("audioinput", "Virtual Cable");
    expect(
      labels(sortByPriority([builtIn, virtual], reference(virtual), []))
    ).toEqual(["Virtual Cable", "Built-in Microphone"]);
  });
});
