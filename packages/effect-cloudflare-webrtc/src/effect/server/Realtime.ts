import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The request header that carries the session token. */
export const sessionTokenHeader = "x-realtime-session-token";

/** The `errorCode` of the response when the session token is not valid. */
export const sessionTokenInvalidCode = "realtime_session_token_invalid";

/** The `errorCode` of the response when the path can escape its session. */
export const invalidPathCode = "realtime_invalid_path";

export interface RouteRealtimeRequestOptions {
  /**
   * Cloudflare Realtime SFU App ID. Get it here:
   * https://dash.cloudflare.com/?to=/:account/realtime/sfu/create
   */
  appId: string;
  /** Cloudflare Realtime SFU App Token. Keep it on the server. */
  token: string;
  /** The request of the browser. */
  request: Request;
  /**
   * The part of the path that is replaced. For a proxy route
   * `/api/realtime/*`, the value is "/api/realtime".
   * Default: "/realtime".
   */
  prefix?: string;
  /** Default: "https://rtc.live.cloudflare.com/v1". */
  realtimeApiBaseUrl?: string;
  /**
   * Only the browser that made a session can change it. The response of
   * `sessions/new` has a `sessionToken`, and the client sends it in a
   * request header with each later request of that session. Default: true.
   */
  lockSessionToInitiator?: boolean;
  /** The secret that signs the session token. Default: the SFU app token. */
  sessionTokenSecret?: string;
  /**
   * How long a session token is valid, in seconds. After that, the client
   * makes a new session. Default: 86400 (24 hours).
   */
  sessionTokenTTL?: number;
  /**
   * TURN Server App ID. Get it here:
   * https://dash.cloudflare.com/?to=/:account/realtime/turn/create
   */
  turnServerAppId?: string;
  /** TURN Server App Token. */
  turnServerAppToken?: string;
  /** How long the TURN credentials are valid, in seconds. Default: 86400. */
  turnServerCredentialTTL?: number;
  /**
   * More request headers that are sent to the Realtime API. `Content-Type`
   * and `Accept` are always sent. All other headers of the browser, for
   * example `Cookie`, are not sent.
   */
  forwardHeaders?: ReadonlyArray<string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

const hmacKey = (secret: string) =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );

const jwtHeader = toBase64Url(
  encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" }))
);

/** A JWT (HS256) that names the session. */
async function signSessionToken(
  sessionId: string,
  secret: string,
  ttl: number
): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000);
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({ sessionId, iat: issuedAt, exp: issuedAt + ttl })
    )
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(`${jwtHeader}.${payload}`)
  );
  return `${jwtHeader}.${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

async function sessionTokenIsValid(
  token: string,
  sessionId: string,
  secret: string
): Promise<boolean> {
  const [header, payload, signature, ...rest] = token.split(".");
  if (
    header !== jwtHeader ||
    payload === undefined ||
    signature === undefined ||
    rest.length > 0
  ) {
    return false;
  }
  const signatureBytes = fromBase64Url(signature);
  const payloadBytes = fromBase64Url(payload);
  if (signatureBytes === undefined || payloadBytes === undefined) return false;
  const verified = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    signatureBytes,
    encoder.encode(`${header}.${payload}`)
  );
  if (!verified) return false;
  try {
    const claims: unknown = JSON.parse(decoder.decode(payloadBytes));
    return (
      typeof claims === "object" &&
      claims !== null &&
      "sessionId" in claims &&
      claims.sessionId === sessionId &&
      "exp" in claims &&
      typeof claims.exp === "number" &&
      claims.exp > Date.now() / 1000
    );
  } catch {
    return false;
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const defaultIceServers = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] }
];

const encodedSeparator = /%2f|%5c|%3b/i;
const dotSegment = /^(?:\.|%2e){1,2}$/i;

/**
 * True if the path has an encoded separator, a `;` or a dot segment. A proxy
 * that decodes and resolves such a path can reach another session, or a path
 * outside `/sessions/`. A `;` is refused because a proxy can remove the
 * parameters of a segment: `..;x` becomes `..`.
 */
export function pathEscapesSession(path: string): boolean {
  if (/[\\;]/.test(path) || encodedSeparator.test(path)) return true;
  return path.split("/").some((segment) => dotSegment.test(segment));
}

const send = Effect.fnUntraced(function* (
  url: string,
  init: { method: string; headers: HeadersInit; body?: string | ArrayBuffer }
) {
  const client = yield* HttpClient.HttpClient;
  const base = HttpClientRequest.fromWeb(
    new Request(url, { method: init.method })
  );
  const request =
    init.body === undefined
      ? base
      : HttpClientRequest.setBody(base, HttpBody.raw(init.body));
  // Setting the body can remove Content-Type. Apply the forwarded headers last.
  const response = yield* client.execute(
    HttpClientRequest.setHeaders(
      request,
      Object.fromEntries(new Headers(init.headers))
    )
  );
  const web = HttpClientResponse.toWeb(response);
  if (Option.isSome(web)) return web.value;
  const body =
    init.method === "HEAD" || [204, 205, 304].includes(response.status)
      ? null
      : yield* response.arrayBuffer;
  return new Response(body, {
    status: response.status,
    headers: response.headers
  });
});

export const routeRealtimeRequest = Effect.fn("Realtime.routeRealtimeRequest")(
  function* (options: RouteRealtimeRequestOptions) {
    const {
      appId,
      token,
      request,
      prefix = "/realtime",
      realtimeApiBaseUrl = "https://rtc.live.cloudflare.com/v1",
      lockSessionToInitiator = true,
      sessionTokenSecret = token,
      sessionTokenTTL = 86400,
      turnServerAppId,
      turnServerAppToken,
      turnServerCredentialTTL = 86400,
      forwardHeaders = []
    } = options;
    const url = new URL(request.url);
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
      return new Response(null, { status: 404 });
    }
    const path = url.pathname.slice(prefix.length);
    if (pathEscapesSession(path)) {
      return json(400, {
        errorCode: invalidPathCode,
        errorDescription: "The path of the request is not a plain path."
      });
    }

    if (path === "/generate-ice-servers") {
      if (turnServerAppId === undefined || turnServerAppToken === undefined) {
        return json(200, { iceServers: defaultIceServers });
      }
      return yield* send(
        `${realtimeApiBaseUrl}/turn/keys/${turnServerAppId}/credentials/generate-ice-servers`,
        {
          method: "POST",
          body: JSON.stringify({ ttl: turnServerCredentialTTL }),
          headers: {
            Authorization: `Bearer ${turnServerAppToken}`,
            "Content-Type": "application/json"
          }
        }
      );
    }

    // Only the headers of this list go to the Realtime API. The cookies and
    // the session token of the browser stay here.
    const headers = new Headers();
    for (const name of ["content-type", "accept", ...forwardHeaders]) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    headers.set("Authorization", `Bearer ${token}`);
    // The body is read completely. A stream body is lost when the request has
    // no `Content-Length`, and some runtimes cannot send it.
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : yield* Effect.tryPromise(() => request.arrayBuffer());
    const forward = () =>
      send(`${realtimeApiBaseUrl}/apps/${appId}${path}${url.search}`, {
        method: request.method,
        headers,
        body: body === undefined || body.byteLength === 0 ? undefined : body
      });

    if (!lockSessionToInitiator) return yield* forward();

    if (path === "/sessions/new") {
      const response = yield* forward();
      const text = yield* Effect.tryPromise(() => response.text());
      const passThrough = () =>
        new Response(text, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      if (!response.ok) return passThrough();
      let created: unknown;
      try {
        created = JSON.parse(text);
      } catch {
        return passThrough();
      }
      if (
        typeof created !== "object" ||
        created === null ||
        !("sessionId" in created) ||
        typeof created.sessionId !== "string"
      ) {
        return passThrough();
      }
      const id = created.sessionId;
      return json(response.status, {
        ...created,
        sessionToken: yield* Effect.tryPromise(() =>
          signSessionToken(id, sessionTokenSecret, sessionTokenTTL)
        )
      });
    }

    const [, sessionId] = /^\/sessions\/([^/]+)(?:\/|$)/.exec(path) ?? [];
    if (sessionId === undefined) {
      return json(403, {
        errorCode: "realtime_route_not_permitted",
        errorDescription:
          "With lockSessionToInitiator, only session requests are permitted."
      });
    }
    const sessionToken = request.headers.get(sessionTokenHeader);
    if (
      sessionToken === null ||
      !(yield* Effect.tryPromise(() =>
        sessionTokenIsValid(sessionToken, sessionId, sessionTokenSecret)
      ))
    ) {
      return json(401, {
        errorCode: sessionTokenInvalidCode,
        errorDescription:
          "The session token is absent, expired, or not for this session."
      });
    }
    return yield* forward();
  }
);

export type Options = Omit<RouteRealtimeRequestOptions, "request">;

/** Handle the current router request using the supplied HttpClient. */
export const handler = (options: Options) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.toWeb(
      yield* HttpServerRequest.HttpServerRequest
    );
    return HttpServerResponse.fromWeb(
      yield* routeRealtimeRequest({ ...options, request })
    );
  });

/** Mount every Realtime method under the configured prefix. */
export const layer = (options: Options & { prefix?: `/${string}` }) =>
  HttpRouter.add("*", `${options.prefix ?? "/realtime"}/*`, handler(options));
