import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { resilientTrack } from "../effect/client/ResilientTrack";
import { FakeMediaBackend, makeDevice } from "./fakes/FakeMedia";
import { advance, eventually } from "./helpers";

import type { ResilientTrackOptions } from "../effect/client/ResilientTrack";

const start = (options: Partial<ResilientTrackOptions> = {}) =>
  Effect.gen(function* () {
    const tracks: MediaStreamTrack[] = [];
    const fiber = yield* resilientTrack({
      kind: "audioinput",
      ...options
    }).pipe(
      Stream.runForEach((track) => Effect.sync(() => tracks.push(track))),
      Effect.flip,
      Effect.forkScoped
    );
    return { tracks, fiber };
  });

const labels = (tracks: ReadonlyArray<MediaStreamTrack>) =>
  tracks.map((track) => track.label);

function setup() {
  const media = new FakeMediaBackend();
  const builtIn = makeDevice("audioinput", "Built-in");
  const headset = makeDevice("audioinput", "Headset");
  const usb = makeDevice("audioinput", "USB");
  const camera = makeDevice("videoinput", "Camera");
  media.devices = [camera, builtIn, headset, usb];
  return { media, builtIn, headset, usb, camera };
}

describe("resilientTrack", () => {
  it.effect("ACQ-01 the first device of the kind gives the track", () => {
    const { media } = setup();
    return Effect.gen(function* () {
      const { tracks } = yield* start();
      yield* eventually(() => tracks.length === 1);
      yield* advance(100);
      expect(labels(tracks)).toEqual(["Built-in"]);
      expect(media.userMediaCalls).toHaveLength(1);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "ACQ-02 the request has the constraints of the caller and the exact device",
    () => {
      const { media, camera } = setup();
      return Effect.gen(function* () {
        const { tracks } = yield* start({
          kind: "videoinput",
          constraints: { width: 640 }
        });
        yield* eventually(() => tracks.length === 1);
        expect(media.userMediaCalls).toEqual([
          {
            video: {
              width: 640,
              deviceId: { exact: camera.deviceId },
              groupId: { exact: camera.groupId }
            }
          }
        ]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "ACQ-03 ACQ-04 a muted track is not healthy: the failure is reported, the track is stopped, and the next device is tried",
    () => {
      const { media, builtIn } = setup();
      media.unhealthy(builtIn);
      return Effect.gen(function* () {
        const failures: string[] = [];
        const { tracks } = yield* start({
          onDeviceFailure: (device) =>
            Effect.sync(() => failures.push(device.label))
        });
        yield* eventually(() => tracks.length === 1);
        expect(labels(tracks)).toEqual(["Headset"]);
        expect(failures).toEqual(["Built-in"]);
        expect(labels(media.liveTracks())).toEqual(["Headset"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  for (const errorName of ["NotFoundError", "NotReadableError"]) {
    it.effect(`ACQ-05 ${errorName}: the next device is tried`, () => {
      const { media, builtIn } = setup();
      media.fail(builtIn, errorName);
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        expect(labels(tracks)).toEqual(["Headset"]);
      }).pipe(Effect.provide(media.layer));
    });
  }

  it.effect("ACQ-06 NotAllowedError stops the stream with that error", () => {
    const { media, builtIn } = setup();
    media.fail(builtIn, "NotAllowedError");
    return Effect.gen(function* () {
      const { tracks, fiber } = yield* start();
      yield* advance(5);
      expect(yield* Fiber.join(fiber)).toMatchObject({
        _tag: "MediaAccessError",
        errorName: "NotAllowedError"
      });
      expect(tracks).toEqual([]);
      expect(media.userMediaCalls).toHaveLength(1);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "ACQ-07 when no device gives a track, the stream fails with DevicesExhausted",
    () => {
      const { media, builtIn, headset, usb } = setup();
      media.fail(builtIn, "NotFoundError");
      media.unhealthy(headset);
      media.fail(usb, "NotReadableError");
      return Effect.gen(function* () {
        const { fiber } = yield* start();
        yield* advance(5);
        expect(yield* Fiber.join(fiber)).toMatchObject({
          _tag: "DevicesExhausted",
          kind: "audioinput"
        });
        expect(media.userMediaCalls).toHaveLength(3);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "ACQ-07 BUG-23 a list with no device of the kind fails with DevicesExhausted",
    () => {
      const { media, camera } = setup();
      media.devices = [camera];
      return Effect.gen(function* () {
        const { fiber } = yield* start();
        yield* advance(5);
        expect(yield* Fiber.join(fiber)).toMatchObject({
          _tag: "DevicesExhausted"
        });
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("ACQ-08 when the track ends, the next device is tried", () => {
    const { media } = setup();
    return Effect.gen(function* () {
      const { tracks } = yield* start();
      yield* eventually(() => tracks.length === 1);
      media.lastTrack().end();
      yield* eventually(() => tracks.length === 2);
      expect(labels(tracks)).toEqual(["Built-in", "Headset"]);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "ACQ-09 PREF-10 when a better device becomes the first of the list, the track is stopped and the new device is acquired",
    () => {
      const { media, builtIn, headset, camera } = setup();
      media.devices = [camera, headset];
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        media.setDevices([camera, builtIn, headset]);
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["Headset", "Built-in"]);
        expect(labels(media.liveTracks())).toEqual(["Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-30 Q-13 a list change does not interrupt the track when the active device is still the first",
    () => {
      const { media, builtIn, headset, camera } = setup();
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        media.setDevices([camera, builtIn, headset]);
        yield* advance(100);
        media.setDevices([builtIn, makeDevice("audioinput", "New")]);
        yield* advance(100);
        expect(tracks).toHaveLength(1);
        expect(media.userMediaCalls).toHaveLength(1);
        expect(labels(media.liveTracks())).toEqual(["Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-30 Q-13 a list change acquires again when the track of the first device is not healthy",
    () => {
      const { media, builtIn, headset } = setup();
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        media.lastTrack().muted = true;
        media.setDevices([builtIn, headset]);
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["Built-in", "Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-30 a device failure that changes the list does not try a device two times",
    () => {
      const { media, builtIn, headset, usb } = setup();
      media.unhealthy(builtIn);
      media.unhealthy(headset);
      return Effect.gen(function* () {
        const { tracks } = yield* start({
          // A failure moves the device to the end, as the preferences do.
          onDeviceFailure: (device) =>
            Effect.sync(() =>
              media.setDevices([
                ...media.devices.filter((item) => item !== device),
                device
              ])
            )
        });
        yield* eventually(() => tracks.length === 1);
        yield* advance(100);
        expect(labels(tracks)).toEqual(["USB"]);
        expect(media.userMediaCalls).toHaveLength(3);
        expect(media.devices.slice(1)).toEqual([usb, builtIn, headset]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "ACQ-10 when the page becomes visible and the track is not healthy, the same device is acquired again",
    () => {
      const { media } = setup();
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        media.pageBecomesVisible();
        yield* advance(5);
        expect(tracks).toHaveLength(1);
        media.lastTrack().muted = true;
        media.pageBecomesVisible();
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["Built-in", "Built-in"]);
        expect(labels(media.liveTracks())).toEqual(["Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "Q-13 when the track becomes muted, the same device is acquired again",
    () => {
      const { media } = setup();
      return Effect.gen(function* () {
        const { tracks } = yield* start();
        yield* eventually(() => tracks.length === 1);
        media.lastTrack().setMuted(true);
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["Built-in", "Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "Q-13 when the device gives a muted track again, the device fails and the next device is tried",
    () => {
      const { media, builtIn } = setup();
      return Effect.gen(function* () {
        const failures: string[] = [];
        const { tracks } = yield* start({
          onDeviceFailure: (device) =>
            Effect.sync(() => failures.push(device.label))
        });
        yield* eventually(() => tracks.length === 1);
        media.unhealthy(builtIn);
        media.lastTrack().setMuted(true);
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["Built-in", "Headset"]);
        expect(failures).toEqual(["Built-in"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("BUG-48 a device that mutes again and again fails over", () => {
    const { media } = setup();
    return Effect.gen(function* () {
      const failures: string[] = [];
      const { tracks } = yield* start({
        onDeviceFailure: (device) =>
          Effect.sync(() => failures.push(device.label))
      });
      yield* eventually(() => tracks.length === 1);
      for (let count = 2; count <= 4; count++) {
        yield* TestClock.adjust("1 seconds");
        media.lastTrack().setMuted(true);
        yield* eventually(() => tracks.length === count);
      }
      expect(labels(tracks)).toEqual([
        "Built-in",
        "Built-in",
        "Built-in",
        "Headset"
      ]);
      expect(failures).toEqual(["Built-in"]);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "BUG-48 a device that mutes after a long time is acquired again",
    () => {
      const { media } = setup();
      return Effect.gen(function* () {
        const failures: string[] = [];
        const { tracks } = yield* start({
          onDeviceFailure: (device) =>
            Effect.sync(() => failures.push(device.label))
        });
        yield* eventually(() => tracks.length === 1);
        for (let count = 2; count <= 5; count++) {
          yield* TestClock.adjust("20 seconds");
          media.lastTrack().setMuted(true);
          yield* eventually(() => tracks.length === count);
        }
        expect(labels(tracks)).toEqual([
          "Built-in",
          "Built-in",
          "Built-in",
          "Built-in",
          "Built-in"
        ]);
        expect(failures).toEqual([]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "ACQ-11 a request with no device reports the device that the user selected",
    () => {
      const { media, builtIn, headset } = setup();
      // Before the permission is given, the browser hides the devices.
      const hidden = makeDevice("audioinput", "", "");
      const real = [builtIn, headset];
      media.devices = [{ ...hidden, groupId: "" }];
      media.unconstrainedChoice = headset;
      return Effect.gen(function* () {
        media.hold();
        const selected: string[] = [];
        const { tracks } = yield* start({
          onUnconstrainedDeviceSelection: (device) =>
            Effect.sync(() => {
              selected.push(device.label);
              // The preference puts the selected device first.
              media.setDevices([headset, builtIn]);
            })
        });
        yield* eventually(() => media.userMediaCalls.length === 1);
        expect(media.userMediaCalls).toEqual([{ audio: {} }]);
        media.devices = real;
        media.release();
        yield* eventually(() => tracks.length === 1);
        yield* advance(100);
        expect(selected).toEqual(["Headset"]);
        expect(labels(tracks)).toEqual(["Headset"]);
        expect(media.userMediaCalls).toHaveLength(1);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("ACQ-13 the track is stopped when the consumer goes away", () => {
    const { media } = setup();
    return Effect.gen(function* () {
      const { tracks, fiber } = yield* start();
      yield* eventually(() => tracks.length === 1);
      yield* Fiber.interrupt(fiber);
      expect(media.liveTracks()).toEqual([]);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "ACQ-13 a track that arrives after the consumer went away is stopped",
    () => {
      const { media } = setup();
      return Effect.gen(function* () {
        media.hold();
        const { tracks, fiber } = yield* start();
        yield* eventually(() => media.userMediaCalls.length === 1);
        yield* Fiber.interrupt(fiber);
        media.release();
        yield* eventually(() => media.tracks.length === 1);
        yield* eventually(() => media.liveTracks().length === 0);
        expect(tracks).toEqual([]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("a custom device priority is used", () => {
    const { media, usb, builtIn } = setup();
    return Effect.gen(function* () {
      const { tracks } = yield* start({
        devicePriority: Stream.make([usb, builtIn])
      });
      yield* eventually(() => tracks.length === 1);
      expect(labels(tracks)).toEqual(["USB"]);
    }).pipe(Effect.provide(media.layer));
  });
});
