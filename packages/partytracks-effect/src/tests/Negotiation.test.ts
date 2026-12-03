import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
});
