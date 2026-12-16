import { fakeStream } from "./fakes/broadcast";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { RealtimeClient } from "../effect/client/RealtimeClient";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  waitForTag as waitForState
} from "./helpers";

import type { SessionState } from "../effect/client/RealtimeClient";

const tag = (state: SessionState) => state._tag;

/** Keeps a session open by a push that waits for its first track. */
const useSession = Effect.gen(function* () {
  const realtime = yield* RealtimeClient;
  yield* realtime.push(fakeStream(Stream.never));
  return realtime;
});

const waitForTag = <Tag extends SessionState["_tag"]>(
  expected: Tag,
  limit?: number
) =>
  Effect.gen(function* () {
    const realtime = yield* RealtimeClient;
    return yield* waitForState(realtime.sessionState.get, expected, limit);
  });

describe("Session", () => {
  it.effect(
    "a rejected server-events handshake fails the session before media",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        env.sfu.respondOnce("/datachannels/establish", {
          status: 403,
          body: {}
        });
        const failure = yield* Effect.flip(
          Stream.runDrain(realtime.serverEvents)
        );
        expect(failure).toMatchObject({
          _tag: "ApiResponseError",
          status: 403
        });
        expect(yield* realtime.sessionState.get).toMatchObject({
          _tag: "Failed"
        });
        expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(0);
        expect(env.sfu.requestsTo("/datachannels/establish")).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("SESS-02 an unused client makes no requests", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      yield* advance(20);
      expect(tag(yield* realtime.sessionState.get)).toBe("Idle");
      expect(env.sfu.requests).toHaveLength(0);
      expect(env.peerConnections.created).toHaveLength(0);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "SESS-01 SESS-04 SESS-05 a session is one peer connection and one session ID",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        yield* useSession;
        const state = yield* waitForTag("Open");
        expect(state).toMatchObject({ _tag: "Open", sessionId: "session-0" });
        expect(
          env.sfu.requests.map((r) => `${r.method} ${r.path}`).sort()
        ).toEqual([
          "GET /generate-ice-servers",
          "POST /sessions/new",
          "POST /sessions/session-0/datachannels/establish",
          "PUT /sessions/session-0/renegotiate"
        ]);
        expect(env.peerConnections.created).toHaveLength(1);
        expect(env.peerConnections.latest().configuration).toEqual({
          iceServers: [{ urls: ["stun:stun.fake:3478"] }],
          bundlePolicy: "max-bundle"
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-04 the ICE server request is skipped when iceServers is given",
    () => {
      const env = makeTestEnvironment({ iceServers: [{ urls: "stun:mine" }] });
      return Effect.gen(function* () {
        yield* useSession;
        yield* waitForTag("Open");
        expect(env.sfu.requestsTo("/generate-ice-servers")).toHaveLength(0);
        expect(env.peerConnections.latest().configuration.iceServers).toEqual([
          { urls: "stun:mine" }
        ]);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-06 Open requires both a connected peer and an open data channel",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          pc.autoConnect = false;
          pc.autoOpen = false;
        };
        const realtime = yield* useSession;
        yield* advance(20);
        const pc = env.peerConnections.latest();
        expect(pc.channel).toMatchObject({
          label: "server-events",
          negotiated: true,
          id: 0
        });
        expect(tag(yield* realtime.sessionState.get)).not.toBe("Open");
        pc.setConnectionState("connected");
        yield* advance(10);
        expect(tag(yield* realtime.sessionState.get)).not.toBe("Open");
        pc.channel?.open();
        expect(yield* waitForTag("Open")).toMatchObject({
          connectionState: "connected"
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "push and pull wait for server-events on every session without listeners",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.peerConnections.configure = (pc) => {
          pc.autoOpen = false;
        };
        const realtime = yield* RealtimeClient;
        const push = yield* realtime.push(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio")))
        );
        const pull = yield* realtime.pull({
          location: "remote",
          sessionId: "publisher",
          trackName: "video"
        });
        for (const index of [0, 1]) {
          const channel = yield* eventually(
            () => env.peerConnections.created[index]?.channel,
            600
          );
          yield* advance(20);
          expect(env.sfu.requestsTo("/datachannels/establish")).toHaveLength(
            index + 1
          );
          expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(index * 2);
          channel.open();
          yield* waitForState(push.state.get, "Published");
          yield* waitForState(pull.state.get, "Live");
          expect(env.sfu.requestsTo("/tracks/new")).toHaveLength(
            (index + 1) * 2
          );
          if (index === 0) channel.close();
        }
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("SESS-12 the Open state has the current peer connection", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      yield* useSession;
      const first = yield* waitForTag("Open");
      expect(first.peerConnection).toBe(env.peerConnections.created[0]);
      env.peerConnections.latest().setConnectionState("failed");
      yield* waitForTag("Reconnecting");
      const second = yield* waitForTag("Open", 500);
      expect(second.peerConnection).toBe(env.peerConnections.created[1]);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("SESS-13 BUG-08 the state has the current connection state", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* useSession;
      yield* waitForTag("Open");
      env.peerConnections.latest().setConnectionState("connecting");
      yield* advance(2);
      expect(yield* realtime.sessionState.get).toMatchObject({
        connectionState: "connecting"
      });
      env.peerConnections.latest().setConnectionState("connected");
      yield* advance(2);
      expect(yield* realtime.sessionState.get).toMatchObject({
        connectionState: "connected"
      });
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "SESS-03 Q-05 the session closes 5 s after the last use ends",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        yield* realtime
          .push(fakeStream(Stream.never))
          .pipe(Scope.provide(scope));
        yield* waitForTag("Open");
        yield* Scope.close(scope, Exit.void);
        yield* advance(4000);
        expect(tag(yield* realtime.sessionState.get)).toBe("Open");
        yield* advance(1100);
        expect(tag(yield* realtime.sessionState.get)).toBe("Idle");
        expect(env.peerConnections.latest().connectionState).toBe("closed");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-03 Q-05 a new use in the idle time keeps the same session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const scope = yield* Scope.make();
        yield* realtime
          .push(fakeStream(Stream.never))
          .pipe(Scope.provide(scope));
        yield* waitForTag("Open");
        yield* Scope.close(scope, Exit.void);
        yield* advance(3000);
        yield* realtime.push(fakeStream(Stream.never));
        yield* advance(6000);
        expect(yield* realtime.sessionState.get).toMatchObject({
          _tag: "Open",
          sessionId: "session-0"
        });
        expect(env.peerConnections.created).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect.each([
    [
      "SESS-07 connectionState failed",
      "connection",
      "failed",
      "connection-failed"
    ],
    [
      "SESS-07 connectionState closed",
      "connection",
      "closed",
      "connection-closed"
    ],
    ["SESS-08 iceConnectionState failed", "ice", "failed", "ice-failed"],
    ["SESS-08 iceConnectionState closed", "ice", "closed", "ice-closed"]
  ] as const)("%s replaces the session", ([, kind, value, reason]) => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* useSession;
      yield* waitForTag("Open");
      const first = env.peerConnections.latest();
      if (kind === "connection") first.setConnectionState(value);
      else first.setIceConnectionState(value);
      const reconnecting = yield* waitForTag("Reconnecting");
      expect(reconnecting).toMatchObject({
        error: { _tag: "PeerConnectionFailed", reason }
      });
      // SESS-10: a new session ID and a new peer connection.
      yield* advance(300);
      expect(yield* realtime.sessionState.get).toMatchObject({
        _tag: "Open",
        sessionId: "session-1"
      });
      expect(env.peerConnections.created).toHaveLength(2);
      expect(first.operations).toContain("close");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "SESS-09 iceConnectionState disconnected for 7 s replaces the session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* useSession;
        yield* waitForTag("Open");
        env.peerConnections.latest().setIceConnectionState("disconnected");
        yield* advance(6900);
        expect(tag(yield* realtime.sessionState.get)).toBe("Open");
        yield* advance(200);
        expect(yield* realtime.sessionState.get).toMatchObject({
          _tag: "Reconnecting",
          error: { reason: "ice-disconnected-timeout" }
        });
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("SESS-09 an ICE state change stops the 7 s timer", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* useSession;
      yield* waitForTag("Open");
      const peerConnection = env.peerConnections.latest();
      peerConnection.setIceConnectionState("disconnected");
      yield* advance(5000);
      peerConnection.setIceConnectionState("connected");
      yield* advance(5000);
      expect(tag(yield* realtime.sessionState.get)).toBe("Open");
      expect(env.peerConnections.created).toHaveLength(1);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "SESS-11 SESS-14 BUG-06 a session that cannot be made is tried again with backoff, and the error is in the state",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        env.sfu.respondAlways("/sessions/new", "network-error");
        const realtime = yield* useSession;
        const first = yield* waitForTag("Reconnecting");
        expect(first).toMatchObject({
          attempt: 1,
          error: { _tag: "ApiTransportError" }
        });
        // Delays: 250 ms, 500 ms, 1 s.
        yield* advance(260);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
        yield* advance(510);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(3);
        yield* advance(900);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(3);
        yield* advance(200);
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(4);
        expect(yield* realtime.sessionState.get).toMatchObject({
          _tag: "Reconnecting",
          attempt: 4
        });
        env.sfu.reset();
        yield* advance(2100);
        expect(tag(yield* realtime.sessionState.get)).toBe("Open");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-11 BUG-07 the delay grows when each new connection fails",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        yield* useSession;
        yield* waitForTag("Open");
        // Each session fails before the stability timer expires.
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(260);
        expect(env.peerConnections.created).toHaveLength(2);
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(260);
        expect(env.peerConnections.created).toHaveLength(2);
        yield* advance(250);
        expect(env.peerConnections.created).toHaveLength(3);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-11 a session that was connected for 10 s starts the delay again",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* useSession;
        yield* waitForTag("Open");
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(260);
        env.peerConnections.latest().setConnectionState("connected");
        yield* advance(10_000);
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(5);
        // No delay: the new session is made immediately.
        expect(env.peerConnections.created).toHaveLength(3);
        expect(tag(yield* realtime.sessionState.get)).toBe("Open");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "a retry policy that ends leaves the session in the Failed state",
    () => {
      const env = makeTestEnvironment({ sessionRetry: Schedule.recurs(1) });
      return Effect.gen(function* () {
        env.sfu.respondAlways("/sessions/new", "network-error");
        const realtime = yield* useSession;
        yield* advance(50);
        expect(yield* realtime.sessionState.get).toMatchObject({
          _tag: "Failed",
          error: { _tag: "ApiTransportError" }
        });
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect("BUG-35 an unauthorized sessions/new gives Failed", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/sessions/new", {
        status: 401,
        body: { errorCode: "unauthorized" }
      });
      const realtime = yield* useSession;
      const failed = yield* waitForTag("Failed");
      expect(failed.error).toMatchObject({
        _tag: "ApiResponseError",
        status: 401,
        errorCode: "unauthorized"
      });
      expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(1);
      yield* TestClock.adjust("60 seconds");
      yield* advance(0);
      expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(1);
      expect(tag(yield* realtime.sessionState.get)).toBe("Failed");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-35 a not_found of the ICE server request gives Failed", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/generate-ice-servers", {
        status: 404,
        body: { errorCode: "not_found" }
      });
      const realtime = yield* useSession;
      const failed = yield* waitForTag("Failed");
      expect(failed.error).toMatchObject({
        _tag: "ApiResponseError",
        status: 404,
        errorCode: "not_found"
      });
      expect(env.sfu.requestsTo("/generate-ice-servers")).toHaveLength(1);
      yield* TestClock.adjust("60 seconds");
      yield* advance(0);
      expect(env.sfu.requestsTo("/generate-ice-servers")).toHaveLength(1);
      expect(tag(yield* realtime.sessionState.get)).toBe("Failed");
    }).pipe(Effect.provide(env.layer));
  });

  it.effect("BUG-35 a 503 of sessions/new is tried again", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      env.sfu.respondAlways("/sessions/new", { status: 503, body: {} });
      yield* useSession;
      const reconnecting = yield* waitForTag("Reconnecting");
      expect(reconnecting).toMatchObject({
        attempt: 1,
        error: { _tag: "ApiResponseError", status: 503 }
      });
      yield* advance(260);
      expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
    }).pipe(Effect.provide(env.layer));
  });

  it.effect(
    "BUG-35 after Failed and the idle time, a new push starts a new session",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        env.sfu.respondAlways("/sessions/new", {
          status: 401,
          body: { errorCode: "unauthorized" }
        });
        const scope = yield* Scope.make();
        yield* realtime
          .push(fakeStream(Stream.never))
          .pipe(Scope.provide(scope));
        yield* waitForTag("Failed");
        yield* Scope.close(scope, Exit.void);
        yield* advance(5100);
        expect(tag(yield* realtime.sessionState.get)).toBe("Idle");
        env.sfu.reset();
        yield* realtime.push(fakeStream(Stream.never));
        yield* waitForTag("Open");
        expect(env.sfu.requestsTo("/sessions/new")).toHaveLength(2);
        expect(env.peerConnections.created).toHaveLength(1);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-37 a session that connects and disconnects is not stable",
    () => {
      const env = makeTestEnvironment({ sessionStableAfter: "10 seconds" });
      return Effect.gen(function* () {
        yield* useSession;
        yield* waitForTag("Open");
        const first = env.peerConnections.latest();
        first.setConnectionState("connected");
        yield* advance(5000);
        first.setConnectionState("disconnected");
        yield* advance(5);
        first.setConnectionState("connected");
        yield* advance(6000);
        first.setConnectionState("failed");
        const reconnecting = yield* waitForTag("Reconnecting");
        expect(reconnecting).toMatchObject({ attempt: 1 });
        // The first delay of the policy: 250 ms.
        yield* advance(260);
        expect(env.peerConnections.created).toHaveLength(2);
        // The second session fails at once, so the delay is the second one.
        env.peerConnections.latest().setConnectionState("failed");
        yield* advance(260);
        expect(env.peerConnections.created).toHaveLength(2);
        yield* advance(250);
        expect(env.peerConnections.created).toHaveLength(3);
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "BUG-37 a session connected for sessionStableAfter is stable",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* useSession;
        yield* waitForTag("Open");
        const first = env.peerConnections.latest();
        first.setConnectionState("connected");
        yield* advance(10_000);
        first.setConnectionState("failed");
        yield* advance(5);
        // No delay: the new session is made immediately.
        expect(env.peerConnections.created).toHaveLength(2);
        expect(tag(yield* realtime.sessionState.get)).toBe("Open");
      }).pipe(Effect.provide(env.layer));
    }
  );

  it.effect(
    "SESS-15 BUG-09 transceivers gives live events with no replay",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const seen: string[] = [];
        yield* realtime.push(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio")))
        );
        yield* waitForTag("Open");
        yield* advance(20);
        yield* realtime.transceivers.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              seen.push(`${event.direction}:${event.transceiver.mid}`);
            })
          ),
          Effect.forkScoped
        );
        yield* advance(5);
        // The first transceiver was added before the subscription.
        expect(seen).toEqual([]);
        yield* realtime.push(
          fakeStream(Stream.make(new FakeMediaStreamTrack("video")))
        );
        yield* advance(20);
        expect(seen).toEqual(["send:1"]);
      }).pipe(Effect.provide(env.layer));
    }
  );
});
