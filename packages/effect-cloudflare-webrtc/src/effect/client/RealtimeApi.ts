import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { resolveConfig } from "./Config";
import {
  ApiAuthRedirect,
  ApiInvalidResponse,
  ApiResponseError,
  ApiTransportError
} from "./Errors";
import {
  EmptyResponse,
  ErrorBody,
  IceServersResponse,
  NewSessionResponse,
  ServerEventsOffer,
  TracksResponse
} from "./internal/schemas";

import type * as Duration from "effect/Duration";

import type { RealtimeConfig } from "./Config";
import type { ApiError } from "./Errors";

/** One entry of the API history. Useful for logs and for debugging. */
export type ApiHistoryEntry =
  | {
      readonly type: "request";
      readonly method: string;
      readonly endpoint: string;
      readonly body: unknown;
    }
  | {
      readonly type: "response";
      readonly endpoint: string;
      readonly status: number;
      readonly body: unknown;
    };

/** The header that carries the session token to `routeRealtimeRequest`. */
export const sessionTokenHeader = "x-realtime-session-token";

/** Identifies a session in a request. */
export interface SessionAuth {
  readonly sessionId: string;
  /** From `sessions/new`, when the server route locks the session. */
  readonly token: string | undefined;
}

export interface PullTrackRequest {
  readonly sessionId: string;
  readonly trackName: string;
  /** The simulcast layer. The empty string means no preference. */
  readonly preferredRid: string | undefined;
}

export interface UpdateTrackRequest extends PullTrackRequest {
  readonly mid: string;
}

/**
 * Typed requests to the server route (`routeRealtimeRequest`), which
 * forwards them to the Realtime SFU API.
 */
export class RealtimeApi extends Context.Service<
  RealtimeApi,
  {
    readonly newSession: Effect.Effect<SessionAuth, ApiError>;
    readonly establishServerEvents: (
      session: SessionAuth
    ) => Effect.Effect<typeof ServerEventsOffer.Type, ApiError>;
    readonly iceServers: Effect.Effect<ReadonlyArray<RTCIceServer>, ApiError>;
    /** Publishes local tracks. `offer` is the SDP of the local offer. */
    readonly pushTracks: (
      session: SessionAuth,
      offer: string,
      tracks: ReadonlyArray<{
        readonly trackName: string;
        readonly mid: string;
      }>
    ) => Effect.Effect<TracksResponse, ApiError>;
    /** Subscribes to remote tracks. The response can contain an offer. */
    readonly pullTracks: (
      session: SessionAuth,
      tracks: ReadonlyArray<PullTrackRequest>
    ) => Effect.Effect<TracksResponse, ApiError>;
    /** Sends the answer to an offer of the SFU. */
    readonly renegotiate: (
      session: SessionAuth,
      answer: string
    ) => Effect.Effect<void, ApiError>;
    /** Changes the simulcast layer of pulled tracks. */
    readonly updateTracks: (
      session: SessionAuth,
      tracks: ReadonlyArray<UpdateTrackRequest>
    ) => Effect.Effect<TracksResponse, ApiError>;
    /** Closes tracks. `offer` is the SDP of the local offer. */
    /**
     * With no offer, the tracks are closed with `force` and with no
     * negotiation.
     */
    readonly closeTracks: (
      session: SessionAuth,
      offer: string | undefined,
      mids: ReadonlyArray<string>
    ) => Effect.Effect<TracksResponse, ApiError>;
    /** The last requests and responses. */
    readonly history: Effect.Effect<ReadonlyArray<ApiHistoryEntry>>;
    /** Each request and response when it occurs. */
    readonly events: Stream.Stream<ApiHistoryEntry>;
  }
>()("effect-cloudflare-webrtc/RealtimeApi") {
  /** Needs an `HttpClient`. Use `redirect: "manual"` in a browser. */
  static layer = (
    config?: RealtimeConfig
  ): Layer.Layer<RealtimeApi, never, HttpClient.HttpClient> =>
    Layer.effect(RealtimeApi, make(config));
}

const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

const pullTrackBody = (track: PullTrackRequest) => ({
  location: "remote",
  sessionId: track.sessionId,
  trackName: track.trackName,
  ...(track.preferredRid === undefined || track.preferredRid === ""
    ? {}
    : { simulcast: { preferredRid: track.preferredRid } })
});

const make = (config?: RealtimeConfig) =>
  Effect.gen(function* () {
    const resolved = resolveConfig(config);
    const client = yield* HttpClient.HttpClient;
    const history = yield* Ref.make<ReadonlyArray<ApiHistoryEntry>>([]);
    const events = yield* PubSub.unbounded<ApiHistoryEntry>();

    const record = (entry: ApiHistoryEntry) =>
      Ref.update(history, (entries) =>
        [...entries, entry].slice(-resolved.maxApiHistory)
      ).pipe(Effect.andThen(PubSub.publish(events, entry)));

    const url = (path: string) => {
      const query = resolved.apiExtraParams.toString();
      return `${resolved.prefix}${path}${query === "" ? "" : `?${query}`}`;
    };

    const request = <
      S extends Schema.Top & { readonly DecodingServices: never }
    >(
      method: "GET" | "POST" | "PUT",
      path: string,
      schema: S,
      options: {
        readonly body?: unknown;
        readonly session?: SessionAuth;
        /** Default: `negotiationTimeout`. */
        readonly timeout?: Duration.Duration;
      } = {}
    ): Effect.Effect<S["Type"], ApiError> =>
      Effect.gen(function* () {
        const endpoint = url(path);
        yield* record({
          type: "request",
          method,
          endpoint,
          body: options.body
        });

        const headers = new Headers(resolved.headers());
        if (options.session?.token !== undefined) {
          headers.set(sessionTokenHeader, options.session.token);
        }
        const base = HttpClientRequest.make(method)(endpoint).pipe(
          HttpClientRequest.setHeaders(Object.fromEntries(headers.entries()))
        );
        const httpRequest =
          options.body === undefined
            ? base
            : HttpClientRequest.bodyJsonUnsafe(base, options.body);

        const { status, body } = yield* Effect.gen(function* () {
          const response = yield* client
            .execute(httpRequest)
            .pipe(
              Effect.provideService(
                HttpClient.TracerPropagationEnabled,
                resolved.tracePropagation
              )
            );
          const body = yield* response.json.pipe(Effect.option);
          return { status: response.status, body };
        }).pipe(
          Effect.timeoutOrElse({
            duration: options.timeout ?? resolved.negotiationTimeout,
            orElse: () =>
              Effect.fail(
                new ApiTransportError({
                  endpoint,
                  cause: "The request timed out"
                })
              )
          }),
          Effect.mapError((error) =>
            error._tag === "ApiTransportError"
              ? error
              : new ApiTransportError({ endpoint, cause: error })
          )
        );

        yield* record({
          type: "response",
          endpoint,
          status,
          body: Option.getOrUndefined(body)
        });

        // With `redirect: "manual"`, a redirect has status 0.
        if (status === 0) {
          return yield* new ApiAuthRedirect({ endpoint });
        }

        const errorBody = Option.flatMap(body, decodeErrorBody);
        const errorCode = Option.getOrUndefined(
          Option.flatMapNullishOr(errorBody, (b) => b.errorCode)
        );
        if (status < 200 || status >= 300 || errorCode !== undefined) {
          return yield* new ApiResponseError({
            endpoint,
            status,
            errorCode,
            errorDescription: Option.getOrUndefined(
              Option.flatMapNullishOr(errorBody, (b) => b.errorDescription)
            )
          });
        }

        if (Option.isNone(body)) {
          return yield* new ApiInvalidResponse({
            endpoint,
            status,
            message: "The response body is not JSON"
          });
        }
        return yield* Schema.decodeUnknownEffect(schema)(body.value).pipe(
          Effect.mapError(
            (error) =>
              new ApiInvalidResponse({
                endpoint,
                status,
                message: error.message
              })
          )
        );
      });

    const sessionPath = (session: SessionAuth, path: string) =>
      `/sessions/${session.sessionId}${path}`;

    return RealtimeApi.of({
      newSession: request("POST", "/sessions/new", NewSessionResponse).pipe(
        Effect.map(({ sessionId, sessionToken }) => ({
          sessionId,
          token: sessionToken
        }))
      ),
      iceServers: request(
        "GET",
        "/generate-ice-servers",
        IceServersResponse
      ).pipe(
        Effect.map(({ iceServers }) =>
          iceServers.map((server) => ({
            ...server,
            urls:
              typeof server.urls === "string" ? server.urls : [...server.urls]
          }))
        )
      ),
      establishServerEvents: (session) =>
        request(
          "POST",
          sessionPath(session, "/datachannels/establish"),
          ServerEventsOffer,
          {
            session,
            body: {
              dataChannel: {
                location: "remote",
                dataChannelName: "server-events"
              }
            }
          }
        ),
      pushTracks: (session, offer, tracks) =>
        request("POST", sessionPath(session, "/tracks/new"), TracksResponse, {
          session,
          body: {
            sessionDescription: { type: "offer", sdp: offer },
            tracks: tracks.map(({ trackName, mid }) => ({
              location: "local",
              trackName,
              mid
            }))
          }
        }),
      pullTracks: (session, tracks) =>
        request("POST", sessionPath(session, "/tracks/new"), TracksResponse, {
          session,
          body: { tracks: tracks.map(pullTrackBody) },
          timeout: resolved.pullTimeout
        }),
      renegotiate: (session, answer) =>
        request("PUT", sessionPath(session, "/renegotiate"), EmptyResponse, {
          session,
          body: { sessionDescription: { type: "answer", sdp: answer } }
        }).pipe(Effect.asVoid),
      updateTracks: (session, tracks) =>
        request("PUT", sessionPath(session, "/tracks/update"), TracksResponse, {
          session,
          body: {
            tracks: tracks.map((track) => ({
              ...pullTrackBody(track),
              mid: track.mid,
              simulcast: { preferredRid: track.preferredRid ?? "" }
            }))
          }
        }),
      closeTracks: (session, offer, mids) =>
        request("PUT", sessionPath(session, "/tracks/close"), TracksResponse, {
          session,
          body:
            offer === undefined
              ? { tracks: mids.map((mid) => ({ mid })), force: true }
              : {
                  sessionDescription: { type: "offer", sdp: offer },
                  tracks: mids.map((mid) => ({ mid })),
                  force: false
                }
        }),
      history: Ref.get(history),
      events: Stream.fromPubSub(events)
    });
  });
