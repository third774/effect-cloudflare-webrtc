import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { sampleSession } from "./ConnectionStats";
import { requireBroadcast } from "../../internal/Broadcast";
import type { BroadcastTrack } from "./TrackSource";
import { resolveConfig } from "./Config";
import { DevicePreferences } from "./DevicePreferences";
import { SenderError, SessionFailed } from "./Errors";
import { MediaDevices } from "./MediaDevices";
import { PeerConnections } from "./PeerConnections";
import { RealtimeApi } from "./RealtimeApi";
import { fromSubscriptionRef, latestChanges, map } from "./Subscribable";
import { trackMetadataEquals } from "./TrackMetadata";
import { errorAction } from "./internal/errorAction";
import { makeSessionManager } from "./internal/Session";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { RealtimeConfig } from "./Config";
import type {
  ConnectionStats,
  StatsOptions,
  StatsTarget
} from "./ConnectionStats";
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
  /** There is no active session. */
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

/** The session as a push or a pull sees it: none, open, or failed. */
type SessionSlot =
  | { readonly _tag: "NoSession" }
  | { readonly _tag: "Open"; readonly session: ActiveSession }
  | { readonly _tag: "Failed"; readonly error: SessionError };

export interface PushOptions {
  /** Used when the transceiver is added. A later value is applied with `setSendEncodings`. */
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
  /**
   * The source failed, the session failed, or no more attempts are made. The
   * track is closed.
   */
  | { readonly _tag: "Failed"; readonly error: E | PushError | SessionFailed };

export interface PushedTrack<E = never> {
  /** Stable for the life of the handle, also across reconnects. */
  readonly trackName: string;
  readonly state: Subscribable<PushState<E>>;
  /**
   * The metadata each time the track is published: at the start, and after
   * each reconnect. Send it to the parties that pull the track.
   */
  readonly metadata: Stream.Stream<TrackMetadata>;
  /**
   * Applies new encodings to the sender. A value that is set during a
   * negotiation is applied when the transceiver is ready. The value is also
   * used after a reconnect.
   */
  readonly setSendEncodings: (
    encodings: ReadonlyArray<RTCRtpEncodingParameters>
  ) => Effect.Effect<void, SenderError>;
}

export interface PullOptions {
  /**
   * The first simulcast layer. The first pull of a track supplies it. Change
   * it with `setPreferredRid`.
   */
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
  /**
   * The metadata stream failed, the session failed, or no more attempts are
   * made.
   */
  | { readonly _tag: "Failed"; readonly error: E | PullError | SessionFailed };

export interface PulledTrack<E = never> {
  readonly state: Subscribable<PullState<E>>;
  /**
   * Each new track: at the start, after a change of the metadata, and after
   * a reconnect.
   */
  readonly track: Stream.Stream<MediaStreamTrack>;
  /**
   * Changes the simulcast layer of the track. No new track is made. A value
   * that is set during a negotiation is sent when the track is live. The
   * value belongs to the track, so a call on any pull of the track sets it,
   * and it is also used when the track is pulled again.
   */
  readonly setPreferredRid: (
    rid: string
  ) => Effect.Effect<void, ApiError | TrackError>;
}

/** Pushes local tracks to the Realtime SFU and pulls remote tracks from it. */
export class RealtimeClient extends Context.Service<
  RealtimeClient,
  {
    readonly sessionState: Subscribable<SessionState>;
    /** Keeps a session open. Each message carries the original, unparsed data. */
    readonly serverEvents: Stream.Stream<MessageEvent<unknown>, SessionError>;
    /** Publishes a track while the scope is open. */
    readonly push: <E = never, R = never>(
      source: BroadcastTrack<E, R>,
      options?: PushOptions
    ) => Effect.Effect<PushedTrack<E>, never, R | Scope.Scope>;
    /** Pulls a track while the scope is open. */
    readonly pull: <E = never, R = never>(
      metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
      options?: PullOptions
    ) => Effect.Effect<PulledTrack<E>, never, R | Scope.Scope>;
    /** Each transceiver that is added (push) or resolved (pull). No replay. */
    readonly transceivers: Stream.Stream<TransceiverEvent>;
    /**
     * The statistics of the open session and of its pushed and pulled
     * tracks, at each interval. It gives nothing while no session is open,
     * and starts again with each new session. It does not keep a session
     * open. Each run reads the statistics on its own.
     */
    readonly stats: (options?: StatsOptions) => Stream.Stream<ConnectionStats>;
    /** The last API requests and responses. */
    readonly history: Effect.Effect<ReadonlyArray<ApiHistoryEntry>>;
    /** Each API request and response when it occurs. */
    readonly apiEvents: Stream.Stream<ApiHistoryEntry>;
  }
>()("effect-cloudflare-webrtc/RealtimeClient") {
  /** Needs `RealtimeApi` and `PeerConnections`. */
  static layer = (
    config?: RealtimeConfig
  ): Layer.Layer<RealtimeClient, never, RealtimeApi | PeerConnections> =>
    Layer.effect(RealtimeClient, make(config));

  /**
   * All defaults for a browser: `fetch`, `RTCPeerConnection`, the devices
   * of the browser, and device preferences in `localStorage`.
   */
  static layerBrowser = (
    config?: RealtimeConfig & {
      /** Use "include" for a cross-origin prefix. Default: "same-origin". */
      readonly credentials?: RequestCredentials;
    }
  ): Layer.Layer<RealtimeClient | MediaDevices | DevicePreferences> =>
    Layer.mergeAll(
      RealtimeClient.layer(config).pipe(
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

/**
 * The poll interval of `waitForSentData` grows to this maximum. PUSH-06 says
 * that the metadata is given within 100 ms after the track starts to send
 * data.
 */
const maxDataPollIntervalMillis = 100;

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

const make = (config?: RealtimeConfig) =>
  Effect.gen(function* () {
    const resolved = resolveConfig(config);
    const api = yield* RealtimeApi;
    const manager = yield* makeSessionManager(resolved);

    /** The preferred RID of one track, and the number of pulls that use it. */
    type RidEntry = {
      readonly rid: string | undefined;
      readonly pulls: number;
    };

    /**
     * The preferred RID of each pulled track, shared by the pulls of the
     * track. The value is removed when the last pull of the track closes.
     */
    const sharedRids = yield* Ref.make(new Map<string, RidEntry>());

    const ridKey = (target: TrackMetadata) =>
      `${target.sessionId}\n${target.trackName}`;

    /** Uses the value of the track, or sets it when the track is new. */
    const acquireRid = (key: string, initial: string | undefined) =>
      Ref.modify(
        sharedRids,
        (map): readonly [string | undefined, Map<string, RidEntry>] => {
          const existing = map.get(key);
          const next = new Map(map);
          if (existing === undefined) {
            next.set(key, { rid: initial, pulls: 1 });
            return [initial, next];
          }
          next.set(key, { rid: existing.rid, pulls: existing.pulls + 1 });
          return [existing.rid, next];
        }
      );

    const releaseRid = (key: string) =>
      Ref.update(sharedRids, (map) => {
        const existing = map.get(key);
        if (existing === undefined) return map;
        const next = new Map(map);
        if (existing.pulls <= 1) next.delete(key);
        else next.set(key, { rid: existing.rid, pulls: existing.pulls - 1 });
        return next;
      });

    /** A published or live transceiver, and the session that it belongs to. */
    type StatsRegistration = {
      readonly peerConnection: RTCPeerConnection;
      readonly target: StatsTarget;
    };

    const statsTargets = yield* Ref.make<ReadonlySet<StatsRegistration>>(
      new Set()
    );

    /** Adds the target to the statistics while the scope is open. */
    const registerStats = (
      peerConnection: RTCPeerConnection,
      target: StatsTarget
    ) => {
      const registration: StatsRegistration = { peerConnection, target };
      return Effect.acquireRelease(
        Ref.update(statsTargets, (set) => new Set(set).add(registration)),
        () =>
          Ref.update(statsTargets, (set) => {
            const next = new Set(set);
            next.delete(registration);
            return next;
          })
      );
    };

    /** The targets of a session. Two pulls of a track share a transceiver. */
    const targetsOf = (peerConnection: RTCPeerConnection) =>
      Ref.get(statsTargets).pipe(
        Effect.map((set) => {
          const byTransceiver = new Map<RTCRtpTransceiver, StatsTarget>();
          for (const registration of set) {
            if (registration.peerConnection !== peerConnection) continue;
            byTransceiver.set(
              registration.target.transceiver,
              registration.target
            );
          }
          return [...byTransceiver.values()];
        })
      );

    const readRid = (key: string) =>
      Ref.get(sharedRids).pipe(Effect.map((map) => map.get(key)?.rid));

    const writeRid = (key: string, rid: string) =>
      Ref.update(sharedRids, (map) => {
        const existing = map.get(key);
        if (existing === undefined) return map;
        const next = new Map(map);
        next.set(key, { rid, pulls: existing.pulls });
        return next;
      });

    /**
     * The session for the pushes and pulls. It changes only when the session
     * changes, or when the session fails for good.
     */
    const openSession: Stream.Stream<SessionSlot> = latestChanges(
      manager.state
    ).pipe(
      Stream.map(
        (state): SessionSlot =>
          state._tag === "Open"
            ? { _tag: "Open", session: state.session }
            : state._tag === "Failed"
              ? { _tag: "Failed", error: state.error }
              : { _tag: "NoSession" }
      ),
      Stream.changesWith((a, b) =>
        a._tag === "Open"
          ? b._tag === "Open" && a.session === b.session
          : a._tag === b._tag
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
          delay = Math.min(delay * 1.1, maxDataPollIntervalMillis);
        }
      });

    const push = <E, R>(
      source: BroadcastTrack<E, R>,
      options: PushOptions = {}
    ): Effect.Effect<PushedTrack<E>, never, R | Scope.Scope> =>
      Effect.gen(function* () {
        requireBroadcast(source);
        yield* manager.use;
        const trackName = options.trackName ?? crypto.randomUUID();
        const state = yield* SubscriptionRef.make<PushState<E>>({
          _tag: "WaitingForTrack"
        });
        const latestTrack = yield* SubscriptionRef.make(
          Option.none<MediaStreamTrack>()
        );
        const encodings = yield* Ref.make(options.sendEncodings ?? []);
        const encodingsLock = yield* Semaphore.make(1);
        const published = yield* Ref.make(Option.none<RTCRtpTransceiver>());
        const attempts = yield* Ref.make(0);
        const setState = (next: PushState<E>) =>
          SubscriptionRef.set(state, next);

        const tracks = latestChanges(latestTrack).pipe(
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

        const applyEncodings = (
          transceiver: RTCRtpTransceiver,
          next: ReadonlyArray<RTCRtpEncodingParameters>
        ) =>
          Effect.tryPromise({
            try: () =>
              transceiver.sender.setParameters({
                ...transceiver.sender.getParameters(),
                encodings: [...next]
              }),
            catch: (cause) =>
              new SenderError({ operation: "setParameters", cause })
          });

        const publishOnce = (session: ActiveSession, first: MediaStreamTrack) =>
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan({
              sessionId: session.auth.sessionId,
              trackName
            });
            yield* setState({ _tag: "Negotiating" });
            const current = yield* SubscriptionRef.get(latestTrack);
            const sentEncodings = yield* Ref.get(encodings);
            const { transceiver, mid } = yield* session.negotiator.push({
              trackName,
              track: Option.getOrElse(current, () => first),
              sendEncodings: sentEncodings,
              onRetry: (error, attempt) =>
                Ref.set(attempts, attempt).pipe(
                  Effect.andThen(
                    setState({ _tag: "Retrying", error, attempt })
                  ),
                  Effect.andThen(
                    Effect.logInfo("The push is tried again", error).pipe(
                      Effect.annotateLogs({ trackName })
                    )
                  )
                )
            });
            yield* Effect.annotateCurrentSpan({ mid });
            yield* registerStats(session.peerConnection, {
              direction: "send",
              transceiver,
              trackName
            });
            yield* encodingsLock.withPermit(
              Effect.gen(function* () {
                yield* Effect.acquireRelease(
                  Ref.set(published, Option.some(transceiver)),
                  () => Ref.set(published, Option.none())
                );
                // A setter that came during the negotiation stored a value
                // that no sender had yet.
                const newest = yield* Ref.get(encodings);
                if (!Equal.equals(newest, sentEncodings)) {
                  yield* applyEncodings(transceiver, newest).pipe(
                    Effect.catch((error) =>
                      Effect.logWarning(
                        "The encodings were not applied",
                        error
                      ).pipe(Effect.annotateLogs({ trackName }))
                    )
                  );
                }
              })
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
          }).pipe(
            Effect.annotateLogs({
              sessionId: session.auth.sessionId,
              trackName
            }),
            Effect.scoped,
            Effect.withSpan("realtime.push")
          );

        const publishOn = (session: ActiveSession): Effect.Effect<boolean> =>
          Effect.gen(function* () {
            yield* Ref.set(attempts, 0);
            const first = yield* Stream.runHead(tracks);
            if (Option.isNone(first)) return false;
            return yield* publishOnce(session, first.value).pipe(
              Effect.tapError((error) =>
                error._tag === "TrackError" && errorAction(error) === "Retry"
                  ? Ref.updateAndGet(attempts, (n) => n + 1).pipe(
                      Effect.flatMap((attempt) =>
                        setState({ _tag: "Retrying", error, attempt }).pipe(
                          Effect.andThen(
                            Effect.logInfo(
                              "The push is tried again",
                              error
                            ).pipe(
                              Effect.annotateLogs({
                                sessionId: session.auth.sessionId,
                                trackName
                              })
                            )
                          )
                        )
                      )
                    )
                  : Effect.void
              ),
              // The exchange of a push retries inside the batch. Only a track
              // that the SFU refused is tried again here.
              Effect.retry({
                schedule: resolved.trackRetry,
                while: (error) =>
                  error._tag === "TrackError" && errorAction(error) === "Retry"
              }),
              Effect.catch((error) =>
                // When the session is replaced, the push starts again there.
                errorAction(error) === "ReplaceSession"
                  ? setState({ _tag: "WaitingForSession" }).pipe(
                      Effect.as(false)
                    )
                  : setState({ _tag: "Failed", error }).pipe(Effect.as(true))
              )
            );
          });

        /** The state of a push that waits for a session, as its track changes. */
        const waiting: Stream.Stream<boolean> = SubscriptionRef.changes(
          latestTrack
        ).pipe(
          Stream.map(
            (track): PushState<E> =>
              Option.isSome(track)
                ? { _tag: "WaitingForSession" }
                : { _tag: "WaitingForTrack" }
          ),
          Stream.changesWith((a, b) => a._tag === b._tag),
          Stream.mapEffect((next) => setState(next).pipe(Effect.as(false)))
        );

        const publisher = yield* openSession.pipe(
          Stream.switchMap((slot) =>
            slot._tag === "Open"
              ? Stream.fromEffect(publishOn(slot.session))
              : slot._tag === "Failed"
                ? Stream.fromEffect(
                    setState({
                      _tag: "Failed",
                      error: new SessionFailed({ error: slot.error })
                    }).pipe(Effect.as(true))
                  )
                : waiting
          ),
          // A `Failed` state is final for the track.
          Stream.takeUntil((stopped) => stopped),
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
          metadata: latestChanges(state).pipe(
            Stream.filter((s) => s._tag === "Published"),
            Stream.map((s) => s.metadata)
          ),
          setSendEncodings: (next) =>
            encodingsLock.withPermit(
              Effect.gen(function* () {
                yield* Ref.set(encodings, next);
                const transceiver = yield* Ref.get(published);
                if (Option.isNone(transceiver)) return;
                yield* applyEncodings(transceiver.value, next);
              })
            )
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
        const pendingRid = yield* Ref.make(options.preferredRid);
        const currentRidKey = yield* Ref.make(Option.none<string>());
        const ridLock = yield* Semaphore.make(1);
        const updateLive = yield* Ref.make<
          Effect.Effect<void, ApiError | TrackError>
        >(Effect.void);
        const attempts = yield* Ref.make(0);
        const setState = (next: PullState<E>) =>
          SubscriptionRef.set(state, next);

        /**
         * Uses the RID of the target. It sets the RID when this pull is the
         * first one of the track.
         */
        const useRid = (target: TrackMetadata) =>
          Effect.gen(function* () {
            const key = ridKey(target);
            const current = yield* Ref.get(currentRidKey);
            if (Option.isSome(current) && current.value === key) return;
            yield* acquireRid(key, yield* Ref.get(pendingRid));
            yield* Ref.set(currentRidKey, Option.some(key));
            if (Option.isSome(current)) yield* releaseRid(current.value);
          });

        // The RID is removed when the last pull of the track closes.
        yield* Effect.addFinalizer(() =>
          Ref.get(currentRidKey).pipe(
            Effect.flatMap((current) =>
              Option.isSome(current) ? releaseRid(current.value) : Effect.void
            )
          )
        );

        const pullOnce = (session: ActiveSession, target: TrackMetadata) =>
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan({
              sessionId: target.sessionId,
              trackName: target.trackName
            });
            yield* setState({ _tag: "Negotiating", metadata: target });
            yield* ridLock.withPermit(useRid(target));
            const key = ridKey(target);
            const requestedRid = yield* readRid(key);
            const { mid, track, transceiver, syncRid } = yield* session.pull({
              sessionId: target.sessionId,
              trackName: target.trackName,
              preferredRid: requestedRid
            });
            yield* Effect.annotateCurrentSpan({ mid });
            yield* registerStats(session.peerConnection, {
              direction: "receive",
              transceiver,
              metadata: target
            });
            yield* ridLock.withPermit(
              Effect.gen(function* () {
                const desired = readRid(key);
                yield* Effect.acquireRelease(
                  Ref.set(updateLive, syncRid(desired, true)),
                  () => Ref.set(updateLive, Effect.void)
                );
                yield* syncRid(desired, false).pipe(
                  Effect.catch((error) =>
                    Effect.logWarning(
                      "The simulcast layer was not applied",
                      error
                    ).pipe(Effect.annotateLogs({ trackName: target.trackName }))
                  )
                );
              })
            );
            yield* Ref.set(attempts, 0);
            yield* setState({
              _tag: "Live",
              metadata: target,
              track,
              transceiver
            });
            return yield* Effect.never;
          }).pipe(
            Effect.annotateLogs({
              sessionId: target.sessionId,
              trackName: target.trackName
            }),
            Effect.scoped,
            Effect.withSpan("realtime.pull")
          );

        const pullOn = (
          session: ActiveSession,
          target: TrackMetadata
        ): Effect.Effect<boolean> =>
          Effect.gen(function* () {
            yield* Ref.set(attempts, 0);
            return yield* pullOnce(session, target).pipe(
              Effect.tapError((error) =>
                errorAction(error) === "Retry"
                  ? Ref.updateAndGet(attempts, (n) => n + 1).pipe(
                      Effect.flatMap((attempt) =>
                        setState({
                          _tag: "Retrying",
                          metadata: target,
                          error,
                          attempt
                        }).pipe(
                          Effect.andThen(
                            Effect.logInfo(
                              "The pull is tried again",
                              error
                            ).pipe(
                              Effect.annotateLogs({
                                sessionId: target.sessionId,
                                trackName: target.trackName
                              })
                            )
                          )
                        )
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
                  ? setState({
                      _tag: "WaitingForSession",
                      metadata: target
                    }).pipe(Effect.as(false))
                  : setState({ _tag: "Failed", error }).pipe(Effect.as(true))
              )
            );
          });

        const targets = latestChanges(latestMetadata).pipe(
          Stream.changesWith((a, b) =>
            Option.isNone(a) || Option.isNone(b)
              ? a._tag === b._tag
              : trackMetadataEquals(a.value, b.value)
          )
        );

        const puller = yield* Stream.zipLatest(openSession, targets).pipe(
          Stream.switchMap(([slot, target]) =>
            slot._tag === "Failed"
              ? Stream.fromEffect(
                  setState({
                    _tag: "Failed",
                    error: new SessionFailed({ error: slot.error })
                  }).pipe(Effect.as(true))
                )
              : slot._tag === "Open" && Option.isSome(target)
                ? Stream.fromEffect(pullOn(slot.session, target.value))
                : Stream.fromEffect(
                    Option.isSome(target)
                      ? setState({
                          _tag: "WaitingForSession",
                          metadata: target.value
                        }).pipe(Effect.as(false))
                      : Effect.succeed(false)
                  )
          ),
          // A `Failed` state is final for the track.
          Stream.takeUntil((stopped) => stopped),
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
          track: latestChanges(state).pipe(
            Stream.filter((s) => s._tag === "Live"),
            Stream.map((s) => s.track)
          ),
          setPreferredRid: (rid) =>
            ridLock
              .withPermit(
                Effect.gen(function* () {
                  yield* Ref.set(pendingRid, rid);
                  const key = yield* Ref.get(currentRidKey);
                  if (Option.isSome(key)) yield* writeRid(key.value, rid);
                  return yield* Ref.get(updateLive);
                })
                // Only protect the preference and choice of target. Waiting for an
                // old session's HTTP reply must not block a replacement pull.
              )
              .pipe(Effect.flatten)
        };
      });

    return RealtimeClient.of({
      sessionState: map(fromSubscriptionRef(manager.state), publicSessionState),
      serverEvents: Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(manager.messages);
          yield* manager.use;
          return Stream.fromSubscription(subscription).pipe(
            Stream.interruptWhen(
              Stream.runForEach(openSession, (slot) =>
                slot._tag === "Failed" ? Effect.fail(slot.error) : Effect.void
              )
            )
          );
        })
      ),
      push,
      pull,
      transceivers: Stream.fromPubSub(manager.transceivers),
      stats: (options) =>
        openSession.pipe(
          Stream.switchMap((slot) =>
            slot._tag === "Open"
              ? sampleSession(
                  {
                    sessionId: slot.session.auth.sessionId,
                    peerConnection: slot.session.peerConnection
                  },
                  targetsOf(slot.session.peerConnection),
                  options
                )
              : Stream.empty
          )
        ),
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
  source: BroadcastTrack<E, R>,
  options?: PushOptions
): Stream.Stream<
  TrackMetadata,
  E | PushError | SessionFailed,
  R | RealtimeClient
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(source, options);
      return pushed.state.changes.pipe(
        Stream.flatMap(
          (
            state
          ): Stream.Stream<TrackMetadata, E | PushError | SessionFailed> =>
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
): Stream.Stream<
  MediaStreamTrack,
  E | PullError | SessionFailed,
  R | RealtimeClient
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pulled = yield* realtime.pull(metadata, options);
      return pulled.state.changes.pipe(
        Stream.flatMap(
          (
            state
          ): Stream.Stream<MediaStreamTrack, E | PullError | SessionFailed> =>
            state._tag === "Live"
              ? Stream.succeed(state.track)
              : state._tag === "Failed"
                ? Stream.fail(state.error)
                : Stream.empty
        )
      );
    })
  );
