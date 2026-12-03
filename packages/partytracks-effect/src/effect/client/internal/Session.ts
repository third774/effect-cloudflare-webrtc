import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as RcMap from "effect/RcMap";
import * as RcRef from "effect/RcRef";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { PeerConnectionFailed } from "../Errors";
import { PeerConnections } from "../PeerConnections";
import { RealtimeApi } from "../RealtimeApi";
import { makeNegotiator } from "./Negotiator";
import { withMicrotaskScheduler } from "./scheduler";

import type * as Scope from "effect/Scope";
import type { ResolvedConfig } from "../Config";
import type {
  PeerConnectionFailedReason,
  PullError,
  SessionError
} from "../Errors";
import type { PullTrackRequest, SessionAuth } from "../RealtimeApi";
import type { Negotiator, PullResult, TransceiverEvent } from "./Negotiator";

/** One peer connection and its SFU session. They are replaced together. */
export interface ActiveSession {
  readonly auth: SessionAuth;
  readonly peerConnection: RTCPeerConnection;
  readonly negotiator: Negotiator;
  /**
   * Pulls a track while the scope is open. Two pulls of the same track share
   * one transceiver. The track is closed when the last one ends.
   */
  readonly pull: (
    input: PullTrackRequest
  ) => Effect.Effect<PullResult, PullError, Scope.Scope>;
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
 * The end of one session.
 *
 * `stable` says that the session was connected for long enough. The retry
 * delay then starts again from its first value. A session that fails before
 * that counts as one more failed attempt, so that a connection that fails
 * each time does not cause a fast loop of new sessions.
 */
class SessionEnded extends Data.TaggedError("SessionEnded")<{
  readonly error: SessionError;
  readonly stable: boolean;
}> {}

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

    const setState = (next: InternalSessionState) =>
      SubscriptionRef.set(state, next);

    /** Runs one session. It ends only with a failure. */
    const oneSession = Effect.gen(function* () {
      const [auth, iceServers] = yield* Effect.all(
        [
          api.newSession,
          config.iceServers === undefined
            ? api.iceServers
            : Effect.succeed(config.iceServers)
        ],
        { concurrency: "unbounded" }
      );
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

      // The key of a pull is the track. The first pull of a key supplies the
      // request, which also has the first simulcast layer.
      const pullKey = (input: PullTrackRequest) =>
        `${input.sessionId}\n${input.trackName}`;
      const pullInputs = new Map<string, PullTrackRequest>();
      const pulls = yield* RcMap.make({
        lookup: (key: string) =>
          Effect.gen(function* () {
            const input = pullInputs.get(key);
            pullInputs.delete(key);
            if (input === undefined) {
              return yield* Effect.die(`No pull request for ${key}`);
            }
            // The acquire step cannot be interrupted: a track that the SFU
            // gives is always closed again.
            return yield* Effect.acquireRelease(
              negotiator.pull(input),
              (result) => negotiator.close(result.mid)
            );
          })
      });

      const session: ActiveSession = {
        auth,
        peerConnection,
        fail,
        negotiator,
        pull: (input) =>
          Effect.suspend(() => {
            const key = pullKey(input);
            pullInputs.set(key, input);
            return RcMap.get(pulls, key);
          })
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

      const connectedAt = yield* Ref.make<number | undefined>(undefined);
      const failWith = (reason: PeerConnectionFailedReason) =>
        fail(new PeerConnectionFailed({ reason }));

      const onConnectionState = Effect.gen(function* () {
        const { connectionState } = peerConnection;
        yield* setState({ _tag: "Open", session, connectionState });
        if (connectionState === "connected") {
          const now = yield* Clock.currentTimeMillis;
          yield* Ref.update(connectedAt, (previous) => previous ?? now);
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
      yield* Effect.logInfo("The session is open").pipe(
        Effect.annotateLogs({ sessionId: auth.sessionId })
      );

      return yield* Deferred.await(failed).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const since = yield* Ref.get(connectedAt);
            const now = yield* Clock.currentTimeMillis;
            return yield* new SessionEnded({
              error,
              stable:
                since !== undefined &&
                now - since >= Duration.toMillis(config.sessionStableAfter)
            });
          })
        )
      );
    }).pipe(
      Effect.catchTags({
        ApiTransportError: (error) =>
          new SessionEnded({ error, stable: false }),
        ApiResponseError: (error) => new SessionEnded({ error, stable: false }),
        ApiInvalidResponse: (error) =>
          new SessionEnded({ error, stable: false }),
        ApiAuthRedirect: (error) => new SessionEnded({ error, stable: false })
      }),
      // The peer connection closes here, before the next attempt.
      Effect.scoped
    );

    const attempt = Effect.gen(function* () {
      const attempts = yield* Ref.get(failedAttempts);
      if (attempts === 0) {
        yield* setState({ _tag: "Connecting", attempt: 1 });
      }
      return yield* oneSession;
    }).pipe(
      Effect.tapError(({ error, stable }) =>
        Effect.gen(function* () {
          const attempts = stable
            ? 1
            : yield* Ref.updateAndGet(failedAttempts, (n) => n + 1);
          yield* Ref.set(failedAttempts, attempts);
          yield* Effect.logWarning(
            `The session ended: ${error._tag}${
              "step" in error ? ` at ${error.step}: ${String(error.cause)}` : ""
            }`,
            error
          );
          yield* setState({ _tag: "Reconnecting", error, attempt: attempts });
        })
      )
    );

    // A stable session that ends starts the retry policy again from its
    // first delay. If the policy ends, the session stays failed.
    const supervise = attempt.pipe(
      Effect.retry({
        schedule: config.sessionRetry,
        while: (ended) => !ended.stable
      }),
      Effect.catch((ended) =>
        ended.stable ? Effect.void : Effect.fail(ended.error)
      ),
      Effect.forever,
      Effect.catch((error) => setState({ _tag: "Failed", error })),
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
