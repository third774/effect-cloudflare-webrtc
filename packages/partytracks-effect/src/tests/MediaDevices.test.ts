import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { devices, MediaDevices } from "../effect/client/MediaDevices";
import { FakeMediaBackend, makeDevice } from "./fakes/FakeMedia";
import { advance, eventually } from "./helpers";

import type { SafePermissionState } from "../effect/client/MediaDevices";

const collect = <A, R>(stream: Stream.Stream<A, never, R>) =>
  Effect.gen(function* () {
    const seen: A[] = [];
    yield* stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => seen.push(value))),
      Effect.forkScoped
    );
    return seen;
  });

const labels = (lists: ReadonlyArray<ReadonlyArray<MediaDeviceInfo>>) =>
  lists.map((list) => list.map((device) => device.label));

describe("MediaDevices", () => {
  it.effect(
    "DEV-01 the device list is given at the start, after a device change, and after a permission change",
    () => {
      const media = new FakeMediaBackend();
      const mic = makeDevice("audioinput", "Mic");
      const camera = makeDevice("videoinput", "Camera");
      const headset = makeDevice("audioinput", "Headset");
      media.devices = [mic];
      return Effect.gen(function* () {
        const seen = yield* collect(devices);
        yield* eventually(() => seen.length === 1);
        media.setDevices([mic, camera]);
        yield* eventually(() => seen.length === 2);
        media.devices = [mic, camera, headset];
        media.permissions.microphone.set("granted");
        yield* eventually(() => seen.length === 3);
        media.devices = [mic];
        media.permissions.camera.set("denied");
        yield* eventually(() => seen.length === 4);
        expect(labels(seen)).toEqual([
          ["Mic"],
          ["Mic", "Camera"],
          ["Mic", "Camera", "Headset"],
          ["Mic"]
        ]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("DEV-02 a list that is equal to the last list is not given", () => {
    const media = new FakeMediaBackend();
    media.devices = [makeDevice("audioinput", "Mic")];
    return Effect.gen(function* () {
      const seen = yield* collect(devices);
      yield* eventually(() => seen.length === 1);
      media.deviceChange();
      yield* eventually(() => media.enumerateCalls === 2);
      yield* advance(5);
      expect(seen).toHaveLength(1);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "DEV-03 the device list has one source for all consumers, and it starts with the first consumer",
    () => {
      const media = new FakeMediaBackend();
      media.devices = [makeDevice("audioinput", "Mic")];
      return Effect.gen(function* () {
        yield* MediaDevices;
        yield* advance(5);
        expect(media.enumerateCalls).toBe(0);
        const first = yield* collect(devices);
        yield* eventually(() => first.length === 1);
        const second = yield* collect(devices);
        yield* eventually(() => second.length === 1);
        expect(labels(second)).toEqual([["Mic"]]);
        expect(media.enumerateCalls).toBe(1);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "DEV-03 the source stops with the last consumer and starts again",
    () => {
      const media = new FakeMediaBackend();
      media.devices = [makeDevice("audioinput", "Mic")];
      return Effect.gen(function* () {
        const head = Stream.runHead(devices);
        yield* head.pipe(Effect.forkChild, Effect.flatMap(joinAfterTurns));
        yield* head.pipe(Effect.forkChild, Effect.flatMap(joinAfterTurns));
        expect(media.enumerateCalls).toBe(2);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("DEV-04 the permission state and its changes are given", () => {
    const media = new FakeMediaBackend();
    return Effect.gen(function* () {
      const service = yield* MediaDevices;
      const seen = yield* collect(service.permissionState("camera"));
      yield* eventually(() => seen.length === 1);
      media.permissions.camera.set("granted");
      yield* eventually(() => seen.length === 2);
      media.permissions.camera.set("denied");
      yield* eventually(() => seen.length === 3);
      expect(seen).toEqual(["prompt", "granted", "denied"]);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    'DEV-04 the permission state is "unknown" when the Permissions API is not available',
    () => {
      const media = new FakeMediaBackend();
      media.permissionsAvailable = false;
      return Effect.gen(function* () {
        const service = yield* MediaDevices;
        const seen: SafePermissionState[] = yield* collect(
          service.permissionState("microphone")
        );
        yield* eventually(() => seen.length === 1);
        expect(seen).toEqual(["unknown"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-23 with no Permissions API, the first list is the real list, and a device change is seen",
    () => {
      const media = new FakeMediaBackend();
      media.permissionsAvailable = false;
      const mic = makeDevice("audioinput", "Mic");
      media.devices = [mic];
      return Effect.gen(function* () {
        const seen = yield* collect(devices);
        yield* eventually(() => seen.length === 1);
        media.setDevices([mic, makeDevice("audioinput", "Headset")]);
        yield* eventually(() => seen.length === 2);
        expect(labels(seen)).toEqual([["Mic"], ["Mic", "Headset"]]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-23 a device list that cannot be read does not stop the stream",
    () => {
      const media = new FakeMediaBackend();
      media.devices = [makeDevice("audioinput", "Mic")];
      media.enumerateFails = true;
      return Effect.gen(function* () {
        const seen = yield* collect(devices);
        yield* eventually(() => media.enumerateCalls === 1);
        media.enumerateFails = false;
        media.deviceChange();
        yield* eventually(() => seen.length === 1);
        expect(labels(seen)).toEqual([["Mic"]]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "ACQ-13 a media stream that arrives after an interruption is stopped",
    () => {
      const media = new FakeMediaBackend();
      media.devices = [makeDevice("audioinput", "Mic")];
      return Effect.gen(function* () {
        const service = yield* MediaDevices;
        media.hold();
        const fiber = yield* service
          .getUserMedia({ audio: true })
          .pipe(Effect.andThen(Effect.never), Effect.scoped, Effect.forkChild);
        yield* eventually(() => media.userMediaCalls.length === 1);
        yield* Fiber.interrupt(fiber);
        expect(media.tracks).toHaveLength(0);
        media.release();
        yield* eventually(() => media.tracks.length === 1);
        yield* eventually(() => media.liveTracks().length === 0);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("the tracks of a media stream stop when the scope closes", () => {
    const media = new FakeMediaBackend();
    media.devices = [makeDevice("audioinput", "Mic")];
    return Effect.gen(function* () {
      const service = yield* MediaDevices;
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* service.getUserMedia({ audio: true });
          expect(media.liveTracks()).toHaveLength(1);
        })
      );
      expect(media.liveTracks()).toHaveLength(0);
    }).pipe(Effect.provide(media.layer));
  });
});

const joinAfterTurns = <A>(fiber: Fiber.Fiber<A>) =>
  advance(5).pipe(Effect.andThen(Fiber.join(fiber)));
