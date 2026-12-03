import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { resolveConfig } from "./Config";
import { DevicePreferences } from "./DevicePreferences";
import { SenderError } from "./Errors";
import { MediaDevices } from "./MediaDevices";
import { PeerConnections } from "./PeerConnections";
import { RealtimeApi } from "./RealtimeApi";
import { fromSubscriptionRef, map } from "./Subscribable";
import { trackMetadataEquals } from "./TrackMetadata";
import { errorAction } from "./internal/errorAction";
import { makeSessionManager } from "./internal/Session";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { PartyTracksConfig } from "./Config";
import type {
  ApiError,
  PullError,
  PushError,
  SessionError,
  TrackError
} from "./Errors";
import type { ApiHistoryEntry } from "./RealtimeApi";
import type { Subscribable } from "./Subscribable";
import type { TrackMetadata } from "./TrackMetadata";
import type { TransceiverEvent } from "./internal/Negotiator";
import type { ActiveSession, InternalSessionState } from "./internal/Session";

export type { TransceiverEvent } from "./internal/Negotiator";

export type SessionState =
  /** No push and no pull is active. There is no peer connection. */
  | { readonly _tag: "Idle" }
  /** The session and the ICE servers are requested. */
  | { readonly _tag: "Connecting"; readonly attempt: number }
  /** A peer connection exists. Negotiation is possible. */
  | {
      readonly _tag: "Open";
      readonly sessionId: string;
      readonly peerConnection: RTCPeerConnection;
      readonly connectionState: RTCPeerConnectionState;
    }
  /** The session failed. A new one is made after the retry delay. */
  | {
      readonly _tag: "Reconnecting";
      readonly error: SessionError;
      readonly attempt: number;
    }
  /** The retry policy of the session ended. No new session is made. */
  | { readonly _tag: "Failed"; readonly error: SessionError };

export interface PushOptions {
  /** Used when the transceiver is added. Change it with `setSendEncodings`. */
  readonly sendEncodings?: ReadonlyArray<RTCRtpEncodingParameters>;
  /** Default: a random UUID. */
  readonly trackName?: string;
}

export type PushState<E = never> =
  /** The source has not given a track. */
  | { readonly _tag: "WaitingForTrack" }
  /** The session is not open. */
  | { readonly _tag: "WaitingForSession" }
  /** The offer is in the queue or in progress. */
  | { readonly _tag: "Negotiating" }
  /**
   * The SFU accepted the track, and the track has sent no data yet. Other
   * parties cannot pull it. This state has no time limit: a track of an
   * audio context sends no data before the first user gesture, and a muted
   * source sends no data until it is unmuted.
   */
  | { readonly _tag: "WaitingForData"; readonly transceiver: RTCRtpTransceiver }
  | {
      readonly _tag: "Published";
      readonly metadata: TrackMetadata;
      readonly transceiver: RTCRtpTransceiver;
    }
  /** The last attempt failed. The next attempt comes after the retry delay. */
  | {
      readonly _tag: "Retrying";
      readonly error: PushError;
      readonly attempt: number;
    }
  /** The source failed, or no more attempts are made. The track is closed. */
  | { readonly _tag: "Failed"; readonly error: E | PushError };

export interface PushedTrack<E = never> {
  /** Stable for the life of the handle, also across reconnects. */
  readonly trackName: string;
  readonly state: Subscribable<PushState<E>>;
  /**
   * The metadata each time the track is published: at the start, and after
   * each reconnect. Send it to the parties that pull the track.
   */
  readonly metadata: Stream.Stream<TrackMetadata>;
  /** Applies new encodings to the sender. They are also used after a reconnect. */
  readonly setSendEncodings: (
    encodings: ReadonlyArray<RTCRtpEncodingParameters>
  ) => Effect.Effect<void, SenderError>;
}

export interface PullOptions {
  /** The first simulcast layer. Change it with `setPreferredRid`. */
  readonly preferredRid?: string;
}

export type PullState<E = never> =
  | { readonly _tag: "WaitingForMetadata" }
  | { readonly _tag: "WaitingForSession"; readonly metadata: TrackMetadata }
  | { readonly _tag: "Negotiating"; readonly metadata: TrackMetadata }
  | {
      readonly _tag: "Live";
      readonly metadata: TrackMetadata;
      readonly track: MediaStreamTrack;
      readonly transceiver: RTCRtpTransceiver;
    }
  | {
      readonly _tag: "Retrying";
      readonly metadata: TrackMetadata;
      readonly error: PullError;
      readonly attempt: number;
    }
  /** The metadata stream failed, or no more attempts are made. */
  | { readonly _tag: "Failed"; readonly error: E | PullError };

export interface PulledTrack<E = never> {
  readonly state: Subscribable<PullState<E>>;
  /**
   * Each new track: at the start, after a change of the metadata, and after
   * a reconnect.
   */
  readonly track: Stream.Stream<MediaStreamTrack>;
  /**
   * Changes the simulcast layer. No new track is made. The value is also
   * used when the track is pulled again.
   */
  readonly setPreferredRid: (
    rid: string
  ) => Effect.Effect<void, ApiError | TrackError>;
}

/** Pushes local tracks to the Realtime SFU and pulls remote tracks from it. */
export class PartyTracks extends Context.Service<
  PartyTracks,
  {
    readonly session: Subscribable<SessionState>;
    /** Publishes a track while the scope is open. */
    readonly push: <E = never, R = never>(
      source: Stream.Stream<MediaStreamTrack, E, R>,
      options?: PushOptions
    ) => Effect.Effect<PushedTrack<E>, never, R | Scope.Scope>;
    /** Pulls a track while the scope is open. */
    readonly pull: <E = never, R = never>(
      metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
      options?: PullOptions
    ) => Effect.Effect<PulledTrack<E>, never, R | Scope.Scope>;
    /** Each transceiver that is added (push) or resolved (pull). No replay. */
    readonly transceivers: Stream.Stream<TransceiverEvent>;
    /** The last API requests and responses. */
    readonly history: Effect.Effect<ReadonlyArray<ApiHistoryEntry>>;
    /** Each API request and response when it occurs. */
    readonly apiEvents: Stream.Stream<ApiHistoryEntry>;
  }
>()("partytracks/PartyTracks") {
  /** Needs `RealtimeApi` and `PeerConnections`. */
  static layer = (
    config?: PartyTracksConfig
  ): Layer.Layer<PartyTracks, never, RealtimeApi | PeerConnections> =>
    Layer.effect(PartyTracks, make(config));

  /**
   * All defaults for a browser: `fetch`, `RTCPeerConnection`, the devices
   * of the browser, and device preferences in `localStorage`.
   */
  static layerBrowser = (
    config?: PartyTracksConfig & {
      /** Use "include" for a cross-origin prefix. Default: "same-origin". */
      readonly credentials?: RequestCredentials;
    }
  ): Layer.Layer<PartyTracks | MediaDevices | DevicePreferences> =>
    Layer.mergeAll(
      PartyTracks.layer(config).pipe(
        Layer.provide(PeerConnections.layerBrowser),
        Layer.provide(RealtimeApi.layer(config)),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(
          Layer.succeed(
            FetchHttpClient.RequestInit,
            browserRequestInit(config?.credentials)
          )
        )
      ),
      MediaDevices.layerBrowser,
      DevicePreferences.layerLocalStorage
    );
}

/**
 * The `fetch` options of the browser layer. A redirect is not followed, so
 * that an expired login (for example Cloudflare Access) gives a response with
 * status `0`, which becomes `ApiAuthRedirect`.
 */
export const browserRequestInit = (
  credentials: RequestCredentials = "same-origin"
): RequestInit => ({ redirect: "manual", credentials });

const publicSessionState = (state: InternalSessionState): SessionState =>
  state._tag === "Open"
    ? {
        _tag: "Open",
        sessionId: state.session.auth.sessionId,
        peerConnection: state.session.peerConnection,
        connectionState: state.connectionState
      }
    : state;

function hasSentData(report: RTCStatsReport): boolean {
  let sent = false;
  report.forEach((stat: unknown) => {
    if (
      typeof stat === "object" &&
      stat !== null &&
      "type" in stat &&
      stat.type === "outbound-rtp" &&
      "bytesSent" in stat &&
      typeof stat.bytesSent === "number" &&
      stat.bytesSent > 0
    ) {
      sent = true;
    }
  });
  return sent;
}

const make = (config?: PartyTracksConfig) =>
  Effect.gen(function* () {
    const resolved = resolveConfig(config);
    const api = yield* RealtimeApi;
    const manager = yield* makeSessionManager(resolved);

    /** The open session, or none. It changes only when the session changes. */
    const openSession: Stream.Stream<Option.Option<ActiveSession>> =
      SubscriptionRef.changes(manager.state).pipe(
        Stream.map((state) =>
          state._tag === "Open" ? Option.some(state.session) : Option.none()
        ),
        Stream.changesWith(
          (a, b) => Option.getOrUndefined(a) === Option.getOrUndefined(b)
        )
      );

    /**
     * The transceiver sends data. Metadata is given to other parties only
     * after this, so that they can pull the track immediately.
     */
    const waitForSentData = (transceiver: RTCRtpTransceiver) =>
      Effect.gen(function* () {
        let delay = 1;
        while (true) {
          const sent = yield* Effect.tryPromise(() =>
            transceiver.sender.getStats()
          ).pipe(
            Effect.map(hasSentData),
            // The statistics can be not available yet.
            Effect.catch(() => Effect.succeed(false))
          );
          if (sent) return;
          yield* Effect.sleep(Duration.millis(delay));
          delay = Math.min(delay * 1.1, 500);
        }
      });

    const push = <E, R>(
      source: Stream.Stream<MediaStreamTrack, E, R>,
      options: PushOptions = {}
    ): Effect.Effect<PushedTrack<E>, never, R | Scope.Scope> =>
      Effect.gen(function* () {
        yield* manager.use;
        const trackName = options.trackName ?? crypto.randomUUID();
        const state = yield* SubscriptionRef.make<PushState<E>>({
          _tag: "WaitingForTrack"
        });
        const latestTrack = yield* SubscriptionRef.make(
          Option.none<MediaStreamTrack>()
        );
        const encodings = yield* Ref.make(options.sendEncodings ?? []);
        const published = yield* Ref.make(Option.none<RTCRtpTransceiver>());
        const attempts = yield* Ref.make(0);
        const setState = (next: PushState<E>) =>
          SubscriptionRef.set(state, next);

        const tracks = SubscriptionRef.changes(latestTrack).pipe(
          Stream.filter(Option.isSome),
          Stream.map((track) => track.value)
        );

        const replaceTrack = (
          transceiver: RTCRtpTransceiver,
          track: MediaStreamTrack
        ) =>
          transceiver.sender.track === track
            ? Effect.void
            : Effect.tryPromise({
                try: () => transceiver.sender.replaceTrack(track),
                catch: (cause) =>
                  new SenderError({ operation: "replaceTrack", cause })
              }).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("The track was not replaced", error)
                )
              );

        const publishOnce = (session: ActiveSession, first: MediaStreamTrack) =>
          Effect.gen(function* () {
            yield* setState({ _tag: "Negotiating" });
            const current = yield* SubscriptionRef.get(latestTrack);
            // The acquire step cannot be interrupted: a track that is
            // published is always closed again.
            const { transceiver } = yield* Effect.acquireRelease(
              session.negotiator.push({
                trackName,
                track: Option.getOrElse(current, () => first),
                sendEncodings: yield* Ref.get(encodings)
              }),
              ({ mid }) => session.negotiator.close(mid)
            );
            yield* Effect.acquireRelease(
              Ref.set(published, Option.some(transceiver)),
              () => Ref.set(published, Option.none())
            );
            // The sender follows the source from here. No renegotiation.
            yield* tracks.pipe(
              Stream.runForEach((track) => replaceTrack(transceiver, track)),
              Effect.forkScoped
            );
            yield* setState({ _tag: "WaitingForData", transceiver });
            yield* waitForSentData(transceiver);
            yield* Ref.set(attempts, 0);
            yield* setState({
              _tag: "Published",
              transceiver,
              metadata: {
                sessionId: session.auth.sessionId,
                trackName,
                location: "remote"
              }
            });
            return yield* Effect.never;
          }).pipe(Effect.scoped);

        const publishOn = (session: ActiveSession) =>
          Effect.gen(function* () {
            const first = yield* Stream.runHead(tracks);
            if (Option.isNone(first)) return;
            yield* publishOnce(session, first.value).pipe(
              Effect.tapError((error) =>
                errorAction(error) === "Retry"
                  ? Ref.updateAndGet(attempts, (n) => n + 1).pipe(
                      Effect.flatMap((attempt) =>
                        setState({ _tag: "Retrying", error, attempt })
                      )
                    )
                  : Effect.void
              ),
              Effect.retry({
                schedule: resolved.trackRetry,
                while: (error) => errorAction(error) === "Retry"
              }),
              Effect.catch((error) =>
                // When the session is replaced, the push starts again there.
                errorAction(error) === "ReplaceSession"
                  ? setState({ _tag: "WaitingForSession" })
                  : setState({ _tag: "Failed", error })
              )
            );
          });

        const waiting = Effect.gen(function* () {
          const track = yield* SubscriptionRef.get(latestTrack);
          yield* setState({
            _tag: Option.isSome(track) ? "WaitingForSession" : "WaitingForTrack"
          });
        });

        const publisher = yield* openSession.pipe(
          Stream.switchMap(
            Option.match({
              onNone: () => Stream.fromEffect(waiting),
              onSome: (session) => Stream.fromEffect(publishOn(session))
            })
          ),
          Stream.runDrain,
          withMicrotaskScheduler,
          Effect.forkScoped
        );

        yield* source.pipe(
          Stream.runForEach((track) =>
            SubscriptionRef.set(latestTrack, Option.some(track))
          ),
          Effect.catch((error) =>
            // The source failed. The track is closed, and the push stops.
            Fiber.interrupt(publisher).pipe(
              Effect.andThen(setState({ _tag: "Failed", error }))
            )
          ),
          withMicrotaskScheduler,
          Effect.forkScoped
        );

        return {
          trackName,
          state: fromSubscriptionRef(state),
          metadata: SubscriptionRef.changes(state).pipe(
            Stream.filter((s) => s._tag === "Published"),
            Stream.map((s) => s.metadata)
          ),
          setSendEncodings: (next) =>
            Effect.gen(function* () {
              yield* Ref.set(encodings, next);
              const transceiver = yield* Ref.get(published);
              if (Option.isNone(transceiver)) return;
              const { sender } = transceiver.value;
              yield* Effect.tryPromise({
                try: () =>
                  sender.setParameters({
                    ...sender.getParameters(),
                    encodings: [...next]
                  }),
                catch: (cause) =>
                  new SenderError({ operation: "setParameters", cause })
              });
            })
        };
      });

    const pull = <E, R>(
      metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
      options: PullOptions = {}
    ): Effect.Effect<PulledTrack<E>, never, R | Scope.Scope> =>
      Effect.gen(function* () {
        yield* manager.use;
        const state = yield* SubscriptionRef.make<PullState<E>>({
          _tag: "WaitingForMetadata"
        });
        const latestMetadata = yield* SubscriptionRef.make(
          Option.none<TrackMetadata>()
        );
        const preferredRid = yield* Ref.make(options.preferredRid);
        const live = yield* Ref.make(
          Option.none<{
            readonly session: ActiveSession;
            readonly metadata: TrackMetadata;
            readonly mid: string;
          }>()
        );
        const attempts = yield* Ref.make(0);
        const setState = (next: PullState<E>) =>
          SubscriptionRef.set(state, next);

        const pullOnce = (session: ActiveSession, target: TrackMetadata) =>
          Effect.gen(function* () {
            yield* setState({ _tag: "Negotiating", metadata: target });
            const { mid, track, transceiver } = yield* session.pull({
              sessionId: target.sessionId,
              trackName: target.trackName,
              preferredRid: yield* Ref.get(preferredRid)
            });
            yield* Effect.acquireRelease(
              Ref.set(live, Option.some({ session, metadata: target, mid })),
              () => Ref.set(live, Option.none())
            );
            yield* Ref.set(attempts, 0);
            yield* setState({
              _tag: "Live",
              metadata: target,
              track,
              transceiver
            });
            return yield* Effect.never;
          }).pipe(Effect.scoped);

        const pullOn = (session: ActiveSession, target: TrackMetadata) =>
          pullOnce(session, target).pipe(
            Effect.tapError((error) =>
              errorAction(error) === "Retry"
                ? Ref.updateAndGet(attempts, (n) => n + 1).pipe(
                    Effect.flatMap((attempt) =>
                      setState({
                        _tag: "Retrying",
                        metadata: target,
                        error,
                        attempt
                      })
                    )
                  )
                : Effect.void
            ),
            Effect.retry({
              schedule: resolved.trackRetry,
              while: (error) => errorAction(error) === "Retry"
            }),
            Effect.catch((error) =>
              // When the session is replaced, the pull starts again there.
              errorAction(error) === "ReplaceSession"
                ? setState({ _tag: "WaitingForSession", metadata: target })
                : setState({ _tag: "Failed", error })
            )
          );

        const targets = SubscriptionRef.changes(latestMetadata).pipe(
          Stream.filter(Option.isSome),
          Stream.map((target) => target.value),
          Stream.changesWith(trackMetadataEquals)
        );

        const puller = yield* Stream.zipLatest(openSession, targets).pipe(
          Stream.switchMap(([session, target]) =>
            Stream.fromEffect(
              Option.match(session, {
                onNone: () =>
                  setState({ _tag: "WaitingForSession", metadata: target }),
                onSome: (open) => pullOn(open, target)
              })
            )
          ),
          Stream.runDrain,
          withMicrotaskScheduler,
          Effect.forkScoped
        );

        const source = Stream.isStream(metadata)
          ? metadata
          : Stream.succeed(metadata);
        yield* source.pipe(
          Stream.runForEach((target) =>
            SubscriptionRef.set(latestMetadata, Option.some(target))
          ),
          Effect.catch((error) =>
            Fiber.interrupt(puller).pipe(
              Effect.andThen(setState({ _tag: "Failed", error }))
            )
          ),
          withMicrotaskScheduler,
          Effect.forkScoped
        );

        return {
          state: fromSubscriptionRef(state),
          track: SubscriptionRef.changes(state).pipe(
            Stream.filter((s) => s._tag === "Live"),
            Stream.map((s) => s.track)
          ),
          setPreferredRid: (rid) =>
            Effect.gen(function* () {
              yield* Ref.set(preferredRid, rid);
              const current = yield* Ref.get(live);
              if (Option.isNone(current)) return;
              const { session, metadata: target, mid } = current.value;
              yield* session.negotiator.update({
                sessionId: target.sessionId,
                trackName: target.trackName,
                preferredRid: rid,
                mid
              });
            })
        };
      });

    return PartyTracks.of({
      session: map(fromSubscriptionRef(manager.state), publicSessionState),
      push,
      pull,
      transceivers: Stream.fromPubSub(manager.transceivers),
      history: api.history,
      apiEvents: api.events
    });
  });

/**
 * Pushes a track while the stream runs, and gives the metadata each time
 * the track is published. Ending the stream closes the track. The stream
 * fails when the push has the `Failed` state.
 *
 * The stream is not shared. Each run is one more push.
 */
export const pushStream = <E = never, R = never>(
  source: Stream.Stream<MediaStreamTrack, E, R>,
  options?: PushOptions
): Stream.Stream<TrackMetadata, E | PushError, R | PartyTracks> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(source, options);
      return pushed.state.changes.pipe(
        Stream.flatMap(
          (state): Stream.Stream<TrackMetadata, E | PushError> =>
            state._tag === "Published"
              ? Stream.succeed(state.metadata)
              : state._tag === "Failed"
                ? Stream.fail(state.error)
                : Stream.empty
        )
      );
    })
  );

/**
 * Pulls a track while the stream runs, and gives each new track. Ending the
 * stream closes the track. The stream fails when the pull has the `Failed`
 * state.
 *
 * The stream is not shared. Each run is one more pull.
 */
export const pullStream = <E = never, R = never>(
  metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
  options?: PullOptions
): Stream.Stream<MediaStreamTrack, E | PullError, R | PartyTracks> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pulled = yield* partyTracks.pull(metadata, options);
      return pulled.state.changes.pipe(
        Stream.flatMap(
          (state): Stream.Stream<MediaStreamTrack, E | PullError> =>
            state._tag === "Live"
              ? Stream.succeed(state.track)
              : state._tag === "Failed"
                ? Stream.fail(state.error)
                : Stream.empty
        )
      );
    })
  );
