import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { DevicePreferences } from "../effect/client/DevicePreferences";
import { CameraSource, MicrophoneSource } from "../effect/client/DeviceSource";
import { FakeMediaBackend, makeDevice } from "./fakes/FakeMedia";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { advance, eventually, eventuallyEffect } from "./helpers";

const collect = <A>(stream: Stream.Stream<A>) =>
  Effect.gen(function* () {
    const seen: A[] = [];
    yield* stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => seen.push(value))),
      Effect.forkScoped
    );
    return seen;
  });

const labels = (items: ReadonlyArray<{ readonly label: string }>) =>
  items.map((item) => item.label);

function setup() {
  const media = new FakeMediaBackend();
  const builtIn = makeDevice("audioinput", "Built-in");
  const headset = makeDevice("audioinput", "Headset");
  const camera = makeDevice("videoinput", "Camera");
  media.devices = [camera, builtIn, headset];
  const fallback = new FakeMediaStreamTrack("audio", "fallback");
  return {
    media,
    builtIn,
    headset,
    camera,
    fallbackTrack: Stream.concat(Stream.make(fallback), Stream.never),
    layer: Layer.merge(media.layer, DevicePreferences.layerMemory)
  };
}

describe("MicrophoneSource and CameraSource", () => {
  it.effect(
    "MC-01 the microphone gives the fallback track, then the track of the first device when the broadcast starts",
    () => {
      const { media, fallbackTrack, layer } = setup();
      return Effect.gen(function* () {
        const mic = yield* MicrophoneSource.make({ fallbackTrack });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* eventually(() => tracks.length === 1);
        yield* mic.acquire;
        yield* eventually(() => media.userMediaCalls.length === 1);
        expect(labels(tracks)).toEqual(["fallback"]);
        yield* mic.startBroadcasting;
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["fallback", "Built-in"]);
        expect(yield* mic.isBroadcasting.get).toBe(true);
        expect(media.userMediaCalls).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect("MC-01 BC-09 starting a broadcast acquires the camera", () => {
    const { media, fallbackTrack, layer } = setup();
    return Effect.gen(function* () {
      const camera = yield* CameraSource.make({ fallbackTrack });
      const tracks = yield* collect(camera.broadcastTrack);
      yield* advance(5);
      expect(media.userMediaCalls).toHaveLength(0);
      yield* camera.startBroadcasting;
      expect(media.userMediaCalls).toHaveLength(1);
      yield* eventually(() => tracks.length === 2);
      expect(labels(tracks)).toEqual(["fallback", "Camera"]);
      yield* camera.release;
      yield* eventually(() => media.liveTracks().length === 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "the last preview releases an idle camera but not a broadcasting camera",
    () => {
      const { media, fallbackTrack, layer } = setup();
      return Effect.gen(function* () {
        const camera = yield* CameraSource.make({ fallbackTrack });
        yield* camera.startBroadcasting;
        const preview = Stream.runDrain(camera.localMonitorTrack).pipe(
          Effect.forkScoped
        );
        const first = yield* preview;
        const second = yield* preview;
        yield* advance(5);
        yield* camera.stopBroadcasting;
        yield* Fiber.interrupt(first);
        expect(yield* camera.isAcquired.get).toBe(true);
        yield* camera.startBroadcasting;
        yield* Fiber.interrupt(second);
        expect(yield* camera.isAcquired.get).toBe(true);
        const last = yield* preview;
        yield* advance(5);
        yield* camera.stopBroadcasting;
        expect(yield* camera.isAcquired.get).toBe(true);
        yield* Fiber.interrupt(last);
        yield* eventually(() => media.liveTracks().length === 0);
        expect(yield* camera.isAcquired.get).toBe(false);
        expect(yield* camera.isAcquiring.get).toBe(false);
        expect(media.userMediaCalls).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "MC-01 DEV-04 the device list and the permission state of the kind are given",
    () => {
      const { media, builtIn, headset, fallbackTrack, layer } = setup();
      return Effect.gen(function* () {
        const mic = yield* MicrophoneSource.make({ fallbackTrack });
        expect(yield* mic.availableDevices.get).toEqual([]);
        expect(yield* mic.permissionState.get).toBe("unknown");
        yield* eventuallyEffect(
          Effect.map(mic.availableDevices.get, (list) => list.length === 2)
        );
        expect(yield* mic.availableDevices.get).toEqual([builtIn, headset]);
        expect(yield* mic.permissionState.get).toBe("prompt");
        media.permissions.microphone.set("granted");
        yield* eventuallyEffect(
          Effect.map(mic.permissionState.get, (state) => state === "granted")
        );
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "MC-02 PREF-03 a device that fails is deprioritized and reported",
    () => {
      const { media, builtIn, fallbackTrack, layer } = setup();
      media.unhealthy(builtIn);
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const failures = yield* collect(mic.deviceFailures);
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        yield* advance(100);
        expect(labels(failures)).toEqual(["Built-in"]);
        expect(
          labels(yield* preferences.deprioritized("audioinput").get)
        ).toEqual(["Built-in"]);
        expect(media.userMediaCalls).toHaveLength(2);
        expect((yield* mic.activeDevice.get)?.label).toBe("Headset");
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "PREF-08 BUG-26 the active device is the device of the track, and the first device when there is no track",
    () => {
      const { media, builtIn, headset, fallbackTrack, layer } = setup();
      media.fail(builtIn, "NotReadableError");
      return Effect.gen(function* () {
        const mic = yield* MicrophoneSource.make({
          fallbackTrack
        });
        const tracks = yield* collect(mic.broadcastTrack);
        expect(yield* mic.activeDevice.get).toBeUndefined();
        yield* eventuallyEffect(
          Effect.map(mic.activeDevice.get, (device) => device === builtIn)
        );
        yield* mic.startBroadcasting;
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        expect(yield* mic.activeDevice.get).toBe(headset);
        // Release stops capture. The last working input is next in priority.
        yield* mic.release;
        expect(yield* mic.isAcquired.get).toBe(false);
        expect(yield* mic.activeDevice.get).toBe(headset);
        yield* mic.acquire;
        expect(media.userMediaCalls).toHaveLength(3);
        expect(yield* mic.activeDevice.get).toBe(headset);
        yield* mic.release;
        media.setDevices([]);
        yield* eventuallyEffect(
          Effect.map(mic.activeDevice.get, (device) => device === undefined)
        );
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "PREF-01 PREF-10 the preferred device is used, also when it is selected while a different device is active",
    () => {
      const { media, headset, fallbackTrack, layer } = setup();
      return Effect.gen(function* () {
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => tracks.at(-1)?.label === "Built-in");
        yield* mic.setPreferredDevice(headset);
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        expect(labels(media.liveTracks())).toEqual(["Headset"]);
        expect(yield* mic.activeDevice.get).toBe(headset);
        // A second microphone starts with the preferred device.
        const second = yield* MicrophoneSource.make({ fallbackTrack });
        yield* second.acquire;
        const monitor = yield* collect(second.localMonitorTrack);
        yield* eventually(() => monitor.length === 1);
        expect(labels(monitor)).toEqual(["Headset"]);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "PREF-10 when the preferred device is not available, a different device is used, and the preferred device is used when it comes back",
    () => {
      const { media, builtIn, headset, camera, fallbackTrack, layer } = setup();
      media.devices = [camera, builtIn];
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.setPreferred(headset);
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => tracks.at(-1)?.label === "Built-in");
        media.setDevices([camera, builtIn, headset]);
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        expect(labels(tracks)).toEqual(["fallback", "Built-in", "Headset"]);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "expiry waits for the next acquisition before restoring the preferred device",
    () =>
      Effect.gen(function* () {
        const { builtIn, headset, fallbackTrack, layer } = setup();
        yield* Effect.gen(function* () {
          const prefs = yield* DevicePreferences;
          yield* prefs.setPreferred(builtIn);
          yield* prefs.deprioritize(builtIn);
          const mic = yield* MicrophoneSource.make({
            fallbackTrack,
            broadcasting: true
          });
          yield* mic.acquire;
          expect(yield* mic.activeDevice.get).toBe(headset);
          yield* TestClock.adjust("61 seconds");
          expect(yield* mic.activeDevice.get).toBe(headset);
          yield* mic.release;
          yield* mic.acquire;
          expect(yield* mic.activeDevice.get).toBe(builtIn);
          yield* TestClock.adjust("61 seconds");
          expect(yield* prefs.deprioritized("audioinput").get).toEqual([]);
        }).pipe(Effect.provide(layer));
      })
  );
  it.effect(
    "BUG-47 a device list change does not go back to a failed preferred device",
    () => {
      const { media, builtIn, headset, camera, fallbackTrack, layer } = setup();
      media.unhealthy(builtIn);
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.setPreferred(builtIn);
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        media.setDevices([
          camera,
          builtIn,
          headset,
          makeDevice("audioinput", "USB")
        ]);
        yield* advance(200);
        expect(labels(tracks)).toEqual(["fallback", "Headset"]);
        expect(media.userMediaCalls).toHaveLength(2);
        expect(labels(media.liveTracks())).toEqual(["Headset"]);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "BUG-47 a request with no device constraint does not select a deprioritized device",
    () => {
      const { media, headset, fallbackTrack, layer } = setup();
      media.devices = [{ ...makeDevice("audioinput", "", ""), groupId: "" }];
      media.unconstrainedChoice = headset;
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.deprioritize(headset);
        media.hold();
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => media.userMediaCalls.length === 1);
        media.setDevices([headset]);
        media.release();
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        yield* advance(200);
        expect(yield* preferences.preferred("audioinput").get).toBeUndefined();
        expect(
          labels(yield* preferences.deprioritized("audioinput").get)
        ).toEqual(["Headset"]);
        expect(labels(tracks)).toEqual(["fallback", "Headset"]);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect(
    "PREF-09 BUG-28 the browser choice stays active without replacing an explicit preference",
    () => {
      const { media, builtIn, headset, fallbackTrack, layer } = setup();
      media.devices = [{ ...makeDevice("audioinput", "", ""), groupId: "" }];
      media.unconstrainedChoice = headset;
      return Effect.gen(function* () {
        const preferences = yield* DevicePreferences;
        yield* preferences.setPreferred(makeDevice("audioinput", "Offline"));
        media.hold();
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.forkScoped(mic.acquire);
        yield* eventually(() => media.userMediaCalls.length === 1);
        // The user gives the permission. The browser then shows the devices.
        media.setDevices([builtIn, headset]);
        media.permissions.microphone.set("granted");
        media.release();
        yield* eventually(() => tracks.at(-1)?.label === "Headset");
        yield* advance(200);
        expect((yield* preferences.preferred("audioinput").get)?.label).toBe(
          "Offline"
        );
        expect(media.userMediaCalls).toHaveLength(1);
        expect(labels(tracks)).toEqual(["fallback", "Headset"]);
        expect(labels(yield* mic.availableDevices.get)).toEqual([
          "Built-in",
          "Headset"
        ]);
        expect(yield* mic.activeDevice.get).toBe(headset);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect("BUG-28 the transforms option is used", () => {
    const { fallbackTrack, layer } = setup();
    return Effect.gen(function* () {
      const mic = yield* MicrophoneSource.make({
        fallbackTrack,
        broadcasting: true,
        transforms: [
          (track) =>
            Effect.succeed(
              new FakeMediaStreamTrack("audio", `gain(${track.label})`)
            )
        ]
      });
      const tracks = yield* collect(mic.broadcastTrack);
      yield* Effect.forkScoped(mic.acquire);
      yield* eventually(() => tracks.at(-1)?.label === "gain(Built-in)");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "BC-11 ACQ-06 a denied permission disables the source and gives the error",
    () => {
      const { media, builtIn, fallbackTrack, layer } = setup();
      media.fail(builtIn, "NotAllowedError");
      return Effect.gen(function* () {
        const mic = yield* MicrophoneSource.make({
          fallbackTrack,
          broadcasting: true
        });
        const errors = yield* collect(mic.errors);
        const tracks = yield* collect(mic.broadcastTrack);
        yield* Effect.flip(mic.acquire);
        yield* eventually(() => errors.length === 1);
        expect(errors[0]).toMatchObject({
          _tag: "MediaAccessError",
          errorName: "NotAllowedError"
        });
        expect(yield* mic.isAcquired.get).toBe(false);
        expect(labels(tracks)).toEqual(["fallback"]);
      }).pipe(Effect.provide(layer));
    }
  );
});
