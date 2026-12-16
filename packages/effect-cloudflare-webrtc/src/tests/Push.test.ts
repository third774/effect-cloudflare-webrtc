import { fakeStream } from "./fakes/broadcast";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { RealtimeClient } from "../effect/client/RealtimeClient";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  waitForTag
} from "./helpers";

import type { PushedTrack, PushState } from "../effect/client/RealtimeClient";
import type { TrackMetadata } from "../effect/client/TrackMetadata";

const audio = () => new FakeMediaStreamTrack("audio");

/** A source that the test gives tracks to. */
const makeSource = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<MediaStreamTrack, string>();
  return {
    stream: Stream.fromQueue(queue),
    emit: (track: MediaStreamTrack) => Queue.offer(queue, track),
    fail: (error: string) => Queue.fail(queue, error)
  };
});

const waitFor = <E, Tag extends PushState<E>["_tag"]>(
  pushed: PushedTrack<E>,
  expected: Tag,
  limit?: number
) => waitForTag(pushed.state.get, expected, limit);

/** Collects the metadata that a push gives. */
const collectMetadata = <E>(pushed: PushedTrack<E>) =>
  Effect.gen(function* () {
    const seen: TrackMetadata[] = [];
    yield* pushed.metadata.pipe(
      Stream.runForEach((metadata) => Effect.sync(() => seen.push(metadata))),
      Effect.forkScoped
    );
    return seen;
  });

describe("Push", () => {
  it.effect(
    "PUSH-02 nothing is negotiated until the source gives a track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeSource;
        const pushed = yield* realtime.push(fakeStream(source.stream));
        yield* advance(30);
        expect(yield* pushed.state.get).toEqual({ _tag: "WaitingForTrack" });
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(0);
        yield* source.emit(audio());
        yield* waitFor(pushed, "Published");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-04 PUSH-05 the track is sent with one sendonly transceiver and one offer",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const track = audio();
        const pushed = yield* realtime.push(fakeStream(Stream.make(track)), {
          trackName: "mic",
          sendEncodings: [{ rid: "h" }, { rid: "l" }]
        });
        yield* waitFor(pushed, "Published");
        const peerConnection = env.peerConnections.latest();
        const transceiver = peerConnection.transceiver("0");
        expect(transceiver.direction).toBe("sendonly");
        expect(transceiver.sender.track).toBe(track);
        expect(transceiver.sender.getParameters().encodings).toEqual([
          { rid: "h" },
          { rid: "l" }
        ]);
        expect(peerConnection.operations).toEqual([
          "setRemoteDescription:offer",
          "createAnswer",
          "setLocalDescription:answer",
          "addTransceiver",
          "createOffer",
          "setLocalDescription:offer",
          "setRemoteDescription:answer"
        ]);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        expect(env.sfu.requestsTo("/tracks/new")[0]?.body).toEqual({
          sessionDescription: { type: "offer", sdp: "{}" },
          tracks: [{ location: "local", trackName: "mic", mid: "0" }]
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-11 consumers of one handle share one push, and a late consumer gets the current metadata",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        const first = yield* collectMetadata(pushed);
        yield* waitFor(pushed, "Published");
        const second = yield* collectMetadata(pushed);
        yield* advance(5);
        expect(first).toHaveLength(1);
        expect(second).toEqual(first);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-10 Q-07 a push with no options starts when the session is open",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        yield* waitFor(pushed, "Published");
        const { sender } = env.peerConnections.latest().transceiver("0");
        expect(sender.getParameters().encodings).toEqual([]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("PUSH-03 the default track name is a UUID", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      expect(pushed.trackName).toMatch(/^[0-9a-f-]{36}$/);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "PUSH-06 PUSH-07 the metadata is given only after data is sent",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          pc.sendersSendData = false;
        };
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        const seen = yield* collectMetadata(pushed);
        yield* advance(500);
        expect((yield* pushed.state.get)._tag).toBe("WaitingForData");
        expect(seen).toEqual([]);
        env.peerConnections.latest().transceiver("0").sender.sendsData = true;
        yield* waitFor(pushed, "Published");
        yield* advance(2);
        expect(seen).toEqual([
          { sessionId: "session-0", trackName: "mic", location: "remote" }
        ]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-06 BUG-13 a track that sends no data is visible in the state, stays on the SFU, and is published when it sends data",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          pc.sendersSendData = false;
        };
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        const seen = yield* collectMetadata(pushed);
        const waiting = yield* waitFor(pushed, "WaitingForData");
        expect(waiting.transceiver.mid).toBe("0");
        // For example, an audio context before the first user gesture.
        yield* advance(30_000);
        expect((yield* pushed.state.get)._tag).toBe("WaitingForData");
        expect(seen).toEqual([]);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual([]);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        env.peerConnections.latest().transceiver("0").sender.sendsData = true;
        yield* waitFor(pushed, "Published", 1_000);
        expect(seen).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-08 BC-03 a new source track replaces the track with no negotiation",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeSource;
        const pushed = yield* realtime.push(fakeStream(source.stream));
        const seen = yield* collectMetadata(pushed);
        yield* source.emit(audio());
        yield* waitFor(pushed, "Published");
        const second = audio();
        yield* source.emit(second);
        yield* advance(10);
        const { sender } = env.peerConnections.latest().transceiver("0");
        expect(sender.replacedTracks).toEqual([second]);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        expect(seen).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-08 a track that arrives during the negotiation is applied after it",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", "hang");
        const realtime = yield* RealtimeClient;
        const source = yield* makeSource;
        const pushed = yield* realtime.push(fakeStream(source.stream));
        yield* source.emit(audio());
        yield* advance(4_000);
        const second = audio();
        yield* source.emit(second);
        // The request times out. The session is replaced, and the push runs
        // again there with the latest track.
        yield* waitFor(pushed, "Published", 3_000);
        const transceiver = env.peerConnections
          .latest()
          .allTransceivers.find((t) => !t.stopped);
        expect(transceiver?.sender.track).toBe(second);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-09 setSendEncodings applies the encodings to the sender",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          sendEncodings: [{ rid: "h", maxBitrate: 1_000_000 }]
        });
        yield* waitFor(pushed, "Published");
        yield* pushed.setSendEncodings([{ rid: "h", maxBitrate: 200_000 }]);
        const { sender } = env.peerConnections.latest().transceiver("0");
        expect(sender.parametersSet).toEqual([
          [{ rid: "h", maxBitrate: 200_000 }]
        ]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-09 BUG-14 a rejected setParameters is returned as an error",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        yield* waitFor(pushed, "Published");
        env.peerConnections.latest().transceiver("0").sender.failNext =
          new Error("InvalidModificationError");
        const error = yield* Effect.flip(
          pushed.setSendEncodings([{ rid: "x" }])
        );
        expect(error).toMatchObject({
          _tag: "SenderError",
          operation: "setParameters"
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("PUSH-09 the latest encodings are used after a reconnect", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      yield* waitFor(pushed, "Published");
      yield* pushed.setSendEncodings([{ rid: "q" }]);
      env.peerConnections.latest().setConnectionState("failed");
      yield* waitFor(pushed, "WaitingForSession");
      yield* waitFor(pushed, "Published", 500);
      const { sender } = env.peerConnections.latest().transceiver("0");
      expect(sender.getParameters().encodings).toEqual([{ rid: "q" }]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-40 setSendEncodings during Negotiating is applied", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      // The response waits, so that the push stays in `Negotiating` while the
      // encodings change.
      env.sfu.respondOnce("/tracks/new", {
        status: 200,
        body: {
          requiresImmediateRenegotiation: false,
          sessionDescription: { type: "answer", sdp: "{}" },
          tracks: [{ trackName: "mic", mid: "0" }]
        },
        holdBody: true
      });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
        trackName: "mic",
        sendEncodings: [{ rid: "a" }]
      });
      yield* waitFor(pushed, "Negotiating");
      yield* eventually(() => env.sfu.requestsTo("/tracks/new").length === 1);
      yield* pushed.setSendEncodings([{ rid: "b" }]);
      env.sfu.releaseBody();
      yield* waitFor(pushed, "Published");
      const { sender } = env.peerConnections.latest().transceiver("0");
      expect(sender.getParameters().encodings).toEqual([{ rid: "b" }]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-40 BUG-42 closing a push during the late apply does not wait for setParameters",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            sessionDescription: { type: "answer", sdp: "{}" },
            tracks: [{ trackName: "mic", mid: "0" }]
          },
          holdBody: true
        });
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pushed = yield* realtime
          .push(fakeStream(Stream.make(audio())), {
            trackName: "mic",
            sendEncodings: [{ rid: "a" }]
          })
          .pipe(Scope.provide(scope));
        yield* waitFor(pushed, "Negotiating");
        yield* eventually(() => env.sfu.requestsTo("/tracks/new").length === 1);
        const { sender } = env.peerConnections.latest().transceiver("0");
        let applied = 0;
        sender.setParameters = () => {
          applied++;
          return new Promise<void>(() => {});
        };
        yield* pushed.setSendEncodings([{ rid: "b" }]);
        env.sfu.releaseBody();
        yield* eventually(() => applied === 1);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-10 BUG-15 after a reconnect the track is published again with new metadata",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        const seen = yield* collectMetadata(pushed);
        yield* waitFor(pushed, "Published");
        env.peerConnections.latest().setIceConnectionState("failed");
        // The application can see that the track is not available.
        yield* waitFor(pushed, "WaitingForSession");
        const published = yield* waitFor(pushed, "Published", 500);
        expect(published.metadata).toEqual({
          sessionId: "session-1",
          trackName: "mic",
          location: "remote"
        });
        yield* advance(2);
        // No value is given two times, and no old value is given again.
        expect(seen.map((m) => m.sessionId)).toEqual([
          "session-0",
          "session-1"
        ]);
        // CLOSE-05: no close request for the session that ended.
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-12 CLOSE-03 CLOSE-04 closing the scope closes the track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        // The first track stays, so that the session can negotiate the close.
        const kept = yield* realtime.push(fakeStream(Stream.make(audio())));
        yield* waitFor(kept, "Published");
        const scope = yield* Scope.make();
        const pushed = yield* realtime
          .push(fakeStream(Stream.make(audio())))
          .pipe(Scope.provide(scope));
        yield* waitFor(pushed, "Published");
        const peerConnection = env.peerConnections.latest();
        peerConnection.operations.length = 0;
        yield* Scope.close(scope, Exit.void);
        yield* advance(10);
        expect(env.sfu.requestsTo("/tracks/close")[0]?.body).toEqual({
          sessionDescription: { type: "offer", sdp: "{}" },
          tracks: [{ mid: "1" }],
          force: false
        });
        expect(peerConnection.transceiver("1").stopped).toBe(true);
        expect(peerConnection.operations).toEqual([
          "createOffer",
          "setLocalDescription:offer",
          "setRemoteDescription:answer"
        ]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "CLOSE-04 the last track of a session is closed with force and with no offer, and its transceiver stays",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pushed = yield* realtime
          .push(fakeStream(Stream.make(audio())))
          .pipe(Scope.provide(scope));
        yield* waitFor(pushed, "Published");
        const peerConnection = env.peerConnections.latest();
        peerConnection.operations.length = 0;
        yield* Scope.close(scope, Exit.void);
        yield* advance(10);
        // A browser rejects an offer in which each media section is stopped,
        // and the transport ends with the last media section. The last
        // transceiver stays, with no direction and no track.
        expect(env.sfu.requestsTo("/tracks/close")[0]?.body).toEqual({
          tracks: [{ mid: "0" }],
          force: true
        });
        const last = peerConnection.transceiver("0");
        expect(last.stopped).toBe(false);
        expect(last.direction).toBe("inactive");
        expect(last.sender.track).toBeNull();
        expect(peerConnection.operations).toEqual([]);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(1);
        // The session can negotiate again.
        const nextScope = yield* Scope.make();
        const next = yield* realtime
          .push(fakeStream(Stream.make(audio())))
          .pipe(Scope.provide(nextScope));
        yield* waitFor(next, "Published");
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(1);
        // The transceiver that stayed lets the next close negotiate.
        yield* Scope.close(nextScope, Exit.void);
        yield* advance(10);
        expect(env.sfu.requestsTo("/tracks/close")[1]?.body).toMatchObject({
          tracks: [{ mid: "1" }],
          force: false
        });
        expect(peerConnection.transceiver("1").stopped).toBe(true);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "Q-16a when the server route refuses the session token, a new session is made and the track is pushed there",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 401,
          body: { errorCode: "realtime_session_token_invalid" }
        });
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        const published = yield* waitFor(pushed, "Published", 1_000);
        expect(published.metadata.sessionId).toBe("session-1");
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-13 Q-09 when the source completes the push keeps the last track",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        yield* waitFor(pushed, "Published");
        yield* advance(100);
        expect((yield* pushed.state.get)._tag).toBe("Published");
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-14 Q-09 when the source fails the track is closed and the state is Failed",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const source = yield* makeSource;
        const pushed = yield* realtime.push(fakeStream(source.stream));
        yield* source.emit(audio());
        yield* waitFor(pushed, "Published");
        yield* source.fail("camera unplugged");
        const failed = yield* waitFor(pushed, "Failed");
        expect(failed.error).toBe("camera unplugged");
        yield* advance(10);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "PUSH-15 BUG-11 NEG-06 an SFU error is shown in the state and tried again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 503,
          body: { errorCode: "temporarily_unavailable_error" }
        });
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        const retrying = yield* waitFor(pushed, "Retrying");
        expect(retrying).toMatchObject({
          attempt: 1,
          error: {
            _tag: "ApiResponseError",
            errorCode: "temporarily_unavailable_error"
          }
        });
        const peerConnection = env.peerConnections.latest();
        // The local offer is removed, and the same transceiver is used again.
        expect(peerConnection.operations).toContain(
          "setLocalDescription:rollback"
        );
        expect(peerConnection.signalingState).toBe("stable");
        yield* advance(200);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        const published = yield* waitFor(pushed, "Published", 100);
        expect(published.metadata.sessionId).toBe("session-0");
        expect(peerConnection.allTransceivers.map((t) => t.stopped)).toEqual([
          false
        ]);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(2);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("NEG-06 the retry delay is 250 ms, then 500 ms", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      yield* waitFor(pushed, "Retrying");
      yield* advance(260);
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(2);
      yield* advance(400);
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(2);
      yield* advance(120);
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(3);
      expect(yield* pushed.state.get).toMatchObject({
        _tag: "Retrying",
        attempt: 3
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "Q-08 an error that cannot be corrected by a retry gives the Failed state",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondAlways("/tracks/new", {
          status: 400,
          body: { errorCode: "invalid_params" }
        });
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        const failed = yield* waitFor(pushed, "Failed");
        expect(failed.error).toMatchObject({ errorCode: "invalid_params" });
        yield* advance(1_000);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("Q-08 a retry policy that ends gives the Failed state", () => {
    const env = makeTestEnvironment({ trackRetry: Schedule.recurs(1) });
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      const failed = yield* waitFor(pushed, "Failed");
      expect(failed.error).toMatchObject({ errorCode: "internal_error" });
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(2);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-11 a track that the SFU refuses is not given as published",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.trackErrors.set("mic", { errorCode: "internal_error" });
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        const seen = yield* collectMetadata(pushed);
        const retrying = yield* waitFor(pushed, "Retrying");
        expect(retrying.error).toMatchObject({
          _tag: "TrackError",
          trackName: "mic",
          errorCode: "internal_error"
        });
        expect(seen).toEqual([]);
        env.sfu.trackErrors.clear();
        yield* waitFor(pushed, "Published", 400);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("Q-24 a push request with no response replaces the session", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondOnce("/tracks/new", "network-error");
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      const published = yield* waitFor(pushed, "Published", 500);
      // The request was not repeated on the first session.
      expect(published.metadata.sessionId).toBe("session-1");
      expect(
        env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
      ).toEqual(["session-0", "session-1"]);
      expect(env.peerConnections.created[0]?.connectionState).toBe("closed");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("Q-24 a rejected SDP call replaces the session", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.peerConnections.configure = (pc) => {
        if (env.peerConnections.created.length === 0) {
          pc.failNext("setRemoteDescription");
        }
      };
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      const published = yield* waitFor(pushed, "Published", 500);
      expect(published.metadata.sessionId).toBe("session-1");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "NEG-05 a signaling state that is not stable after 5 s replaces the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          if (env.peerConnections.created.length === 0) pc.stabilizes = false;
        };
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
        yield* advance(4_900);
        expect(env.peerConnections.created).toHaveLength(1);
        const published = yield* waitFor(pushed, "Published", 1_000);
        expect(published.metadata.sessionId).toBe("session-1");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-36 a push fails when the session fails", () => {
    const env = makeTestEnvironment({ sessionRetry: Schedule.recurs(0) });
    return Effect.gen(function* () {
      env.sfu.respondAlways("/sessions/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      const failed = yield* waitFor(pushed, "Failed");
      expect(failed.error).toMatchObject({
        _tag: "SessionFailed",
        error: { _tag: "ApiResponseError", status: 503 }
      });
      // No new session is made, so the state stays failed.
      yield* advance(1_000);
      expect(yield* pushed.state.get).toMatchObject({ _tag: "Failed" });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-41 a failed push is not sent again after a reconnect", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.trackErrors.set("mic", { errorCode: "invalid_params" });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
        trackName: "mic"
      });
      yield* waitFor(pushed, "Failed");
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      env.peerConnections.latest().setConnectionState("failed");
      yield* advance(1_000);
      // A new session is made, and the failed track is not sent there.
      expect(env.sfu.sessions.has("session-1")).toBe(true);
      expect(
        env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
      ).toEqual(["session-0"]);
      expect(yield* pushed.state.get).toMatchObject({ _tag: "Failed" });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-45 the attempt count starts again on a new session", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 503,
        body: { errorCode: "internal_error" }
      });
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
        trackName: "mic"
      });
      yield* waitFor(pushed, "Retrying");
      yield* advance(260);
      expect(yield* pushed.state.get).toMatchObject({
        _tag: "Retrying",
        attempt: 2
      });
      env.peerConnections.latest().setConnectionState("failed");
      // The push waits for the new session before it tries again.
      yield* waitFor(pushed, "WaitingForSession", 1_000);
      const retrying = yield* waitFor(pushed, "Retrying", 1_000);
      // The retry cycle of the new session starts at 1 again.
      expect(retrying.attempt).toBe(1);
      expect(env.sfu.requestsTo("/tracks/new").at(-1)?.path.split("/")[2]).toBe(
        "session-1"
      );
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-45 a push waits for the session when its track arrives during Connecting",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/sessions/new", "hang");
        const realtime = yield* RealtimeClient;
        const source = yield* makeSource;
        const pushed = yield* realtime.push(fakeStream(source.stream));
        yield* advance(10);
        expect((yield* pushed.state.get)._tag).toBe("WaitingForTrack");
        yield* source.emit(audio());
        yield* advance(10);
        expect((yield* pushed.state.get)._tag).toBe("WaitingForSession");
        // When the session is open, the push starts there.
        yield* waitFor(pushed, "Published", 6_000);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 closing a push during negotiation does not wait for the response",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", "hang");
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pushed = yield* realtime
          .push(fakeStream(Stream.make(audio())), { trackName: "mic" })
          .pipe(Scope.provide(scope));
        yield* advance(5);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        // The close ends with no advance of the request time.
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
        expect((yield* pushed.state.get)._tag).not.toBe("Published");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 a push interrupted after the request is sent is closed when the response arrives",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            sessionDescription: { type: "answer", sdp: "{}" },
            tracks: [{ trackName: "mic", mid: "0" }]
          },
          holdBody: true
        });
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        const pushed = yield* realtime
          .push(fakeStream(Stream.make(audio())), { trackName: "mic" })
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
        expect((yield* pushed.state.get)._tag).not.toBe("Published");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 a push interrupted before the batch is sent is not sent",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        yield* realtime
          .push(fakeStream(Stream.make(audio())), { trackName: "mic" })
          .pipe(Scope.provide(scope));
        // The request waits in the batch. The test clock does not move.
        yield* advance(0);
        yield* advance(0);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(0);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.forkDetach
        );
        yield* advance(0);
        expect(closing.pollUnsafe()).toBeDefined();
        yield* advance(20);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(0);
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-42 a push starts on the new session without a wait for the old request",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", "hang");
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(fakeStream(Stream.make(audio())), {
          trackName: "mic"
        });
        yield* advance(5);
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        // The session fails while the request is in flight.
        env.peerConnections.latest().setConnectionState("failed");
        // The new session is made after the retry delay. The push starts
        // there at once, not after the time limit of the old request.
        yield* advance(300);
        expect(
          env.sfu.requestsTo("/tracks/new").map((r) => r.path.split("/")[2])
        ).toEqual(["session-0", "session-1"]);
        yield* waitFor(pushed, "Published", 500);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-46 PUSH-06 the data poll interval is 100 ms at most", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.peerConnections.configure = (pc) => {
        pc.sendersSendData = false;
      };
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(fakeStream(Stream.make(audio())));
      yield* waitFor(pushed, "WaitingForData");
      // The poll interval grows to its maximum.
      yield* advance(2_000);
      const { sender } = env.peerConnections.latest().transceiver("0");
      const calls = sender.statsCalls;
      // Set the data right after a check, so the next check is a full
      // interval away.
      yield* eventually(() => sender.statsCalls > calls);
      const startedAt = yield* Clock.currentTimeMillis;
      sender.sendsData = true;
      yield* waitFor(pushed, "Published", 1_000);
      const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
      expect(elapsed).toBeLessThanOrEqual(100);
    }).pipe(Effect.provide(env.layer));
  });
});
