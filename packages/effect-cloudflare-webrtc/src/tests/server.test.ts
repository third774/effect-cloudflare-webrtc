import * as Context from "effect/Context";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import { Realtime } from "../effect/server/index";
import { describe, expect, it } from "vitest";

import { sessionTokenHeader as clientSessionTokenHeader } from "../effect/client/RealtimeApi";
import {
  routeRealtimeRequest,
  sessionTokenHeader,
  sessionTokenInvalidCode
} from "../server/index";
import {
  invalidPathCode,
  pathEscapesSession
} from "../server/routeRealtimeRequest";

import type { RouteRealtimeRequestOptions } from "../server/index";

interface Upstream {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** A Realtime API that records each request. */
function makeUpstream(
  respond: (request: Upstream) => Response = () =>
    Response.json({ sessionId: "abc" }, { status: 201 })
) {
  const requests: Upstream[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const recorded = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text()
    };
    requests.push(recorded);
    return respond(recorded);
  };
  return { requests, fetch };
}

const route = (
  upstream: ReturnType<typeof makeUpstream>,
  request: Request,
  options: Partial<RouteRealtimeRequestOptions> = {}
) =>
  routeRealtimeRequest({
    appId: "app",
    token: "app-token",
    request,
    fetch: upstream.fetch,
    ...options
  });

const post = (path: string, body?: unknown, headers: HeadersInit = {}) =>
  new Request(`https://example.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

const http = (method: string, path: string, headers: HeadersInit = {}) =>
  new Request(`https://example.com${path}`, { method, headers });

async function newSession(
  upstream: ReturnType<typeof makeUpstream>,
  options: Partial<RouteRealtimeRequestOptions> = {}
): Promise<string> {
  const response = await route(
    upstream,
    post("/realtime/sessions/new"),
    options
  );
  const body: unknown = await response.json();
  if (
    typeof body === "object" &&
    body !== null &&
    "sessionToken" in body &&
    typeof body.sessionToken === "string"
  ) {
    return body.sessionToken;
  }
  throw new Error("The response has no sessionToken");
}

describe("routeRealtimeRequest", () => {
  it("SRV-01 a request under the prefix goes to the app of the Realtime API, with the app token and the query string", async () => {
    const upstream = makeUpstream(() => Response.json({ ok: true }));
    const response = await route(
      upstream,
      post("/api/tracks/sessions/s1/tracks/new?userId=7", { tracks: [] }),
      { prefix: "/api/tracks", lockSessionToInitiator: false }
    );
    expect(await response.json()).toEqual({ ok: true });
    expect(upstream.requests).toEqual([
      {
        url: "https://rtc.live.cloudflare.com/v1/apps/app/sessions/s1/tracks/new?userId=7",
        method: "POST",
        headers: {
          authorization: "Bearer app-token",
          "content-type": "application/json"
        },
        body: '{"tracks":[]}'
      }
    ]);
  });

  it("SRV-02 a path that is not under the prefix gives 404", async () => {
    const upstream = makeUpstream();
    for (const path of ["/other/sessions/new", "/realtimefoo/sessions/new"]) {
      const response = await route(upstream, post(path));
      expect(response.status).toBe(404);
    }
    expect(upstream.requests).toEqual([]);
  });

  it("SRV-03 with no TURN credentials, the STUN servers of Cloudflare are given", async () => {
    const upstream = makeUpstream();
    const response = await route(
      upstream,
      post("/realtime/generate-ice-servers")
    );
    expect(await response.json()).toEqual({
      iceServers: [
        {
          urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"]
        }
      ]
    });
    expect(upstream.requests).toEqual([]);
  });

  it("SRV-03 with TURN credentials, the ICE servers come from the TURN API", async () => {
    const upstream = makeUpstream(() =>
      Response.json({ iceServers: [{ urls: ["turn:turn.example"] }] })
    );
    const response = await route(
      upstream,
      post("/realtime/generate-ice-servers"),
      { turnServerAppId: "turn-app", turnServerAppToken: "turn-token" }
    );
    expect(await response.json()).toEqual({
      iceServers: [{ urls: ["turn:turn.example"] }]
    });
    expect(upstream.requests[0]).toMatchObject({
      url: "https://rtc.live.cloudflare.com/v1/turn/keys/turn-app/credentials/generate-ice-servers",
      headers: { authorization: "Bearer turn-token" },
      body: '{"ttl":86400}'
    });
  });

  it("BUG-31 only the permitted headers go to the Realtime API", async () => {
    const upstream = makeUpstream();
    await route(
      upstream,
      post("/realtime/sessions/new", undefined, {
        Cookie: "login=secret",
        Authorization: "Bearer of-the-application",
        [sessionTokenHeader]: "token",
        traceparent: "00-abc-def-01",
        "X-Custom": "1"
      }),
      { forwardHeaders: ["traceparent"] }
    );
    expect(upstream.requests[0]?.headers).toEqual({
      authorization: "Bearer app-token",
      "content-type": "application/json",
      traceparent: "00-abc-def-01"
    });
  });

  it("BUG-31 a body with no Content-Length is sent", async () => {
    const upstream = makeUpstream(() => Response.json({}));
    const stream = new Blob(['{"tracks":[1]}']).stream();
    const withDuplex: RequestInit & { duplex: "half" } = {
      method: "PUT",
      body: stream,
      duplex: "half"
    };
    const request = new Request(
      "https://example.com/realtime/sessions/s1/renegotiate",
      withDuplex
    );
    expect(request.headers.has("content-length")).toBe(false);
    await route(upstream, request, { lockSessionToInitiator: false });
    expect(upstream.requests[0]?.body).toBe('{"tracks":[1]}');
  });

  it("SRV-04 Q-16a the response of sessions/new has a session token in the body, and no cookie", async () => {
    const upstream = makeUpstream();
    const response = await route(upstream, post("/realtime/sessions/new"));
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    const body: unknown = await response.json();
    expect(body).toMatchObject({ sessionId: "abc" });
    expect(body).toHaveProperty("sessionToken");
  });

  it("SRV-04 Q-16a a session request needs the token of that session", async () => {
    const upstream = makeUpstream();
    const token = await newSession(upstream);
    const path = "/realtime/sessions/abc/tracks/new";

    const withToken = await route(
      upstream,
      post(path, {}, { [sessionTokenHeader]: token })
    );
    expect(withToken.status).toBe(201);

    const refused = [
      await route(upstream, post(path, {})),
      await route(upstream, post(path, {}, { [sessionTokenHeader]: "x.y.z" })),
      await route(
        upstream,
        post(
          "/realtime/sessions/other/tracks/new",
          {},
          { [sessionTokenHeader]: token }
        )
      ),
      await route(
        upstream,
        post(path, {}, { [sessionTokenHeader]: `${token.slice(0, -2)}AA` })
      )
    ];
    for (const response of refused) {
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        errorCode: sessionTokenInvalidCode
      });
    }
    // Only the new session and the request with the token went upstream.
    expect(upstream.requests).toHaveLength(2);
  });

  it("the client and the server use the same header", () => {
    expect(clientSessionTokenHeader).toBe(sessionTokenHeader);
  });

  it("SRV-05 Q-16c BUG-33 the session lock is on by default, and a path that is not of a session is refused", async () => {
    const upstream = makeUpstream();
    const response = await route(
      upstream,
      post("/realtime/adapters/websocket/new", {})
    );
    expect(response.status).toBe(403);
    expect(upstream.requests).toEqual([]);
  });

  it("SRV-05 with the lock off, the response is not changed and no token is necessary", async () => {
    const upstream = makeUpstream();
    const created = await route(upstream, post("/realtime/sessions/new"), {
      lockSessionToInitiator: false
    });
    expect(await created.json()).toEqual({ sessionId: "abc" });
    const next = await route(
      upstream,
      post("/realtime/sessions/abc/tracks/new", {}),
      { lockSessionToInitiator: false }
    );
    expect(next.status).toBe(201);
  });

  it("BUG-32 Q-16b the token is signed with the sessionTokenSecret", async () => {
    const upstream = makeUpstream();
    const token = await newSession(upstream, { sessionTokenSecret: "secret" });
    const request = () =>
      post(
        "/realtime/sessions/abc/tracks/new",
        {},
        { [sessionTokenHeader]: token }
      );
    const withSecret = await route(upstream, request(), {
      sessionTokenSecret: "secret"
    });
    expect(withSecret.status).toBe(201);
    // A token of a different secret, here the app token, is refused.
    const withAppToken = await route(upstream, request());
    expect(withAppToken.status).toBe(401);
  });

  it("BUG-32 a session token expires", async () => {
    const upstream = makeUpstream();
    const token = await newSession(upstream, { sessionTokenTTL: -1 });
    const response = await route(
      upstream,
      post(
        "/realtime/sessions/abc/tracks/new",
        {},
        { [sessionTokenHeader]: token }
      )
    );
    expect(response.status).toBe(401);
  });

  it("BUG-32 an error response of sessions/new keeps its status and gets no token", async () => {
    const upstream = makeUpstream(() =>
      Response.json({ errorCode: "unauthorized" }, { status: 401 })
    );
    const response = await route(upstream, post("/realtime/sessions/new"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ errorCode: "unauthorized" });
  });

  it("BUG-32 a sessions/new response with no session ID gets no token", async () => {
    const upstream = makeUpstream(() => new Response("not json"));
    const response = await route(upstream, post("/realtime/sessions/new"));
    expect(await response.text()).toBe("not json");
  });

  it("BUG-54 a path with an encoded slash is refused", async () => {
    const upstream = makeUpstream(() =>
      Response.json({ sessionId: "A" }, { status: 201 })
    );
    const token = await newSession(upstream);
    const response = await route(
      upstream,
      post(
        "/realtime/sessions/A/x%2f..%2f..%2fB/tracks/close",
        {},
        { [sessionTokenHeader]: token }
      )
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      errorCode: invalidPathCode,
      errorDescription: expect.any(String)
    });
    // The check runs with the lock off too.
    const unlocked = await route(
      upstream,
      post(
        "/realtime/sessions/A/x%2f..%2f..%2fB/tracks/close",
        {},
        { [sessionTokenHeader]: token }
      ),
      { lockSessionToInitiator: false }
    );
    expect(unlocked.status).toBe(400);
    // Only the new session went upstream.
    expect(upstream.requests).toHaveLength(1);
  });

  it("BUG-54 a path with a dot segment is refused", () => {
    // `new URL` and `new Request` resolve a dot segment before the route
    // sees it, so this check is tested directly as a defense.
    for (const path of [
      "/sessions/../B/tracks/close",
      "/sessions/./A/tracks/close",
      "/sessions/%2e%2e/B/tracks/close",
      "/sessions/%2E%2E/B/tracks/close",
      "/sessions/.%2e/B/tracks/close",
      "/sessions/%2e./B/tracks/close",
      "/sessions/%2e/B/tracks/close",
      "/sessions/%2E/A/tracks/close"
    ]) {
      expect(pathEscapesSession(path)).toBe(true);
    }
    for (const path of [
      "/sessions/abc/tracks/close",
      "/sessions/abc",
      "/sessions/new",
      "/generate-ice-servers"
    ]) {
      expect(pathEscapesSession(path)).toBe(false);
    }
  });

  it("BUG-54 a path with an encoded backslash is refused", async () => {
    const upstream = makeUpstream(() =>
      Response.json({ sessionId: "A" }, { status: 201 })
    );
    const token = await newSession(upstream);
    for (const segment of ["x%5c..%5cB", "x%5C..%5CB", "x%2F..%2FB"]) {
      const response = await route(
        upstream,
        post(
          `/realtime/sessions/A/${segment}/tracks/close`,
          {},
          { [sessionTokenHeader]: token }
        )
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        errorCode: invalidPathCode
      });
    }
    // Only the new session went upstream.
    expect(upstream.requests).toHaveLength(1);
    // A literal backslash cannot stay in `url.pathname`, so it is checked
    // directly.
    expect(pathEscapesSession("/sessions/A/x\\..\\B/tracks/close")).toBe(true);
  });

  it("BUG-54 the paths of the client pass", async () => {
    const upstream = makeUpstream(() =>
      Response.json({ sessionId: "abc" }, { status: 201 })
    );
    const token = await newSession(upstream);
    const auth = { [sessionTokenHeader]: token };
    const requests = [
      http("GET", "/realtime/generate-ice-servers"),
      post("/realtime/sessions/new"),
      http("GET", "/realtime/sessions/abc", auth),
      post("/realtime/sessions/abc/tracks/new", {}, auth),
      http("PUT", "/realtime/sessions/abc/renegotiate", auth),
      http("PUT", "/realtime/sessions/abc/tracks/update", auth),
      http("PUT", "/realtime/sessions/abc/tracks/close", auth)
    ];
    const before = upstream.requests.length;
    for (const request of requests) {
      const response = await route(upstream, request, {
        turnServerAppId: "turn-app",
        turnServerAppToken: "turn-token"
      });
      expect(response.status).toBe(201);
    }
    expect(upstream.requests).toHaveLength(before + requests.length);
  });
});

it("mounts the Effect proxy at a custom prefix and preserves upstream HTTP errors", async () => {
  const upstream = makeUpstream(
    () =>
      new Response("busy", {
        status: 429,
        headers: { "retry-after": "5" }
      })
  );
  const app = Realtime.layer({
    appId: "app",
    token: "token",
    prefix: "/api/media"
  }).pipe(HttpRouter.provideRequest(FetchHttpClient.layer));
  const { handler, dispose } = HttpRouter.toWebHandler(app);
  try {
    const result = await handler(
      post("/api/media/sessions/new"),
      Context.make(FetchHttpClient.Fetch, upstream.fetch)
    );
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBe("5");
    expect(await result.text()).toBe("busy");
    expect(upstream.requests[0]?.method).toBe("POST");
  } finally {
    await dispose();
  }
});
