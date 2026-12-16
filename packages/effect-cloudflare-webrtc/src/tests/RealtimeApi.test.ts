import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { browserRequestInit } from "../effect/client/RealtimeClient";
import { RealtimeApi, sessionTokenHeader } from "../effect/client/RealtimeApi";
import { fakePrefix, FakeSfu } from "./fakes/FakeSfu";

import type { RealtimeConfig } from "../effect/client/Config";

const withApi = <A, E>(
  f: (api: RealtimeApi["Service"], sfu: FakeSfu) => Effect.Effect<A, E>,
  config: RealtimeConfig = {}
) => {
  const sfu = new FakeSfu();
  return Effect.gen(function* () {
    const api = yield* RealtimeApi;
    return yield* f(api, sfu);
  }).pipe(
    Effect.provide(RealtimeApi.layer({ prefix: fakePrefix, ...config })),
    Effect.provide(sfu.layer)
  );
};

const session = { sessionId: "session-0", token: undefined };

describe("RealtimeApi", () => {
  it.effect(
    "server-events accepts additional fields and checks the channel allocation",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          const path = "/datachannels/establish";
          const offer = {
            sessionDescription: { type: "offer", sdp: "offer" },
            dataChannel: {
              dataChannelName: "server-events",
              id: 0,
              future: true
            },
            future: { version: 2 }
          };
          sfu.respondOnce(path, { status: 200, body: offer });
          const result = yield* api.establishServerEvents(session);
          expect(result.dataChannel.id).toBe(0);
          expect(sfu.requests[0]?.body).toEqual({
            dataChannel: {
              location: "remote",
              dataChannelName: "server-events"
            }
          });
          for (const dataChannel of [
            { dataChannelName: "other", id: 1 },
            { dataChannelName: "server-events", id: 65535 },
            { errorCode: "not_found" }
          ]) {
            sfu.respondOnce(path, {
              status: 200,
              body: { ...offer, dataChannel }
            });
            const error = yield* Effect.flip(
              api.establishServerEvents(session)
            );
            expect(error._tag).toBe("ApiInvalidResponse");
          }
        })
      )
  );
  it.effect("API-01 each request uses the prefix", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        const created = yield* api.newSession;
        yield* api.pushTracks(created, "{}", [{ trackName: "a", mid: "0" }]);
        expect(created.sessionId).toBe("session-0");
        expect(sfu.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
          "POST /sessions/new",
          "POST /sessions/session-0/tracks/new"
        ]);
      })
    )
  );

  it.effect(
    "API-02 BUG-04 the extra parameters are on each request, also the ICE server request",
    () =>
      withApi(
        (api, sfu) =>
          Effect.gen(function* () {
            yield* api.newSession;
            yield* api.iceServers;
            expect(sfu.requests.map((r) => r.search)).toEqual([
              "?room=1&user=2",
              "?room=1&user=2"
            ]);
          }),
        { apiExtraParams: "room=1&user=2" }
      )
  );

  it.effect(
    "API-03 BUG-04 the headers are on each request, also the ICE server request",
    () =>
      withApi(
        (api, sfu) =>
          Effect.gen(function* () {
            yield* api.newSession;
            yield* api.iceServers;
            expect(sfu.requests.map((r) => r.headers["authorization"])).toEqual(
              ["Bearer abc", "Bearer abc"]
            );
          }),
        { headers: { Authorization: "Bearer abc" } }
      )
  );

  it.effect("API-03 a header function is called for each request", () => {
    let calls = 0;
    return withApi(
      (api, sfu) =>
        Effect.gen(function* () {
          yield* api.newSession;
          yield* api.newSession;
          expect(sfu.requests.map((r) => r.headers["x-count"])).toEqual([
            "1",
            "2"
          ]);
        }),
      { headers: () => ({ "x-count": String(++calls) }) }
    );
  });

  it.effect("the ICE servers have the shape of RTCIceServer", () =>
    withApi((api) =>
      Effect.gen(function* () {
        expect(yield* api.iceServers).toEqual([
          { urls: ["stun:stun.fake:3478"] }
        ]);
      })
    )
  );

  it.effect(
    "API-06 BUG-01 the history has each request and each response",
    () =>
      withApi((api) =>
        Effect.gen(function* () {
          const events = yield* api.events.pipe(
            Stream.take(2),
            Stream.runCollect,
            Effect.forkChild
          );
          yield* Effect.yieldNow;
          yield* api.newSession;
          const expected = [
            {
              type: "request",
              method: "POST",
              endpoint: `${fakePrefix}/sessions/new`,
              body: undefined
            },
            {
              type: "response",
              endpoint: `${fakePrefix}/sessions/new`,
              status: 200,
              body: { sessionId: "session-0" }
            }
          ];
          expect(yield* api.history).toEqual(expected);
          expect(yield* Fiber.join(events)).toEqual(expected);
        })
      )
  );

  it.effect("API-06 BUG-02 the history keeps 100 entries by default", () =>
    withApi((api) =>
      Effect.gen(function* () {
        yield* Effect.repeat(api.newSession, { times: 60 });
        expect(yield* api.history).toHaveLength(100);
      })
    )
  );

  it.effect("API-06 maxApiHistory sets the limit of the history", () =>
    withApi(
      (api) =>
        Effect.gen(function* () {
          yield* Effect.repeat(api.newSession, { times: 5 });
          const history = yield* api.history;
          expect(history).toHaveLength(3);
          expect(history.at(-1)?.type).toBe("response");
        }),
      { maxApiHistory: 3 }
    )
  );

  it.effect(
    "API-07 BUG-03 a 401 response with a text body is an ApiResponseError",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/tracks/new", { status: 401, text: "unauthorized" });
          const error = yield* Effect.flip(api.pullTracks(session, []));
          expect(error).toMatchObject({
            _tag: "ApiResponseError",
            status: 401
          });
        })
      )
  );

  it.effect("BUG-03 an error status keeps the error code of the body", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/tracks/new", {
          status: 410,
          body: { errorCode: "session_error", errorDescription: "gone" }
        });
        const error = yield* Effect.flip(api.pullTracks(session, []));
        expect(error).toMatchObject({
          _tag: "ApiResponseError",
          status: 410,
          errorCode: "session_error",
          errorDescription: "gone"
        });
      })
    )
  );

  it.effect(
    "BUG-03 an error code in a 200 response is an ApiResponseError",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/tracks/new", {
            status: 200,
            body: { errorCode: "invalid_params" }
          });
          const error = yield* Effect.flip(api.pullTracks(session, []));
          expect(error).toMatchObject({
            _tag: "ApiResponseError",
            status: 200,
            errorCode: "invalid_params"
          });
        })
      )
  );

  it.effect(
    "BUG-03 a 200 response that is not JSON is an ApiInvalidResponse",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/sessions/new", { status: 200, text: "<html>" });
          const error = yield* Effect.flip(api.newSession);
          expect(error._tag).toBe("ApiInvalidResponse");
        })
      )
  );

  it.effect(
    "BUG-03 a session response with no sessionId is an ApiInvalidResponse",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/sessions/new", { status: 200, body: {} });
          const error = yield* Effect.flip(api.newSession);
          expect(error._tag).toBe("ApiInvalidResponse");
        })
      )
  );

  it.effect("API-05 Q-12 a redirect response is an ApiAuthRedirect", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/sessions/new", "redirect");
        const error = yield* Effect.flip(api.newSession);
        expect(error._tag).toBe("ApiAuthRedirect");
      })
    )
  );

  it.effect("a request with no response is an ApiTransportError", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/sessions/new", "network-error");
        const error = yield* Effect.flip(api.newSession);
        expect(error._tag).toBe("ApiTransportError");
      })
    )
  );

  it.effect("a request that takes more than 5 s is an ApiTransportError", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/sessions/new", "hang");
        const fiber = yield* Effect.forkChild(Effect.flip(api.newSession));
        yield* TestClock.adjust("5 seconds");
        const error = yield* Fiber.join(fiber);
        expect(error._tag).toBe("ApiTransportError");
      })
    )
  );

  it.effect("BUG-34 a response body that does not end times out", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/sessions/new", "hang-body");
        const fiber = yield* Effect.forkChild(Effect.flip(api.newSession));
        yield* TestClock.adjust("5 seconds");
        const error = yield* Fiber.join(fiber);
        expect(error).toMatchObject({
          _tag: "ApiTransportError",
          cause: "The request timed out"
        });
      })
    )
  );

  it.effect("BUG-34 a slow body inside the time limit succeeds", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/sessions/new", {
          status: 200,
          body: { sessionId: "session-slow" },
          holdBody: true
        });
        const fiber = yield* Effect.forkChild(api.newSession);
        yield* TestClock.adjust("4 seconds");
        sfu.releaseBody();
        const created = yield* Fiber.join(fiber);
        expect(created.sessionId).toBe("session-slow");
      })
    )
  );

  it.effect(
    "BUG-58 a pull request waits 15 s, longer than the SFU waits for media",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/tracks/new", "hang");
          const fiber = yield* Effect.forkChild(
            Effect.flip(api.pullTracks(session, []))
          );
          yield* TestClock.adjust("14 seconds");
          expect(fiber.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust("1 second");
          const error = yield* Fiber.join(fiber);
          expect(error).toMatchObject({
            _tag: "ApiTransportError",
            cause: "The request timed out"
          });
        })
      )
  );

  it.effect("BUG-58 pullTimeout sets the time limit of a pull request", () =>
    withApi(
      (api, sfu) =>
        Effect.gen(function* () {
          sfu.respondOnce("/tracks/new", "hang");
          const fiber = yield* Effect.forkChild(
            Effect.flip(api.pullTracks(session, []))
          );
          yield* TestClock.adjust("2 seconds");
          const error = yield* Fiber.join(fiber);
          expect(error._tag).toBe("ApiTransportError");
        }),
      { pullTimeout: "2 seconds" }
    )
  );

  it.effect("BUG-58 a push request keeps the time limit of 5 s", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.respondOnce("/tracks/new", "hang");
        const fiber = yield* Effect.forkChild(
          Effect.flip(api.pushTracks(session, "{}", []))
        );
        yield* TestClock.adjust("5 seconds");
        const error = yield* Fiber.join(fiber);
        expect(error._tag).toBe("ApiTransportError");
      })
    )
  );

  it.effect("Q-16a the session token is sent in a header", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        sfu.sessionToken = "jwt";
        const created = yield* api.newSession;
        expect(created.token).toBe("jwt");
        yield* api.renegotiate(created, "{}");
        expect(sfu.requests.map((r) => r.headers[sessionTokenHeader])).toEqual([
          undefined,
          "jwt"
        ]);
      })
    )
  );

  it.effect(
    "PULL-08 the preferred rid is in the pull request when it is not empty",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          const created = yield* api.newSession;
          yield* api.pullTracks(created, [
            { sessionId: "s", trackName: "a", preferredRid: "h" },
            { sessionId: "s", trackName: "b", preferredRid: "" },
            { sessionId: "s", trackName: "c", preferredRid: undefined }
          ]);
          expect(sfu.requestsTo("/tracks/new")[0]?.body).toEqual({
            tracks: [
              {
                location: "remote",
                sessionId: "s",
                trackName: "a",
                simulcast: { preferredRid: "h" }
              },
              { location: "remote", sessionId: "s", trackName: "b" },
              { location: "remote", sessionId: "s", trackName: "c" }
            ]
          });
        })
      )
  );

  it.effect(
    "CLOSE-04 the close request has the offer, the mids, and force false",
    () =>
      withApi((api, sfu) =>
        Effect.gen(function* () {
          const created = yield* api.newSession;
          yield* api.closeTracks(created, "sdp", ["1", "2"]);
          expect(sfu.requestsTo("/tracks/close")[0]?.body).toEqual({
            sessionDescription: { type: "offer", sdp: "sdp" },
            tracks: [{ mid: "1" }, { mid: "2" }],
            force: false
          });
        })
      )
  );

  it("API-04 the browser layer does not follow a redirect", () => {
    expect(browserRequestInit()).toEqual({
      redirect: "manual",
      credentials: "same-origin"
    });
  });

  it("BUG-05 the browser layer can send credentials to a different origin", () => {
    expect(browserRequestInit("include").credentials).toBe("include");
  });

  it.effect("Q-25 the trace headers are sent by default", () =>
    withApi((api, sfu) =>
      Effect.gen(function* () {
        yield* api.newSession;
        expect(sfu.requests[0]?.headers["traceparent"]).toBeDefined();
      })
    )
  );

  it.effect("Q-25 tracePropagation false removes the trace headers", () =>
    withApi(
      (api, sfu) =>
        Effect.gen(function* () {
          yield* api.newSession;
          expect(sfu.requests[0]?.headers["traceparent"]).toBeUndefined();
          expect(sfu.requests[0]?.headers["b3"]).toBeUndefined();
        }),
      { tracePropagation: false }
    )
  );
});
