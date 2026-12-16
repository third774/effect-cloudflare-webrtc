import { fakeStream } from "./fakes/broadcast";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { RealtimeClient } from "../effect/client/RealtimeClient";
import { fromSubscriptionRef } from "../effect/client/Subscribable";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { makeTestEnvironment, waitForTag } from "./helpers";

import type { TrackMetadata } from "../effect/client/TrackMetadata";

/** Lets the other fibers run until the check is true. */
const until = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 10_000; i++) {
      if (check()) return;
      yield* Effect.yieldNow;
    }
    return yield* Effect.die(new Error("The condition did not become true"));
  });

describe("Subscribable", () => {
  it.effect("BUG-38 a slow consumer gets the newest value", () =>
    Effect.gen(function* () {
      const ref = yield* SubscriptionRef.make(0);
      const seen: number[] = [];
      yield* fromSubscriptionRef(ref).changes.pipe(
        Stream.runForEach((value) =>
          Effect.gen(function* () {
            seen.push(value);
            yield* Effect.sleep("100 millis");
          })
        ),
        Effect.forkScoped
      );
      yield* until(() => seen.length === 1);
      yield* SubscriptionRef.set(ref, 1);
      yield* SubscriptionRef.set(ref, 2);
      yield* SubscriptionRef.set(ref, 3);
      yield* SubscriptionRef.set(ref, 4);
      yield* SubscriptionRef.set(ref, 5);
      yield* TestClock.adjust("100 millis");
      yield* until(() => seen.length === 2);
      expect(seen).toEqual([0, 5]);
    })
  );

  it.effect("BUG-38 a fast consumer gets each value", () =>
    Effect.gen(function* () {
      const ref = yield* SubscriptionRef.make(0);
      const seen: number[] = [];
      yield* fromSubscriptionRef(ref).changes.pipe(
        Stream.runForEach((value) =>
          Effect.sync(() => {
            seen.push(value);
          })
        ),
        Effect.forkScoped
      );
      yield* until(() => seen.length === 1);
      for (const value of [1, 2, 3, 4, 5]) {
        yield* SubscriptionRef.set(ref, value);
        yield* until(() => seen.length === value + 1);
      }
      expect(seen).toEqual([0, 1, 2, 3, 4, 5]);
    })
  );

  it.effect(
    "BUG-38 pushed.metadata does not give the metadata of a replaced session to a slow consumer",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
          { trackName: "mic" }
        );
        const seen: TrackMetadata[] = [];
        const took = yield* Deferred.make<void>();
        yield* pushed.metadata.pipe(
          Stream.runForEach((metadata) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(took, void 0);
              yield* Effect.sleep("5 seconds");
              seen.push(metadata);
            })
          ),
          Effect.forkScoped
        );

        const first = yield* waitForTag(pushed.state.get, "Published");
        expect(first.metadata.sessionId).toBe("session-0");
        yield* Deferred.await(took);

        const replace = Effect.gen(function* () {
          env.peerConnections.latest().setIceConnectionState("failed");
          yield* waitForTag(pushed.state.get, "WaitingForSession");
          const published = yield* waitForTag(
            pushed.state.get,
            "Published",
            1_000
          );
          return published.metadata.sessionId;
        });

        expect(yield* replace).toBe("session-1");
        expect(yield* replace).toBe("session-2");

        // The consumer is ready again. The newest metadata is from the third
        // session, so the second session is not given.
        yield* TestClock.adjust("5 seconds");
        yield* until(() => seen.length === 1);
        yield* TestClock.adjust("5 seconds");
        yield* until(() => seen.length === 2);
        expect(seen.map((metadata) => metadata.sessionId)).toEqual([
          "session-0",
          "session-2"
        ]);
      }).pipe(Effect.provide(env.layer));
    }
  );
});
