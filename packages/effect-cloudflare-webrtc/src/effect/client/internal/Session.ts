import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Hash from "effect/Hash";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as RcMap from "effect/RcMap";
import * as RcRef from "effect/RcRef";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { PeerConnectionFailed } from "../Errors";
import { PeerConnections } from "../PeerConnections";
import { RealtimeApi } from "../RealtimeApi";
import { errorAction } from "./errorAction";
import { makeNegotiator } from "./Negotiator";
import { withMicrotaskScheduler } from "./scheduler";

import type * as Scope from "effect/Scope";
import type { ResolvedConfig } from "../Config";
import type {
  ApiError,
  PeerConnectionFailedReason,
  PullError,
  SessionError,
  TrackError
} from "../Errors";
import type { PullTrackRequest, SessionAuth } from "../RealtimeApi";
import type { Negotiator, PullResult, TransceiverEvent } from "./Negotiator";

interface SharedPull extends PullResult {
  readonly syncRid: (
    desired: Effect.Effect<string | undefined>,
    force: boolean
  ) => Effect.Effect<void, ApiError | TrackError>;
}

/** One peer connection and its SFU session. They are replaced together. */
export interface ActiveSession {
  readonly serverEvents: Stream.Stream<MessageEvent<unknown>, SessionError>;
  readonly auth: SessionAuth;
  readonly peerConnection: RTCPeerConnection;
  readonly negotiator: Negotiator;
  /**
   * Pulls a track while the scope is open. Two pulls of the same track share
   * one transceiver. The track is closed when the last one ends.
   */
  readonly pull: (
    input: PullTrackRequest
  ) => Effect.Effect<SharedPull, PullError, Scope.Scope>;
  /** Asks for a new session. */
  readonly fail: (error: SessionError) => Effect.Effect<void>;
}

export type InternalSessionState =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Connecting"; readonly attempt: number }
  | {
      readonly _tag: "Open";
      readonly session: ActiveSession;
      readonly connectionState: RTCPeerConnectionState;
    }
  | {
      readonly _tag: "Reconnecting";
      readonly error: SessionError;
      readonly attempt: number;
    }
  | { readonly _tag: "Failed"; readonly error: SessionError };

export interface SessionManager {
  readonly state: SubscriptionRef.SubscriptionRef<InternalSessionState>;
  /**
   * Keeps a session while the scope is open. The first use starts the
   * session. After the last use ends, the session closes when the idle time
   * has passed.
   */
  readonly use: Effect.Effect<void, never, Scope.Scope>;
  readonly transceivers: PubSub.PubSub<TransceiverEvent>;
}

/**
 * The end of one attempt to make a session.
 *
 * `StableEnd` means that the connection stayed up for `sessionStableAfter`, so
 * the retry delay starts again from its first value. `UnstableEnd` counts as
 * one more failed attempt, so that a connection that fails each time does not
 * cause a fast loop of new sessions. `PermanentFailure` is an error that a new
 * attempt cannot correct.
 */
type AttemptEnd = StableEnd | UnstableEnd | PermanentFailure;

class StableEnd extends Data.TaggedError("StableEnd")<{
  readonly error: SessionError;
}> {}

class UnstableEnd extends Data.TaggedError("UnstableEnd")<{
  readonly error: SessionError;
}> {}

class PermanentFailure extends Data.TaggedError("PermanentFailure")<{
  readonly error: SessionError;
}> {}

/**
 * The key of a shared pull. Two pulls of the same track have the same key, so
 * the request of the first one is used for both.
 */
class PullKey implements Equal.Equal {
  constructor(readonly input: PullTrackRequest) {}

  [Equal.symbol](that: Equal.Equal): boolean {
    return (
      that instanceof PullKey &&
      that.input.sessionId === this.input.sessionId &&
      that.input.trackName === this.input.trackName
    );
  }

  [Hash.symbol](): number {
    return Hash.string(`${this.input.sessionId}\n${this.input.trackName}`);
  }
}

export const makeSessionManager = (
  config: ResolvedConfig
): Effect.Effect<
  SessionManager,
  never,
  RealtimeApi | PeerConnections | Scope.Scope
> =>
  Effect.gen(function* () {
    const api = yield* RealtimeApi;
    const peerConnections = yield* PeerConnections;
    const state = yield* SubscriptionRef.make<InternalSessionState>({
      _tag: "Idle"
    });
    const transceivers = yield* PubSub.unbounded<TransceiverEvent>();
    const failedAttempts = yield* Ref.make(0);
    // The session of the attempt that runs now, for the log of its end.
    let currentSessionId: string | undefined;

    const setState = (next: InternalSessionState) =>
      SubscriptionRef.set(state, next);

    /** The end of an attempt that failed before the session was open. */
    const creationEnd = (error: ApiError): Effect.Effect<never, AttemptEnd> =>
      Effect.fail(
        errorAction(error) === "Fail"
          ? new PermanentFailure({ error })
          : new UnstableEnd({ error })
      );

    /** Runs one session. It ends only with a failure. */
    const oneSession = Effect.gen(function* () {
      currentSessionId = undefined;
      const [auth, iceServers] = yield* Effect.all(
        [
          api.newSession,
          config.iceServers === undefined
            ? api.iceServers
            : Effect.succeed(config.iceServers)
        ],
        { concurrency: "unbounded" }
      );
      currentSessionId = auth.sessionId;
      yield* Effect.annotateLogsScoped({ sessionId: auth.sessionId });
      yield* Effect.annotateCurrentSpan({ sessionId: auth.sessionId });
      const scope = yield* Effect.scope;
      const peerConnection = yield* peerConnections.make({
        iceServers: [...iceServers],
        bundlePolicy: "max-bundle"
      });
      const failed = yield* Deferred.make<never, SessionError>();
      const fail = (error: SessionError) =>
        Effect.asVoid(Deferred.fail(failed, error));
      const negotiator = yield* makeNegotiator({
        api,
        auth,
        config,
        fail,
        peerConnection,
        scope,
        transceivers
      });
      // Before the session is open, so that no push or pull comes first.
      if (config.reserveVideoSection) {
        yield* negotiator.reserveVideoSection.pipe(
          Effect.catchTag("NegotiationOutcomeUnknown", (error) =>
            Effect.fail(new UnstableEnd({ error }))
          )
        );
      }

      // The key of a pull is the track. The first pull of a key supplies the
      // request, which also has the first simulcast layer.
      const pulls = yield* RcMap.make({
        lookup: (key: PullKey) =>
          Effect.gen(function* () {
            const result = yield* negotiator.pull(key.input);
            // Only the first borrower sent tracks/new. Keep its acknowledged RID
            // with the shared transceiver even if that borrower leaves mid-request.
            let applied: string | undefined = key.input.preferredRid ?? "";
            let retired = false;
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                retired = true;
              })
            );
            const updates = yield* Semaphore.make(1);
            const syncRid: SharedPull["syncRid"] = (desired, force) =>
              updates.withPermit(
                Effect.gen(function* () {
                  if (
                    retired ||
                    Deferred.isDoneUnsafe(failed) ||
                    peerConnection.signalingState === "closed"
                  )
                    return;
                  const preferredRid = (yield* desired) ?? "";
                  if (!force && preferredRid === applied) return;
                  // An interrupted update may already have reached the SFU.
                  applied = undefined;
                  yield* negotiator.update({
                    ...key.input,
                    mid: result.mid,
                    preferredRid
                  });
                  applied = preferredRid;
                })
              );
            return { ...result, syncRid };
          })
      });

      // The SFU allocates this channel only once. Keep the exchange and
      // channel in the session scope even if the first listener leaves.
      const messages = yield* PubSub.sliding<MessageEvent<unknown>>(256);
      const rejected = yield* Deferred.make<never, SessionError>();
      const startEvents = yield* Effect.cached(
        negotiator
          .establishServerEvents((channel) => {
            const receive = (event: MessageEvent<unknown>) => {
              PubSub.publishUnsafe(messages, event);
            };
            channel.addEventListener("message", receive);
            channel.addEventListener(
              "close",
              () => {
                channel.removeEventListener("message", receive);
              },
              { once: true }
            );
          })
          .pipe(
            Effect.catch((error) =>
              // A rejected request has not changed the SDP. Do not tear down
              // a working call if the route forbids the optional channel.
              errorAction(error) === "Fail"
                ? Deferred.fail(rejected, error)
                : fail(error)
            ),
            Effect.forkIn(scope)
          )
      );
      const session: ActiveSession = {
        serverEvents: Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(messages);
            yield* startEvents;
            return Stream.fromSubscription(subscription).pipe(
              Stream.interruptWhen(Deferred.await(rejected))
            );
          })
        ),
        auth,
        peerConnection,
        fail,
        negotiator,
        pull: (input) =>
          RcMap.get(pulls, new PullKey(input)).pipe(
            // Closing the failed session interrupts in-flight shared lookups before
            // the supervisor publishes Reconnecting. Keep the subscriber alive until
            // switchMap cancels this attempt and starts the next one.
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause) && Deferred.isDoneUnsafe(failed)
                ? Effect.never
                : Effect.failCause(cause)
            )
          )
      };

      // The listeners are added synchronously, so that no event is lost.
      const events = yield* Queue.unbounded<"connection" | "ice">();
      const listen = (type: string, event: "connection" | "ice") =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = () => {
              Queue.offerUnsafe(events, event);
            };
            peerConnection.addEventListener(type, listener);
            return listener;
          }),
          (listener) =>
            Effect.sync(() =>
              peerConnection.removeEventListener(type, listener)
            )
        );
      yield* listen("connectionstatechange", "connection");
      yield* listen("iceconnectionstatechange", "ice");

      // The connection stayed connected for `sessionStableAfter` one time.
      // A later short period does not take this back.
      const stable = yield* Ref.make(false);
      // One connected period. A break in the connection starts a new period.
      let stableTimer: Fiber.Fiber<void> | undefined;

      const failWith = (reason: PeerConnectionFailedReason) =>
        fail(new PeerConnectionFailed({ reason }));

      const onConnectionState = Effect.gen(function* () {
        const { connectionState } = peerConnection;
        yield* setState({ _tag: "Open", session, connectionState });
        if (stableTimer !== undefined) {
          yield* Fiber.interrupt(stableTimer);
          stableTimer = undefined;
        }
        if (connectionState === "connected") {
          stableTimer = yield* Effect.sleep(config.sessionStableAfter).pipe(
            Effect.andThen(Ref.set(stable, true)),
            Effect.forkScoped
          );
        }
        if (connectionState === "failed") yield* failWith("connection-failed");
        if (connectionState === "closed") yield* failWith("connection-closed");
      });

      // There is only one timer at a time. Each ICE state change stops it.
      let disconnectedTimer: Fiber.Fiber<void> | undefined;
      const onIceConnectionState = Effect.gen(function* () {
        if (disconnectedTimer !== undefined) {
          yield* Fiber.interrupt(disconnectedTimer);
          disconnectedTimer = undefined;
        }
        const { iceConnectionState } = peerConnection;
        if (iceConnectionState === "failed") yield* failWith("ice-failed");
        if (iceConnectionState === "closed") yield* failWith("ice-closed");
        if (iceConnectionState === "disconnected") {
          disconnectedTimer = yield* Effect.sleep(
            config.iceDisconnectedTimeout
          ).pipe(
            Effect.andThen(failWith("ice-disconnected-timeout")),
            Effect.forkScoped
          );
        }
      });

      yield* Queue.take(events).pipe(
        Effect.flatMap((event) =>
          event === "connection" ? onConnectionState : onIceConnectionState
        ),
        Effect.forever,
        Effect.forkScoped
      );

      yield* setState({
        _tag: "Open",
        session,
        connectionState: peerConnection.connectionState
      });
      yield* Effect.logInfo("The session is open");

      return yield* Deferred.await(failed).pipe(
        Effect.catch((error) =>
          Ref.get(stable).pipe(
            Effect.flatMap((wasStable) =>
              Effect.fail<AttemptEnd>(
                wasStable
                  ? new StableEnd({ error })
                  : new UnstableEnd({ error })
              )
            )
          )
        )
      );
    }).pipe(
      // A session that cannot be made ends in the same way. An error that the
      // error table says to fail is not tried again.
      Effect.catchTags({
        ApiTransportError: creationEnd,
        ApiResponseError: creationEnd,
        ApiInvalidResponse: creationEnd,
        ApiAuthRedirect: creationEnd
      }),
      // The peer connection closes here, before the next attempt.
      Effect.scoped,
      Effect.withSpan("realtime.session")
    );

    const attempt = Effect.gen(function* () {
      const attempts = yield* Ref.get(failedAttempts);
      if (attempts === 0) {
        yield* setState({ _tag: "Connecting", attempt: 1 });
      }
      return yield* oneSession;
    }).pipe(
      Effect.tapError((ended) =>
        Effect.gen(function* () {
          const attempts =
            ended._tag === "StableEnd"
              ? 1
              : yield* Ref.updateAndGet(failedAttempts, (n) => n + 1);
          yield* Ref.set(failedAttempts, attempts);
          yield* Effect.logWarning(
            `The session ended: ${ended.error._tag}${
              "step" in ended.error
                ? ` at ${ended.error.step}: ${String(ended.error.cause)}`
                : ""
            }`,
            ended.error
          ).pipe(
            Effect.annotateLogs(
              currentSessionId === undefined
                ? {}
                : { sessionId: currentSessionId }
            )
          );
          yield* setState(
            ended._tag === "PermanentFailure"
              ? { _tag: "Failed", error: ended.error }
              : { _tag: "Reconnecting", error: ended.error, attempt: attempts }
          );
        })
      )
    );

    // A stable session that ends starts the retry policy again from its
    // first delay. A failure that the policy does not retry ends the
    // supervisor, and the session stays failed until the last use releases
    // the `RcRef`.
    const supervise = attempt.pipe(
      Effect.retry({
        schedule: config.sessionRetry,
        while: (ended) => ended._tag === "UnstableEnd"
      }),
      Effect.catchTag("StableEnd", () => Effect.void),
      Effect.forever,
      Effect.catchTag("UnstableEnd", ({ error }) =>
        setState({ _tag: "Failed", error })
      ),
      Effect.catchTag("PermanentFailure", () => Effect.void),
      Effect.andThen(Effect.never)
    );

    const running = yield* RcRef.make({
      acquire: Effect.gen(function* () {
        yield* Ref.set(failedAttempts, 0);
        yield* Effect.addFinalizer(() => setState({ _tag: "Idle" }));
        yield* Effect.forkScoped(withMicrotaskScheduler(supervise));
      }),
      idleTimeToLive: config.sessionIdleTimeout
    });

    return { state, transceivers, use: RcRef.get(running) };
  });
