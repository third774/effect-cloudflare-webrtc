import { fakeStream } from "./fakes/broadcast";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { pullStream, pushStream } from "../effect/client/RealtimeClient";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { advance, eventually, makeTestEnvironment } from "./helpers";

import type { TrackMetadata } from "../effect/client/TrackMetadata";

const remote: TrackMetadata = {
  sessionId: "publisher",
  trackName: "camera",
  location: "remote"
};

describe("Stream helpers", () => {
  it.effect(
    "PUSH-01 pushStream gives the metadata, and its end closes the track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const seen: TrackMetadata[] = [];
        const fiber = yield* pushStream(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
          { trackName: "mic" }
        ).pipe(
          Stream.runForEach((metadata) =>
            Effect.sync(() => seen.push(metadata))
          ),
          Effect.forkChild
        );
        yield* eventually(() => seen.length === 1);
        expect(seen).toEqual([
          { sessionId: "session-0", trackName: "mic", location: "remote" }
        ]);
        yield* Fiber.interrupt(fiber);
        yield* advance(10);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("pushStream fails when the push has the Failed state", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 400,
        body: { errorCode: "invalid_params" }
      });
      const fiber = yield* pushStream(
        fakeStream(Stream.make(new FakeMediaStreamTrack("audio")))
      ).pipe(Stream.runDrain, Effect.flip, Effect.forkChild);
      yield* advance(20);
      expect(yield* Fiber.join(fiber)).toMatchObject({
        _tag: "ApiResponseError",
        errorCode: "invalid_params"
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "PULL-01 pullStream gives the track, and its end closes the track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const seen: MediaStreamTrack[] = [];
        const fiber = yield* pullStream(remote).pipe(
          Stream.runForEach((track) => Effect.sync(() => seen.push(track))),
          Effect.forkChild
        );
        yield* eventually(() => seen.length === 1);
        expect(seen[0]).toBe(
          env.peerConnections.latest().transceiver("0").receiver.track
        );
        yield* Fiber.interrupt(fiber);
        yield* advance(10);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("pullStream fails when the pull has the Failed state", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 400,
        body: { errorCode: "invalid_params" }
      });
      const fiber = yield* pullStream(remote).pipe(
        Stream.runDrain,
        Effect.flip,
        Effect.forkChild
      );
      yield* advance(20);
      expect(yield* Fiber.join(fiber)).toMatchObject({
        _tag: "ApiResponseError",
        errorCode: "invalid_params"
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-36 pushStream and pullStream fail when the session fails",
    () => {
      const env = makeTestEnvironment({ sessionRetry: Schedule.recurs(0) });
      env.sfu.respondAlways("/sessions/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      return Effect.gen(function* () {
        const pushFiber = yield* pushStream(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio")))
        ).pipe(Stream.runDrain, Effect.flip, Effect.forkChild);
        const pullFiber = yield* pullStream(remote).pipe(
          Stream.runDrain,
          Effect.flip,
          Effect.forkChild
        );
        yield* advance(20);
        expect(yield* Fiber.join(pushFiber)).toMatchObject({
          _tag: "SessionFailed"
        });
        expect(yield* Fiber.join(pullFiber)).toMatchObject({
          _tag: "SessionFailed"
        });
      }).pipe(Effect.provide(env.layer));
    }
  );
});
