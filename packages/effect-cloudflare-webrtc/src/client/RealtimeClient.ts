import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { RealtimeClient as Core } from "../effect/client/RealtimeClient";
import { forward, runtimeServices, settle, streamOf } from "./internal";
import { isReadable, Store } from "./Readable";
import { broadcastOutput, requireBroadcast } from "../internal/Broadcast";
import type { BroadcastTrack } from "./sources";

import type { RealtimeConfig } from "../effect/client/Config";
import type { LogEntry, LogLevel } from "./logging";
import type { Readable } from "./Readable";
import type {
  ApiHistoryEntry,
  ConnectionStats,
  PullState,
  PushState,
  SessionError,
  SessionState,
  TrackMetadata,
  TransceiverEvent
} from "./types";

export interface RealtimeClientOptions {
  /** Path or full URL of the proxy route. Default: "/realtime". */
  prefix?: string;
  /** Added to the query string of each request. */
  apiExtraParams?: string | URLSearchParams;
  /** Added to each request. A function is called for each request. */
  headers?: HeadersInit | (() => HeadersInit);
  /** Skips the request for ICE servers. */
  iceServers?: RTCIceServer[];
  /** How many API requests and responses the history keeps. Default: 100. */
  maxApiHistory?: number;
  /** Use "include" for a cross-origin prefix. Default: "same-origin". */
  credentials?: RequestCredentials;
  /** Default: the level of `setLogLevel()`, which is "warn" at the start. */
  logLevel?: LogLevel;
  /** Replaces the `console` output. */
  logger?: (entry: LogEntry) => void;
  /** Retry delays. Default: 250 ms, factor 2, maximum 10 s, no end. */
  retry?: {
    /** Milliseconds. */
    initialDelay?: number;
    factor?: number;
    /** Milliseconds. */
    maxDelay?: number;
    /** After this number of attempts, the state becomes `Failed`. */
    maxAttempts?: number;
  };
  /**
   * Set to false to remove the `traceparent` and `b3` request headers, for
   * example for a cross-origin prefix. Default: true.
   */
  tracePropagation?: boolean;
  /**
   * Called when a request is redirected, for example by an expired login.
   * The requests continue to be tried again.
   */
  onAuthRedirect?: () => void;
}

export interface PushedTrack {
  /** Stable for the life of the handle, also across reconnects. */
  readonly trackName: string;
  readonly state: Readable<PushState>;
  /**
   * `undefined` until the track is published, and during a reconnect. Send
   * each value to the parties that pull the track.
   */
  readonly metadata: Readable<TrackMetadata | undefined>;
  /** Rejects with a `SenderError`. */
  setSendEncodings(encodings: RTCRtpEncodingParameters[]): Promise<void>;
  /** Stops the push and closes the track on the SFU. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface PulledTrack {
  readonly state: Readable<PullState>;
  /** `undefined` until the track arrives, and while it is pulled again. */
  readonly track: Readable<MediaStreamTrack | undefined>;
  /** Changes the simulcast layer. Rejects with an API error. */
  setPreferredRid(rid: string): Promise<void>;
  /** Stops the pull and closes the track on the SFU. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface RealtimeClient {
  readonly sessionState: Readable<SessionState>;
  /** Keeps a session open for SFU messages. Call the returned function to unsubscribe. */
  onServerEvent(
    listener: (event: MessageEvent<unknown>) => void,
    onError?: (error: SessionError) => void
  ): () => void;
  /**
   * Publishes a source's broadcastTrack until `close()`. Each new track
   * replaces the track before it, with no new negotiation.
   */
  push(
    source: BroadcastTrack,
    options?: { sendEncodings?: RTCRtpEncodingParameters[]; trackName?: string }
  ): PushedTrack;
  /**
   * Pulls a track until `close()`. With a `Readable`, new metadata pulls
   * the new track.
   */
  pull(
    metadata: TrackMetadata | Readable<TrackMetadata | undefined>,
    options?: { preferredRid?: string }
  ): PulledTrack;
  /** Each transceiver that is added (push) or resolved (pull). */
  onTransceiver(listener: (event: TransceiverEvent) => void): () => void;
  /**
   * The statistics of the open session and of its tracks, at each interval.
   * Nothing comes while no session is open. It does not keep a session open.
   */
  onStats(
    listener: (stats: ConnectionStats) => void,
    options?: {
      /** Milliseconds between two samples. Default: 2000. */
      interval?: number;
    }
  ): () => void;
  /** Each API request and response when it occurs. */
  onApiEvent(listener: (entry: ApiHistoryEntry) => void): () => void;
  /** The last API requests and responses. */
  getApiHistory(): ApiHistoryEntry[];
  /** Closes all handles, the session, and the internal runtime. */
  dispose(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

function retrySchedule(retry: NonNullable<RealtimeClientOptions["retry"]>) {
  const maxDelay = Duration.millis(retry.maxDelay ?? 10_000);
  const delays = Schedule.exponential(
    Duration.millis(retry.initialDelay ?? 250),
    retry.factor ?? 2
  ).pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, maxDelay))
    )
  );
  return retry.maxAttempts === undefined
    ? delays
    : Schedule.max([delays, Schedule.recurs(retry.maxAttempts)]);
}

const toConfig = (options: RealtimeClientOptions): RealtimeConfig => {
  const schedule =
    options.retry === undefined ? undefined : retrySchedule(options.retry);
  return {
    prefix: options.prefix,
    apiExtraParams: options.apiExtraParams,
    headers: options.headers,
    iceServers: options.iceServers,
    maxApiHistory: options.maxApiHistory,
    tracePropagation: options.tracePropagation,
    sessionRetry: schedule,
    trackRetry: schedule
  };
};

/** Pushes local tracks to the Realtime SFU and pulls remote tracks from it. */
export function createRealtimeClient(
  options: RealtimeClientOptions = {}
): RealtimeClient {
  return createRealtimeFromLayer(
    options,
    Core.layerBrowser({
      ...toConfig(options),
      credentials: options.credentials
    })
  );
}

/** The configuration of the core for these options. Tests use it. */
export const coreConfig = toConfig;

/** `createRealtimeClient` on a different layer of the core. Tests use it. */
export function createRealtimeFromLayer(
  options: RealtimeClientOptions,
  layer: Layer.Layer<Core>
): RealtimeClient {
  const runtime = ManagedRuntime.make(
    Layer.provideMerge(layer, runtimeServices(options))
  );
  const core = runtime.runPromise(
    Effect.gen(function* () {
      return yield* Core;
    })
  );
  /** Runs when the core is ready. Returns a function that stops it. */
  const whenReady = (start: (core: Core["Service"]) => () => void) => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void core.then((service) => {
      if (!stopped) stop = start(service);
    });
    return () => {
      stopped = true;
      stop?.();
    };
  };

  const session = new Store<SessionState>({ _tag: "Idle" });
  whenReady((service) =>
    forward(runtime, service.sessionState.changes, session.set)
  );

  const maxHistory = Math.max(1, options.maxApiHistory ?? 100);
  const history: ApiHistoryEntry[] = [];
  // One error for each series of redirects. A response that is not a
  // redirect starts the next series.
  let loggedAuthRedirect = false;
  whenReady((service) =>
    forward(runtime, service.apiEvents, (entry) => {
      history.push(entry);
      if (history.length > maxHistory) history.shift();
      if (entry.type !== "response") return;
      // With `redirect: "manual"`, a redirect has status 0.
      if (entry.status !== 0) {
        loggedAuthRedirect = false;
        return;
      }
      if (options.onAuthRedirect !== undefined) {
        options.onAuthRedirect();
      } else if (!loggedAuthRedirect) {
        loggedAuthRedirect = true;
        runtime.runFork(
          Effect.logError(
            "The request was redirected and no onAuthRedirect handler is set"
          ).pipe(Effect.annotateLogs({ endpoint: entry.endpoint }))
        );
      }
    })
  );

  /** The handles that are open. `dispose` closes them. */
  const open = new Set<() => Promise<void>>();

  /**
   * Starts a push or a pull in its own scope. `close` waits for the start,
   * so that a close immediately after the start is safe.
   */
  const start = <Handle>(
    make: (
      service: Core["Service"],
      scope: Scope.Scope
    ) => Effect.Effect<Handle>,
    onClosed: () => void
  ) => {
    let closing: Promise<void> | undefined;
    const started = core.then((service) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          return { scope, handle: yield* make(service, scope) };
        })
      )
    );
    const close = () => {
      closing ??= started
        .then(({ scope }) => runtime.runPromise(Scope.close(scope, Exit.void)))
        .then(() => {
          open.delete(close);
          onClosed();
        });
      return closing;
    };
    open.add(close);
    return { handle: started.then(({ handle }) => handle), close };
  };

  const realtime: RealtimeClient = {
    sessionState: session,
    onServerEvent: (listener, onError) =>
      whenReady((service) =>
        forward(
          runtime,
          service.serverEvents.pipe(
            Stream.tapError((error) =>
              onError === undefined
                ? Effect.logWarning("Server events stopped", error)
                : Effect.sync(() => onError(error))
            )
          ),
          listener
        )
      ),

    push: (source, pushOptions = {}) => {
      requireBroadcast(source);
      const trackName = pushOptions.trackName ?? crypto.randomUUID();
      const state = new Store<PushState>({ _tag: "WaitingForTrack" });
      const metadata = new Store<TrackMetadata | undefined>(undefined);
      const setState = (next: PushState) => {
        metadata.set(next._tag === "Published" ? next.metadata : undefined);
        state.set(next);
      };
      const { handle, close } = start(
        (service, scope) =>
          Effect.gen(function* () {
            const pushed = yield* service.push<unknown>(
              broadcastOutput(streamOf(source)),
              { sendEncodings: pushOptions.sendEncodings, trackName }
            );
            yield* pushed.state.changes.pipe(
              Stream.runForEach((next) => Effect.sync(() => setState(next))),
              Effect.forkScoped
            );
            return pushed;
          }).pipe(Scope.provide(scope)),
        () => setState({ _tag: "Closed" })
      );
      return {
        trackName,
        state,
        metadata,
        setSendEncodings: (encodings) =>
          handle.then((pushed) =>
            settle(
              runtime,
              pushed
                .setSendEncodings(encodings)
                .pipe(
                  Effect.tapError((error) =>
                    Effect.logWarning("setSendEncodings failed", error)
                  )
                )
            )
          ),
        close,
        [Symbol.asyncDispose]: close
      };
    },

    pull: (target, pullOptions = {}) => {
      const state = new Store<PullState>({ _tag: "WaitingForMetadata" });
      const track = new Store<MediaStreamTrack | undefined>(undefined);
      const setState = (next: PullState) => {
        track.set(next._tag === "Live" ? next.track : undefined);
        state.set(next);
      };
      const { handle, close } = start(
        (service, scope) =>
          Effect.gen(function* () {
            const pulled = yield* service.pull<unknown>(
              isReadable(target) ? streamOf(target) : target,
              pullOptions
            );
            yield* pulled.state.changes.pipe(
              Stream.runForEach((next) => Effect.sync(() => setState(next))),
              Effect.forkScoped
            );
            return pulled;
          }).pipe(Scope.provide(scope)),
        () => setState({ _tag: "Closed" })
      );
      return {
        state,
        track,
        setPreferredRid: (rid) =>
          handle.then((pulled) =>
            settle(
              runtime,
              pulled
                .setPreferredRid(rid)
                .pipe(
                  Effect.tapError((error) =>
                    Effect.logWarning("setPreferredRid failed", error)
                  )
                )
            )
          ),
        close,
        [Symbol.asyncDispose]: close
      };
    },

    onTransceiver: (listener) =>
      whenReady((service) => forward(runtime, service.transceivers, listener)),
    onStats: (listener, statsOptions = {}) =>
      whenReady((service) =>
        forward(
          runtime,
          service.stats(
            statsOptions.interval === undefined
              ? {}
              : { interval: Duration.millis(statsOptions.interval) }
          ),
          listener
        )
      ),
    onApiEvent: (listener) =>
      whenReady((service) => forward(runtime, service.apiEvents, listener)),
    getApiHistory: () => [...history],

    dispose: async () => {
      await Promise.all([...open].map((close) => close()));
      await runtime.dispose();
    },
    [Symbol.asyncDispose]: () => realtime.dispose()
  };
  return realtime;
}
