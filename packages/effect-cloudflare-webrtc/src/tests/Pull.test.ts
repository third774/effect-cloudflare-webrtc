import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { RealtimeClient } from "../effect/client/RealtimeClient";
import {
  advance,
  eventually,
  eventuallyEffect,
  makeTestEnvironment,
  waitForTag
} from "./helpers";

import type { PulledTrack, PullState } from "../effect/client/RealtimeClient";
import type { TrackMetadata } from "../effect/client/TrackMetadata";

const remote = (trackName: string, sessionId = "publisher"): TrackMetadata => ({
  sessionId,
  trackName,
  location: "remote"
});

const waitFor = <E, Tag extends PullState<E>["_tag"]>(
  pulled: PulledTrack<E>,
  expected: Tag,
  limit?: number
) => waitForTag(pulled.state.get, expected, limit);

const collectTracks = <E>(pulled: PulledTrack<E>) =>
  Effect.gen(function* () {
    const seen: MediaStreamTrack[] = [];
    yield* pulled.track.pipe(
      Stream.runForEach((track) => Effect.sync(() => seen.push(track))),
      Effect.forkScoped
    );
    return seen;
  });

const makeMetadataSource = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<TrackMetadata, string>();
  return {
    stream: Stream.fromQueue(queue),
    emit: (metadata: TrackMetadata) => Queue.offer(queue, metadata),
    fail: (error: string) => Queue.fail(queue, error)
  };
});

describe("Pull", () => {
  it.effect(
    "a pull interrupted during negotiation becomes live on the replacement peer",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        yield* waitFor(yield* realtime.pull(remote("anchor")), "Live");
        const first = env.peerConnections.latest();
        const gate = Promise.withResolvers<void>();
        let blocked = false;
        first.beforeOperation = () => {
          blocked = true;
          return gate.promise;
        };
        try {
          const pending = yield* realtime.pull(remote("camera"));
          yield* eventually(() => blocked);
          first.setConnectionState("failed");
          const live = yield* waitFor(pending, "Live", 600);
          const replacement = env.peerConnections.latest();
          expect(replacement).not.toBe(first);
          expect(replacement.getTransceivers()).toContain(live.transceiver);
          gate.resolve();
          yield* advance(50);
          expect(yield* pending.state.get).toBe(live);
        } finally {
          gate.resolve();
        }
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-04 PULL-07 a pull answers the offer of the SFU and gives the receiver track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const live = yield* waitFor(pulled, "Live");
        const peerConnection = env.peerConnections.latest();
        expect(env.sfu.requestsTo("/tracks/new")[0]?.body).toEqual({
          tracks: [
            { location: "remote", sessionId: "publisher", trackName: "camera" }
          ]
        });
        expect(peerConnection.operations).toEqual([
          "setRemoteDescription:offer",
          "createAnswer",
          "setLocalDescription:answer",
          "setRemoteDescription:offer",
          "createAnswer",
          "setLocalDescription:answer"
        ]);
        expect(env.sfu.requestsTo("/renegotiate")[1]?.body).toEqual({
          sessionDescription: { type: "answer", sdp: "{}" }
        });
        expect(live.track).toBe(peerConnection.transceiver("0").receiver.track);
        expect(live.metadata).toEqual(remote("camera"));
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "the state is WaitingForMetadata until the stream gives metadata",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeMetadataSource;
        const pulled = yield* realtime.pull(source.stream);
        yield* advance(30);
        expect(yield* pulled.state.get).toEqual({ _tag: "WaitingForMetadata" });
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(0);
        yield* source.emit(remote("camera"));
        yield* waitFor(pulled, "Live");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-02 metadata that is equal to the previous metadata is ignored",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeMetadataSource;
        const pulled = yield* realtime.pull(source.stream);
        const seen = yield* collectTracks(pulled);
        yield* source.emit(remote("camera"));
        yield* waitFor(pulled, "Live");
        yield* source.emit(remote("camera"));
        yield* advance(30);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        expect(seen).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-03 new metadata closes the old track and pulls the new one",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeMetadataSource;
        const pulled = yield* realtime.pull(source.stream);
        const seen = yield* collectTracks(pulled);
        yield* source.emit(remote("camera", "publisher-1"));
        const first = yield* waitFor(pulled, "Live");
        // The publisher made a new session.
        yield* source.emit(remote("camera", "publisher-2"));
        yield* advance(30);
        const second = yield* waitFor(pulled, "Live");
        expect(second.metadata.sessionId).toBe("publisher-2");
        expect(second.track).not.toBe(first.track);
        expect(seen).toEqual([first.track, second.track]);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-03 BUG-15 after a reconnect the track is pulled again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const seen = yield* collectTracks(pulled);
        const first = yield* waitFor(pulled, "Live");
        env.peerConnections.latest().setConnectionState("failed");
        // The application can see that the track is not available.
        yield* waitFor(pulled, "WaitingForSession");
        const second = yield* waitFor(pulled, "Live", 500);
        yield* advance(2);
        expect(second.track).not.toBe(first.track);
        // No track is given two times, and no old track is given again.
        expect(seen).toEqual([first.track, second.track]);
        expect(
          env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
        ).toEqual(["session-0", "session-1"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-05 BUG-19 two pulls of the same track share one transceiver",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scopeA = yield* Scope.make();
        const scopeB = yield* Scope.make();
        const a = yield* realtime
          .pull(remote("camera"))
          .pipe(Scope.provide(scopeA));
        const b = yield* realtime
          .pull(remote("camera"))
          .pipe(Scope.provide(scopeB));
        const liveA = yield* waitFor(a, "Live");
        const liveB = yield* waitFor(b, "Live");
        expect(liveA.track).toBe(liveB.track);
        expect(
          env.sfu.requestsTo("/tracks/new").flatMap((r) => r.body)
        ).toEqual([
          {
            tracks: [
              {
                location: "remote",
                sessionId: "publisher",
                trackName: "camera"
              }
            ]
          }
        ]);
        // Closing one pull does not close the track of the other.
        yield* Scope.close(scopeA, Exit.void);
        yield* advance(30);
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
        expect((yield* b.state.get)._tag).toBe("Live");
        // Closing the last pull closes the track.
        yield* Scope.close(scopeB, Exit.void);
        yield* advance(30);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-10 a consumer that starts later gets the current track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const live = yield* waitFor(pulled, "Live");
        const first = yield* collectTracks(pulled);
        const second = yield* collectTracks(pulled);
        yield* advance(5);
        expect(first).toEqual([live.track]);
        expect(second).toEqual([live.track]);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("PULL-08 the first preferred rid is in the pull request", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"), {
        preferredRid: "h"
      });
      yield* waitFor(pulled, "Live");
      expect(env.sfu.requestsTo("/tracks/new")[0]?.body).toEqual({
        tracks: [
          {
            location: "remote",
            sessionId: "publisher",
            trackName: "camera",
            simulcast: { preferredRid: "h" }
          }
        ]
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "PULL-09 setPreferredRid updates the track with no new negotiation",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const seen = yield* collectTracks(pulled);
        yield* waitFor(pulled, "Live");
        yield* pulled.setPreferredRid("l");
        // The empty string means no preference.
        yield* pulled.setPreferredRid("");
        expect(env.sfu.requestsTo("/tracks/update").map((r) => r.body)).toEqual(
          [
            {
              tracks: [
                {
                  location: "remote",
                  sessionId: "publisher",
                  trackName: "camera",
                  mid: "0",
                  simulcast: { preferredRid: "l" }
                }
              ]
            },
            {
              tracks: [
                {
                  location: "remote",
                  sessionId: "publisher",
                  trackName: "camera",
                  mid: "0",
                  simulcast: { preferredRid: "" }
                }
              ]
            }
          ]
        );
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        expect(seen).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("PULL-09 BUG-20 a failed update is returned as an error", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"));
      yield* waitFor(pulled, "Live");
      env.sfu.respondOnce("/tracks/update", {
        status: 200,
        body: {
          tracks: [
            {
              mid: "0",
              errorCode: "update_track_error",
              errorDescription: "Not simulcast"
            }
          ]
        }
      });
      const error = yield* Effect.flip(pulled.setPreferredRid("l"));
      expect(error).toMatchObject({
        _tag: "TrackError",
        errorCode: "update_track_error",
        mid: "0"
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "PULL-09 the latest preferred rid is used when the track is pulled again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"), {
          preferredRid: "h"
        });
        yield* waitFor(pulled, "Live");
        yield* pulled.setPreferredRid("l");
        env.peerConnections.latest().setConnectionState("failed");
        yield* waitFor(pulled, "WaitingForSession");
        yield* waitFor(pulled, "Live", 500);
        expect(env.sfu.requestsTo("/tracks/new").at(-1)?.body).toMatchObject({
          tracks: [{ simulcast: { preferredRid: "l" } }]
        });
        // The pull request has the value. No update request repeats it.
        expect(env.sfu.requestsTo("/tracks/update")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-40 setPreferredRid during Negotiating is applied", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      // The response waits, so that the pull stays in `Negotiating` while
      // the layer changes.
      env.sfu.respondOnce("/tracks/new", {
        status: 200,
        body: {
          requiresImmediateRenegotiation: true,
          sessionDescription: {
            type: "offer",
            sdp: JSON.stringify({ receive: [{ mid: "0", kind: "video" }] })
          },
          tracks: [{ trackName: "camera", sessionId: "publisher", mid: "0" }]
        },
        holdBody: true
      });
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"), {
        preferredRid: "h"
      });
      yield* waitFor(pulled, "Negotiating");
      yield* eventuallyEffect(
        Effect.sync(() => env.sfu.requestsTo("/tracks/new").length === 1)
      );
      yield* pulled.setPreferredRid("l");
      env.sfu.releaseBody();
      yield* waitFor(pulled, "Live");
      expect(env.sfu.requestsTo("/tracks/update").map((r) => r.body)).toEqual([
        {
          tracks: [
            {
              location: "remote",
              sessionId: "publisher",
              trackName: "camera",
              mid: "0",
              simulcast: { preferredRid: "l" }
            }
          ]
        }
      ]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-40 BUG-42 closing a pull during the late update does not wait for tracks/update",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: true,
            sessionDescription: {
              type: "offer",
              sdp: JSON.stringify({ receive: [{ mid: "0", kind: "video" }] })
            },
            tracks: [{ trackName: "camera", sessionId: "publisher", mid: "0" }]
          },
          holdBody: true
        });
        env.sfu.respondOnce("/tracks/update", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            tracks: [{ mid: "0" }]
          },
          holdBody: true
        });
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pulled = yield* realtime
          .pull(remote("camera"), { preferredRid: "h" })
          .pipe(Scope.provide(scope));
        yield* waitFor(pulled, "Negotiating");
        yield* eventuallyEffect(
          Effect.sync(() => env.sfu.requestsTo("/tracks/new").length === 1)
        );
        yield* pulled.setPreferredRid("l");
        env.sfu.releaseBody();
        yield* eventuallyEffect(
          Effect.sync(() => env.sfu.requestsTo("/tracks/update").length === 1)
        );
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-43 the shared RID is used after a reconnect", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const a = yield* realtime.pull(remote("camera"), {
        preferredRid: "h"
      });
      yield* waitFor(a, "Live");
      const b = yield* realtime.pull(remote("camera"));
      yield* waitFor(b, "Live");
      yield* b.setPreferredRid("l");
      env.peerConnections.latest().setConnectionState("failed");
      yield* waitFor(b, "WaitingForSession");
      yield* waitFor(b, "Live", 500);
      expect(env.sfu.requestsTo("/tracks/new").at(-1)?.body).toMatchObject({
        tracks: [{ simulcast: { preferredRid: "l" } }]
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-43 a new pull of the same track after the last close sends its own request",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scopeA = yield* Scope.make();
        const a = yield* realtime
          .pull(remote("camera"), { preferredRid: "h" })
          .pipe(Scope.provide(scopeA));
        yield* waitFor(a, "Live");
        const scopeB = yield* Scope.make();
        const b = yield* realtime
          .pull(remote("camera"), { preferredRid: "l" })
          .pipe(Scope.provide(scopeB));
        yield* waitFor(b, "Live");
        // The second pull shares the request of the first one.
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        yield* Scope.close(scopeA, Exit.void);
        yield* Scope.close(scopeB, Exit.void);
        yield* advance(30);
        const scopeC = yield* Scope.make();
        const c = yield* realtime
          .pull(remote("camera"), { preferredRid: "q" })
          .pipe(Scope.provide(scopeC));
        yield* waitFor(c, "Live");
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(2);
        expect(env.sfu.requestsTo("/tracks/new")[1]?.body).toMatchObject({
          tracks: [{ simulcast: { preferredRid: "q" } }]
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("PULL-11 closing the scope closes the track", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      // The first track stays, so that the session can negotiate the close.
      const kept = yield* realtime.pull(remote("screen"));
      yield* waitFor(kept, "Live");
      const scope = yield* Scope.make();
      const pulled = yield* realtime
        .pull(remote("camera"))
        .pipe(Scope.provide(scope));
      yield* waitFor(pulled, "Live");
      yield* Scope.close(scope, Exit.void);
      yield* advance(10);
      expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["1"]);
      expect(env.peerConnections.latest().transceiver("1").stopped).toBe(true);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-59 a closed pull in the first media section keeps its transceiver, so that the transport stays",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pulled = yield* realtime
          .pull(remote("camera"))
          .pipe(Scope.provide(scope));
        yield* waitFor(pulled, "Live");
        const kept = yield* realtime.pull(remote("screen"));
        yield* waitFor(kept, "Live");
        const peerConnection = env.peerConnections.latest();
        peerConnection.operations.length = 0;
        yield* Scope.close(scope, Exit.void);
        yield* advance(10);
        // The first media section has the BUNDLE tag. A browser removes the
        // transport when its transceiver is stopped. Thus the track is closed
        // with no offer, and the transceiver stays with no direction.
        expect(env.sfu.requestsTo("/tracks/close")[0]?.body).toEqual({
          tracks: [{ mid: "0" }],
          force: true
        });
        const first = peerConnection.transceiver("0");
        expect(first.stopped).toBe(false);
        expect(first.direction).toBe("inactive");
        expect(peerConnection.operations).toEqual([]);
        expect((yield* kept.state.get)._tag).toBe("Live");
        expect(env.peerConnections.created).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-12 a failed pull request is shown in the state and tried again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 503,
          body: { errorCode: "temporarily_unavailable_error" }
        });
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const retrying = yield* waitFor(pulled, "Retrying");
        expect(retrying).toMatchObject({
          attempt: 1,
          metadata: remote("camera"),
          error: { _tag: "ApiResponseError" }
        });
        const live = yield* waitFor(pulled, "Live", 400);
        expect(live.metadata).toEqual(remote("camera"));
        expect(env.peerConnections.created).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("Q-08 a track that is not published yet is tried again", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.trackErrors.set("camera", {
        errorCode: "not_found_track_error"
      });
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"));
      const retrying = yield* waitFor(pulled, "Retrying");
      expect(retrying.error).toMatchObject({
        _tag: "TrackError",
        errorCode: "not_found_track_error"
      });
      env.sfu.trackErrors.clear();
      yield* waitFor(pulled, "Live", 400);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "PULL-12 Q-08 an error that cannot be corrected by a retry gives the Failed state",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondAlways("/tracks/new", {
          status: 200,
          body: { errorCode: "invalid_params" }
        });
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        const failed = yield* waitFor(pulled, "Failed");
        expect(failed.error).toMatchObject({ errorCode: "invalid_params" });
        yield* advance(1_000);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("a track error in a batch does not fail the other tracks", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.trackErrors.set("missing", {
        errorCode: "not_found_track_error"
      });
      const realtime = yield* RealtimeClient;
      const good = yield* realtime.pull(remote("camera"));
      const bad = yield* realtime.pull(remote("missing"));
      yield* waitFor(good, "Live");
      yield* waitFor(bad, "Retrying");
      expect(env.sfu.requestsTo("/tracks/new")[0]?.body).toMatchObject({
        tracks: [{ trackName: "camera" }, { trackName: "missing" }]
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("Q-24 a pull request with no response replaces the session", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondOnce("/tracks/new", "network-error");
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"));
      yield* waitFor(pulled, "Live", 500);
      expect(
        env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
      ).toEqual(["session-0", "session-1"]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "Q-24 an answer that the SFU does not accept replaces the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        yield* waitFor(yield* realtime.pull(remote("anchor")), "Live");
        env.sfu.respondOnce("/renegotiate", {
          status: 406,
          body: { errorCode: "invalid_session_description" }
        });
        const pulled = yield* realtime.pull(remote("camera"));
        yield* waitFor(pulled, "Live", 500);
        expect(env.peerConnections.created).toHaveLength(2);
        expect(env.sfu.requestsTo("/renegotiate")).toHaveLength(5);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PULL-06 BUG-18 a response with no transceiver replaces the session, with no wait",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            tracks: [{ sessionId: "publisher", trackName: "camera", mid: "9" }]
          }
        });
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        yield* waitFor(pulled, "Live", 500);
        expect(env.peerConnections.created).toHaveLength(2);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "when the metadata stream fails the track is closed and the state is Failed",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeMetadataSource;
        const pulled = yield* realtime.pull(source.stream);
        yield* source.emit(remote("camera"));
        yield* waitFor(pulled, "Live");
        yield* source.fail("room closed");
        const failed = yield* waitFor(pulled, "Failed");
        expect(failed.error).toBe("room closed");
        yield* advance(10);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-36 a pull fails when the session fails", () => {
    const env = makeTestEnvironment({ sessionRetry: Schedule.recurs(0) });
    return Effect.gen(function* () {
      env.sfu.respondAlways("/sessions/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(remote("camera"));
      const failed = yield* waitFor(pulled, "Failed");
      expect(failed.error).toMatchObject({
        _tag: "SessionFailed",
        error: { _tag: "ApiResponseError", status: 503 }
      });
      yield* advance(1_000);
      expect(yield* pulled.state.get).toMatchObject({ _tag: "Failed" });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-41 a failed pull is not requested again after a reconnect",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.trackErrors.set("camera", { errorCode: "invalid_params" });
        const realtime = yield* RealtimeClient;
        const pulled = yield* realtime.pull(remote("camera"));
        yield* waitFor(pulled, "Failed");
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(1_000);
        // A new session is made, and the failed track is not pulled there.
        expect(env.sfu.sessions.has("session-1")).toBe(true);
        expect(
          env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
        ).toEqual(["session-0"]);
        expect(yield* pulled.state.get).toMatchObject({ _tag: "Failed" });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 closing a pull during negotiation does not wait for the response",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", "hang");
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pulled = yield* realtime
          .pull(remote("camera"))
          .pipe(Scope.provide(scope));
        yield* advance(5);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        // The close ends with no advance of the request time.
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
        expect((yield* pulled.state.get)._tag).not.toBe("Live");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 a pull interrupted after the request is sent is closed when the response arrives",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: true,
            sessionDescription: {
              type: "offer",
              sdp: JSON.stringify({ receive: [{ mid: "0", kind: "video" }] })
            },
            tracks: [{ trackName: "camera", sessionId: "publisher", mid: "0" }]
          },
          holdBody: true
        });
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pulled = yield* realtime
          .pull(remote("camera"))
          .pipe(Scope.provide(scope));
        yield* advance(5);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
        env.sfu.releaseBody();
        yield* advance(20);
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(1);
        expect(env.sfu.requestsTo("/tracks/close")[0]?.body).toMatchObject({
          tracks: [{ mid: "0" }]
        });
        expect((yield* pulled.state.get)._tag).not.toBe("Live");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-45 the attempt count starts again on new metadata", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const source = yield* makeMetadataSource;
      const pulled = yield* realtime.pull(source.stream);
      yield* source.emit(remote("camera"));
      yield* waitFor(pulled, "Retrying");
      yield* advance(260);
      expect(yield* pulled.state.get).toMatchObject({
        _tag: "Retrying",
        attempt: 2
      });
      // The publisher made a new session, so the pull starts a new cycle.
      yield* source.emit(remote("camera", "publisher-2"));
      const retrying = yield* eventuallyEffect(
        Effect.map(pulled.state.get, (state) =>
          state._tag === "Retrying" &&
          state.metadata.sessionId === "publisher-2"
            ? state
            : undefined
        ),
        1_000
      );
      expect(retrying.attempt).toBe(1);
      expect(retrying.metadata).toEqual(remote("camera", "publisher-2"));
    }).pipe(Effect.provide(env.layer));
  });
});
