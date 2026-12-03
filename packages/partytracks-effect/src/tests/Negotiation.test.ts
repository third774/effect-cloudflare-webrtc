import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { PartyTracks } from "../effect/client/PartyTracks";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  waitForTag
} from "./helpers";

import type { TrackMetadata } from "../effect/client/TrackMetadata";

const audio = () => new FakeMediaStreamTrack("audio");
const remote = (trackName: string): TrackMetadata => ({
  sessionId: "publisher",
  trackName,
  location: "remote"
});

const trackCounts = (requests: ReadonlyArray<{ readonly body: unknown }>) =>
  requests.map(({ body }) =>
    typeof body === "object" &&
    body !== null &&
    "tracks" in body &&
    Array.isArray(body.tracks)
      ? body.tracks.length
      : 0
  );

describe("Negotiation", () => {
  it.effect("NEG-02 pushes that are made together go into one request", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pushes = yield* Effect.forEach(
        ["mic", "camera", "screen"],
        (trackName) => partyTracks.push(Stream.make(audio()), { trackName })
      );
      for (const pushed of pushes) {
        yield* waitForTag(pushed.state.get, "Published");
      }
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
      expect(env.sfu.requestsTo("/tracks/new")[0]?.body).toMatchObject({
        tracks: [
          { trackName: "mic", mid: "0" },
          { trackName: "camera", mid: "1" },
          { trackName: "screen", mid: "2" }
        ]
      });
      expect(env.peerConnections.latest().operations).toEqual([
        "addTransceiver",
        "addTransceiver",
        "addTransceiver",
        "createOffer",
        "setLocalDescription:offer",
        "setRemoteDescription:answer"
      ]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("NEG-02 pulls that are made together go into one request", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pulls = yield* Effect.forEach(["a", "b", "c"], (trackName) =>
        partyTracks.pull(remote(trackName))
      );
      for (const pulled of pulls) {
        yield* waitForTag(pulled.state.get, "Live");
      }
      expect(trackCounts(env.sfu.requestsTo("/tracks/new"))).toEqual([3]);
      expect(env.sfu.requestsTo("/renegotiate")).toHaveLength(1);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "NEG-03 BUG-17 a batch has a maximum of 32 tracks, and no batch is empty",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const pulls = yield* Effect.forEach(
          Array.from({ length: 40 }, (_, i) => `track-${i}`),
          (trackName) => partyTracks.pull(remote(trackName))
        );
        for (const pulled of pulls) {
          yield* waitForTag(pulled.state.get, "Live");
        }
        expect(trackCounts(env.sfu.requestsTo("/tracks/new"))).toEqual([32, 8]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("NEG-03 maxBatchSize sets the maximum", () => {
    const env = makeTestEnvironment({ maxBatchSize: 2 });
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pulls = yield* Effect.forEach(["a", "b", "c"], (trackName) =>
        partyTracks.pull(remote(trackName))
      );
      for (const pulled of pulls) {
        yield* waitForTag(pulled.state.get, "Live");
      }
      expect(trackCounts(env.sfu.requestsTo("/tracks/new"))).toEqual([2, 1]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("NEG-01 the exchanges of a session run one at a time", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(Stream.make(audio()));
      const pulled = yield* partyTracks.pull(remote("camera"));
      yield* waitForTag(pushed.state.get, "Published");
      yield* waitForTag(pulled.state.get, "Live");
      const { operations } = env.peerConnections.latest();
      const pushExchange = [
        "addTransceiver",
        "createOffer",
        "setLocalDescription:offer",
        "setRemoteDescription:answer"
      ];
      const pullExchange = [
        "setRemoteDescription:offer",
        "createAnswer",
        "setLocalDescription:answer"
      ];
      // The order of the two exchanges is not important. They do not mix.
      expect([
        [...pushExchange, ...pullExchange],
        [...pullExchange, ...pushExchange]
      ]).toContainEqual(operations);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("NEG-01 a failed exchange does not stop the queue", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.trackErrors.set("bad", { errorCode: "invalid_params" });
      const partyTracks = yield* PartyTracks;
      const bad = yield* partyTracks.push(Stream.make(audio()), {
        trackName: "bad"
      });
      yield* waitForTag(bad.state.get, "Failed");
      const good = yield* partyTracks.push(Stream.make(audio()), {
        trackName: "good"
      });
      yield* waitForTag(good.state.get, "Published");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("NEG-04 when a batch fails each entry of the batch fails", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/tracks/new", {
        status: 400,
        body: { errorCode: "invalid_params" }
      });
      const partyTracks = yield* PartyTracks;
      const a = yield* partyTracks.pull(remote("a"));
      const b = yield* partyTracks.pull(remote("b"));
      const failedA = yield* waitForTag(a.state.get, "Failed");
      const failedB = yield* waitForTag(b.state.get, "Failed");
      expect(failedA.error).toEqual(failedB.error);
      expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "CLOSE-02 CLOSE-03 BUG-16 tracks that are closed together go into one request, and each transceiver is stopped before the offer",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const scope = yield* Scope.make();
        const pushes = yield* Effect.forEach(["a", "b", "c"], (trackName) =>
          partyTracks.push(Stream.make(audio()), { trackName })
        ).pipe(Scope.provide(scope));
        for (const pushed of pushes) {
          yield* waitForTag(pushed.state.get, "Published");
        }
        // One track stays, so that the session can negotiate the close.
        const kept = yield* partyTracks.push(Stream.make(audio()));
        yield* waitForTag(kept.state.get, "Published");
        const peerConnection = env.peerConnections.latest();
        const stoppedAtOffer: boolean[][] = [];
        peerConnection.onCreateOffer = () => {
          stoppedAtOffer.push(
            peerConnection.allTransceivers.map((t) => t.stopped)
          );
        };
        yield* Scope.close(scope, Exit.void);
        yield* advance(20);
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(1);
        expect(env.sfu.sessions.get("session-0")?.closed.toSorted()).toEqual([
          "0",
          "1",
          "2"
        ]);
        expect(stoppedAtOffer).toEqual([[true, true, true, false]]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "CLOSE-01 BUG-21 a track is closed also when the connection is not connected",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          pc.autoConnect = false;
        };
        const partyTracks = yield* PartyTracks;
        const scope = yield* Scope.make();
        const pushed = yield* partyTracks
          .push(Stream.make(audio()))
          .pipe(Scope.provide(scope));
        yield* waitForTag(pushed.state.get, "Published");
        env.peerConnections.latest().setConnectionState("disconnected");
        yield* Scope.close(scope, Exit.void);
        yield* advance(20);
        expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("CLOSE-05 no close request is sent after the session ended", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/sessions/new", "network-error");
      const partyTracks = yield* PartyTracks;
      const scope = yield* Scope.make();
      env.sfu.reset();
      const pushed = yield* partyTracks
        .push(Stream.make(audio()))
        .pipe(Scope.provide(scope));
      yield* waitForTag(pushed.state.get, "Published");
      env.sfu.respondAlways("/sessions/new", "network-error");
      env.peerConnections.latest().setConnectionState("failed");
      yield* waitForTag(pushed.state.get, "WaitingForSession");
      yield* Scope.close(scope, Exit.void);
      yield* advance(50);
      expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(0);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-22 a close that the SFU refuses is tried again", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const scope = yield* Scope.make();
      const pushed = yield* partyTracks
        .push(Stream.make(audio()))
        .pipe(Scope.provide(scope));
      yield* waitForTag(pushed.state.get, "Published");
      env.sfu.respondOnce("/tracks/close", {
        status: 503,
        body: { errorCode: "temporarily_unavailable_error" }
      });
      yield* Scope.close(scope, Exit.void);
      yield* eventually(
        () => env.sfu.requestsTo("/tracks/close").length === 2,
        400
      );
      yield* advance(5);
      const peerConnection = env.peerConnections.latest();
      expect(peerConnection.signalingState).toBe("stable");
      expect(env.sfu.sessions.get("session-0")?.closed).toEqual(["0"]);
      // The session is the same. One refused close does not replace it.
      expect(env.peerConnections.created).toHaveLength(1);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-22 Q-24 a close with no response replaces the session", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const scope = yield* Scope.make();
      const closing = yield* partyTracks
        .push(Stream.make(audio()))
        .pipe(Scope.provide(scope));
      const staying = yield* partyTracks.push(Stream.make(audio()));
      yield* waitForTag(closing.state.get, "Published");
      yield* waitForTag(staying.state.get, "Published");
      env.sfu.respondOnce("/tracks/close", "network-error");
      yield* Scope.close(scope, Exit.void);
      yield* waitForTag(staying.state.get, "WaitingForSession");
      const published = yield* waitForTag(staying.state.get, "Published", 500);
      expect(published.metadata.sessionId).toBe("session-1");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-22 a negotiated close that the SFU refuses one time is tried again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const closing = yield* Scope.make();
        const closingTrack = yield* partyTracks
          .push(Stream.make(audio()))
          .pipe(Scope.provide(closing));
        const stayingTrack = yield* partyTracks.push(Stream.make(audio()));
        yield* waitForTag(closingTrack.state.get, "Published");
        yield* waitForTag(stayingTrack.state.get, "Published");
        env.sfu.respondOnce("/tracks/close", {
          status: 503,
          body: { errorCode: "temporarily_unavailable_error" }
        });
        yield* Scope.close(closing, Exit.void);
        yield* eventually(
          () => env.sfu.requestsTo("/tracks/close").length === 2,
          400
        );
        yield* advance(5);
        const closes = env.sfu.requestsTo("/tracks/close");
        // The second attempt is a new offer for the same track.
        expect(closes[1]?.body).toMatchObject({
          force: false,
          sessionDescription: { type: "offer" },
          tracks: [{ mid: "0" }]
        });
        expect(env.peerConnections.created).toHaveLength(1);
        expect(env.peerConnections.latest().signalingState).toBe("stable");
        expect((yield* stayingTrack.state.get)._tag).toBe("Published");
        expect((yield* partyTracks.session.get)._tag).toBe("Open");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-39 a per-track session_error of a push replaces the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            sessionDescription: { type: "answer", sdp: "{}" },
            tracks: [{ trackName: "bad", mid: "0", errorCode: "session_error" }]
          }
        });
        const partyTracks = yield* PartyTracks;
        const pushed = yield* partyTracks.push(Stream.make(audio()), {
          trackName: "bad"
        });
        const published = yield* waitForTag(pushed.state.get, "Published", 500);
        expect(published.metadata.sessionId).toBe("session-1");
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-39 a per-track invalid_session_description of a pull replaces the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondOnce("/tracks/new", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            tracks: [
              {
                trackName: "a",
                sessionId: "publisher",
                mid: "0",
                errorCode: "invalid_session_description"
              }
            ]
          }
        });
        const partyTracks = yield* PartyTracks;
        const pulled = yield* partyTracks.pull(remote("a"));
        yield* waitForTag(pulled.state.get, "Live", 500);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
        expect(env.sfu.sessions.get("session-1")?.pulled.size).toBe(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-44 a close_track_error response is not tried again", () => {
    const env = makeTestEnvironment({
      trackRetry: Schedule.spaced("10 millis")
    });
    const warnings: string[] = [];
    const collector = Logger.make((options) => {
      if (options.logLevel === "Warn") warnings.push(String(options.message));
    });
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const scope = yield* Scope.make();
      const pushed = yield* partyTracks
        .push(Stream.make(audio()))
        .pipe(Scope.provide(scope));
      yield* waitForTag(pushed.state.get, "Published");
      env.sfu.respondOnce("/tracks/close", {
        status: 200,
        body: { errorCode: "close_track_error" }
      });
      yield* Scope.close(scope, Exit.void);
      yield* advance(100);
      expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(1);
      expect(warnings).toEqual([]);
      expect((yield* partyTracks.session.get)._tag).toBe("Open");
    }).pipe(
      Effect.provide(env.layer),
      Effect.provide(Logger.layer([collector]))
    );
  });

  it.effect(
    "BUG-44 a negotiated close with per-track close_track_error does not replace the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const closing = yield* Scope.make();
        const closingTrack = yield* partyTracks
          .push(Stream.make(audio()))
          .pipe(Scope.provide(closing));
        const stayingTrack = yield* partyTracks.push(Stream.make(audio()));
        yield* waitForTag(closingTrack.state.get, "Published");
        yield* waitForTag(stayingTrack.state.get, "Published");
        env.sfu.respondOnce("/tracks/close", {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            tracks: [{ mid: "0", errorCode: "close_track_error" }]
          }
        });
        yield* Scope.close(closing, Exit.void);
        yield* advance(20);
        expect(env.peerConnections.created).toHaveLength(1);
        expect(env.peerConnections.latest().signalingState).toBe("stable");
        const later = yield* partyTracks.push(Stream.make(audio()));
        const published = yield* waitForTag(later.state.get, "Published", 500);
        expect(published.metadata.sessionId).toBe("session-0");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-57 a failed push is tried again with the same transceiver",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (peerConnection) => {
          peerConnection.keepsMidOnRollback = true;
        };
        env.sfu.respondOnce("/tracks/new", {
          status: 503,
          body: { errorCode: "temporarily_unavailable_error" }
        });
        const partyTracks = yield* PartyTracks;
        const pushed = yield* partyTracks.push(Stream.make(audio()), {
          trackName: "mic"
        });
        yield* waitForTag(pushed.state.get, "Published", 1_000);
        const requests = env.sfu.requestsTo("/tracks/new");
        expect(requests).toHaveLength(2);
        // The second attempt uses the same transceiver, and thus the same mid.
        expect(requests[0]?.body).toMatchObject({ tracks: [{ mid: "0" }] });
        expect(requests[1]?.body).toMatchObject({ tracks: [{ mid: "0" }] });
        const peerConnection = env.peerConnections.latest();
        expect(peerConnection.allTransceivers).toHaveLength(1);
        expect(peerConnection.allTransceivers[0]?.stopped).toBe(false);
        expect(env.peerConnections.created).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-57 the push shows Retrying during the retry in the batch",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (peerConnection) => {
          peerConnection.keepsMidOnRollback = true;
        };
        env.sfu.respondOnce("/tracks/new", {
          status: 503,
          body: { errorCode: "temporarily_unavailable_error" }
        });
        const partyTracks = yield* PartyTracks;
        const pushed = yield* partyTracks.push(Stream.make(audio()));
        const retrying = yield* waitForTag(pushed.state.get, "Retrying");
        expect(retrying).toMatchObject({
          attempt: 1,
          error: {
            _tag: "ApiResponseError",
            errorCode: "temporarily_unavailable_error"
          }
        });
        const peerConnection = env.peerConnections.latest();
        expect(peerConnection.allTransceivers).toHaveLength(1);
        expect(peerConnection.allTransceivers[0]?.stopped).toBe(false);
        expect(peerConnection.signalingState).toBe("stable");
        // The retry comes after the delay, in the same exchange.
        yield* advance(200);
        expect((yield* pushed.state.get)._tag).toBe("Retrying");
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(1);
        yield* waitForTag(pushed.state.get, "Published", 200);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-57 after the last retry the session is replaced and the push is sent on the new session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        for (let i = 0; i < 4; i++) {
          env.sfu.respondOnce("/tracks/new", {
            status: 503,
            body: { errorCode: "temporarily_unavailable_error" }
          });
        }
        const partyTracks = yield* PartyTracks;
        const pushed = yield* partyTracks.push(Stream.make(audio()), {
          trackName: "mic"
        });
        const published = yield* waitForTag(
          pushed.state.get,
          "Published",
          5_000
        );
        expect(published.metadata.sessionId).toBe("session-1");
        expect(
          env.sfu
            .requestsTo("/tracks/new")
            .map((request) => request.path.split("/")[2])
        ).toEqual([
          "session-0",
          "session-0",
          "session-0",
          "session-0",
          "session-1"
        ]);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
        const oldPeerConnection = env.peerConnections.created[0];
        expect(oldPeerConnection?.allTransceivers).toHaveLength(1);
        expect(oldPeerConnection?.allTransceivers[0]?.stopped).toBe(false);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-57 a push that fails with a Fail error replaces the session and fails",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const staying = yield* partyTracks.push(Stream.make(audio()), {
          trackName: "staying"
        });
        yield* waitForTag(staying.state.get, "Published");
        env.sfu.respondOnce("/tracks/new", {
          status: 400,
          body: { errorCode: "invalid_params" }
        });
        const failing = yield* partyTracks.push(Stream.make(audio()), {
          trackName: "failing"
        });
        const failed = yield* waitForTag(failing.state.get, "Failed");
        expect(failed.error).toMatchObject({ errorCode: "invalid_params" });
        // The session is replaced, so the other push is sent again there.
        yield* waitForTag(staying.state.get, "WaitingForSession", 500);
        const published = yield* waitForTag(
          staying.state.get,
          "Published",
          500
        );
        expect(published.metadata.sessionId).toBe("session-1");
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
        expect(
          env.sfu
            .requestsTo("/tracks/new")
            .map((request) => request.path.split("/")[2])
        ).toContain("session-1");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-34 a createOffer that does not end releases the queue", () => {
    const env = makeTestEnvironment({ negotiationTimeout: "20 millis" });
    return Effect.gen(function* () {
      env.peerConnections.configure = (peerConnection) => {
        if (env.peerConnections.created.length === 0) {
          peerConnection.hangNext("createOffer");
        }
      };
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(Stream.make(audio()));
      const published = yield* waitForTag(pushed.state.get, "Published", 500);
      expect(published.metadata.sessionId).toBe("session-1");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-34 a replaceTrack(null) that does not end does not block the close",
    () => {
      const env = makeTestEnvironment({ negotiationTimeout: "20 millis" });
      return Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const scope = yield* Scope.make();
        const pushed = yield* partyTracks
          .push(Stream.make(audio()))
          .pipe(Scope.provide(scope));
        yield* waitForTag(pushed.state.get, "Published");
        env.peerConnections
          .latest()
          .transceiver("0").sender.hangNextReplaceTrack = true;
        yield* Scope.close(scope, Exit.void);
        yield* advance(50);
        expect(env.sfu.requestsTo("/tracks/close")).toHaveLength(1);
        expect(env.peerConnections.created).toHaveLength(1);
        const later = yield* partyTracks.push(Stream.make(audio()));
        const published = yield* waitForTag(later.state.get, "Published", 500);
        expect(published.metadata.sessionId).toBe("session-0");
      }).pipe(Effect.provide(env.layer));
    }
  );
});
