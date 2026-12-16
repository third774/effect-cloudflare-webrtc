// A fake of the server route (`routeRealtimeRequest`) and the Realtime SFU
// API behind it. It is an `HttpClient` layer. It records each request,
// answers as the SFU does for the normal cases, and lets a test replace an
// answer.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/** The `prefix` that tests give to the configuration. */
export const fakePrefix = "https://app.test/realtime";

export interface RecordedRequest {
  readonly method: string;
  /** The path after the prefix, for example `/sessions/new`. */
  readonly path: string;
  readonly search: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export type FakeResponse =
  | { readonly status: number; readonly body: unknown }
  /** A body that is not JSON. */
  | { readonly status: number; readonly text: string }
  /** The request fails with no response. */
  | "network-error"
  /** The request never completes. */
  | "hang"
  /** The headers arrive, and then the body never ends. */
  | "hang-body"
  /** The headers arrive, and the body waits until `releaseBody` is called. */
  | {
      readonly status: number;
      readonly body: unknown;
      readonly holdBody: true;
    }
  /** A redirect, as `fetch` reports it with `redirect: "manual"`. */
  | "redirect";

type Matcher = string | ((request: RecordedRequest) => boolean);

interface Override {
  readonly matches: (request: RecordedRequest) => boolean;
  readonly response: FakeResponse;
  readonly once: boolean;
}

interface FakeSession {
  nextMid: number;
  readonly pushed: Map<string, string>;
  readonly pulled: Map<string, { sessionId: string; trackName: string }>;
  readonly preferredRids: Map<string, string>;
  readonly closed: string[];
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;

const stringField = (value: unknown, key: string): string | undefined => {
  const result = field(value, key);
  return typeof result === "string" ? result : undefined;
};

const arrayField = (value: unknown, key: string): ReadonlyArray<unknown> => {
  const result = field(value, key);
  return Array.isArray(result) ? result : [];
};

const answer = { type: "answer", sdp: "{}" };

/** A JSON body that waits until its latch opens. */
const heldJsonBody = (
  body: unknown,
  latch: Latch.Latch
): ReadableStream<Uint8Array> => {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  return Stream.toReadableStreamWith(
    Stream.fromEffect(latch.await.pipe(Effect.as(bytes))),
    Context.empty()
  );
};

export class FakeSfu {
  // A dispatched request can outlive its caller. Return network-error before apply() to
  // lose the request, or afterwards to lose only the acknowledgement.
  transport?: (
    request: RecordedRequest,
    apply: () => FakeResponse
  ) => Promise<FakeResponse>;

  openTracks(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Unknown session " + sessionId);
    const open = (mid: string) => !session.closed.includes(mid);
    return {
      pulls: [...session.pulled].filter(([mid]) => open(mid)),
      pushes: [...session.pushed].filter(([mid]) => open(mid))
    };
  }

  beforeResponse: (request: RecordedRequest) => Effect.Effect<void> = () =>
    Effect.void;
  readonly requests: RecordedRequest[] = [];
  readonly sessions = new Map<string, FakeSession>();
  /** When set, `sessions/new` returns it as `sessionToken`. */
  sessionToken: string | undefined = undefined;
  /** Tracks that the SFU refuses, by track name. */
  readonly trackErrors = new Map<
    string,
    { errorCode: string; errorDescription?: string }
  >();
  /** The kind of a pulled track, by track name. The default is video. */
  readonly trackKinds = new Map<string, "audio" | "video">();
  private overrides: Override[] = [];
  private nextSession = 0;
  private bodyLatch = Latch.makeUnsafe(false);

  /** Lets a held response body arrive. */
  releaseBody(): void {
    this.bodyLatch.openUnsafe();
    this.bodyLatch = Latch.makeUnsafe(false);
  }

  private matcher(match: Matcher): (request: RecordedRequest) => boolean {
    return typeof match === "string"
      ? (request) => request.path.endsWith(match)
      : match;
  }

  /** Replaces the answer of the next request that matches. */
  respondOnce(match: Matcher, response: FakeResponse): void {
    this.overrides.push({ matches: this.matcher(match), response, once: true });
  }

  /** Replaces the answer of each request that matches, until `reset`. */
  respondAlways(match: Matcher, response: FakeResponse): void {
    this.overrides.push({
      matches: this.matcher(match),
      response,
      once: false
    });
  }

  /** Removes all replaced answers. */
  reset(): void {
    this.overrides = [];
  }

  /** The requests whose path ends with the suffix. */
  requestsTo(suffix: string): RecordedRequest[] {
    return this.requests.filter((request) => request.path.endsWith(suffix));
  }

  private session(path: string): FakeSession | undefined {
    const [, , sessionId] = path.split("/");
    return sessionId === undefined ? undefined : this.sessions.get(sessionId);
  }

  private respond(request: RecordedRequest): FakeResponse {
    const index = this.overrides.findIndex((o) => o.matches(request));
    const override = this.overrides[index];
    if (override !== undefined) {
      if (override.once) this.overrides.splice(index, 1);
      return override.response;
    }

    if (request.path === "/sessions/new") {
      const sessionId = `session-${this.nextSession++}`;
      this.sessions.set(sessionId, {
        nextMid: 0,
        pushed: new Map(),
        pulled: new Map(),
        preferredRids: new Map(),
        closed: []
      });
      return {
        status: 200,
        body:
          this.sessionToken === undefined
            ? { sessionId }
            : { sessionId, sessionToken: this.sessionToken }
      };
    }
    if (request.path === "/generate-ice-servers") {
      return {
        status: 200,
        body: { iceServers: [{ urls: ["stun:stun.fake:3478"] }] }
      };
    }

    const session = this.session(request.path);
    if (session === undefined) {
      return {
        status: 410,
        body: { errorCode: "session_error", errorDescription: "No session" }
      };
    }
    if (request.path.endsWith("/datachannels/establish")) {
      return {
        status: 200,
        body: {
          sessionDescription: { type: "offer", sdp: "{}" },
          dataChannel: { dataChannelName: "server-events", id: 0 }
        }
      };
    }
    const tracks = arrayField(request.body, "tracks");

    if (request.path.endsWith("/tracks/new")) {
      const isPush = field(request.body, "sessionDescription") !== undefined;
      if (isPush) {
        return {
          status: 200,
          body: {
            requiresImmediateRenegotiation: false,
            sessionDescription: answer,
            tracks: tracks.map((track) => {
              const trackName = stringField(track, "trackName") ?? "";
              const mid = stringField(track, "mid") ?? "";
              const error = this.trackErrors.get(trackName);
              if (error !== undefined) return { trackName, mid, ...error };
              session.pushed.set(mid, trackName);
              session.nextMid = Math.max(session.nextMid, Number(mid) + 1);
              return { trackName, mid };
            })
          }
        };
      }
      const receive: Array<{ mid: string; kind: "audio" | "video" }> = [];
      const results = tracks.map((track) => {
        const trackName = stringField(track, "trackName") ?? "";
        const sessionId = stringField(track, "sessionId") ?? "";
        const error = this.trackErrors.get(trackName);
        if (error !== undefined) return { trackName, sessionId, ...error };
        const mid = String(session.nextMid++);
        session.pulled.set(mid, { sessionId, trackName });
        const rid = stringField(field(track, "simulcast"), "preferredRid");
        // New pulls omit simulcast when there is no preference. Updates clear it with "".
        session.preferredRids.set(mid, rid ?? "");
        receive.push({ mid, kind: this.trackKinds.get(trackName) ?? "video" });
        return { trackName, sessionId, mid };
      });
      return {
        status: 200,
        body:
          receive.length === 0
            ? { requiresImmediateRenegotiation: false, tracks: results }
            : {
                requiresImmediateRenegotiation: true,
                sessionDescription: {
                  type: "offer",
                  sdp: JSON.stringify({ receive })
                },
                tracks: results
              }
      };
    }
    if (request.path.endsWith("/renegotiate")) {
      return { status: 200, body: {} };
    }
    if (request.path.endsWith("/tracks/update")) {
      for (const track of tracks) {
        const mid = stringField(track, "mid");
        const rid = stringField(field(track, "simulcast"), "preferredRid");
        if (
          mid !== undefined &&
          rid !== undefined &&
          session.pulled.has(mid) &&
          !session.closed.includes(mid)
        )
          session.preferredRids.set(mid, rid);
      }
      return {
        status: 200,
        body: {
          requiresImmediateRenegotiation: false,
          tracks: tracks.map((track) => ({ mid: stringField(track, "mid") }))
        }
      };
    }
    if (request.path.endsWith("/tracks/close")) {
      const mids = tracks.flatMap((track) => stringField(track, "mid") ?? []);
      session.closed.push(...mids);
      for (const mid of mids) session.preferredRids.delete(mid);
      // A close with `force` has no offer, and thus no answer.
      const forced = field(request.body, "force") === true;
      return {
        status: 200,
        body: forced
          ? {
              requiresImmediateRenegotiation: false,
              tracks: mids.map((mid) => ({ mid }))
            }
          : {
              requiresImmediateRenegotiation: false,
              sessionDescription: answer,
              tracks: mids.map((mid) => ({ mid }))
            }
      };
    }
    return { status: 404, body: {} };
  }

  /** The `HttpClient` that the code under test uses. */
  readonly layer: Layer.Layer<HttpClient.HttpClient> = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((httpRequest, url) => {
      const { body } = httpRequest;
      const request: RecordedRequest = {
        method: httpRequest.method,
        path: url.pathname.replace(new URL(fakePrefix).pathname, ""),
        search: url.search,
        headers: { ...httpRequest.headers },
        body:
          body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(body.body))
            : undefined
      };
      this.requests.push(request);
      const transport = this.transport;
      const apply = () => this.respond(request);
      const dispatch = transport
        ? Effect.promise(() => transport(request, apply))
        : Effect.sync(apply);
      return Effect.flatMap(dispatch, (response) => {
        if (response === "hang") return Effect.never;
        if (response === "hang-body") {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              httpRequest,
              new Response(
                new ReadableStream({
                  start() {
                    // The body never sends a chunk and never closes.
                  }
                }),
                {
                  status: 200,
                  headers: { "content-type": "application/json" }
                }
              )
            )
          );
        }
        if (response === "network-error") {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request: httpRequest,
                description: "FakeSfu: network error"
              })
            })
          );
        }
        if (response === "redirect") {
          // `Response.error()` is the only way to make a status of 0.
          return Effect.succeed(
            HttpClientResponse.fromWeb(httpRequest, Response.error())
          );
        }
        if ("holdBody" in response) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              httpRequest,
              new Response(heldJsonBody(response.body, this.bodyLatch), {
                status: response.status,
                headers: { "content-type": "application/json" }
              })
            )
          );
        }
        return Effect.as(
          this.beforeResponse(request),
          HttpClientResponse.fromWeb(
            httpRequest,
            "text" in response
              ? new Response(response.text, { status: response.status })
              : new Response(JSON.stringify(response.body), {
                  status: response.status,
                  headers: { "content-type": "application/json" }
                })
          )
        );
      });
    })
  );
}
