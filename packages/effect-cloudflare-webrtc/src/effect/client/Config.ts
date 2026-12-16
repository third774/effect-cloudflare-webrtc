import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/**
 * A retry policy. The input of the schedule is the error of the attempt that
 * failed.
 */
export type RetrySchedule = Schedule.Schedule<unknown, unknown>;

export interface RealtimeConfig {
  /** Path or full URL of the proxy route. Default: "/realtime". */
  readonly prefix?: string;
  /** Added to the query string of each request. */
  readonly apiExtraParams?: string | URLSearchParams;
  /**
   * Added to each request. A function is called for each request, for
   * example for a token that changes.
   */
  readonly headers?: HeadersInit | (() => HeadersInit);
  /** Skips the request for ICE servers. */
  readonly iceServers?: ReadonlyArray<RTCIceServer>;
  /** How many API requests and responses the history keeps. Default: 100. */
  readonly maxApiHistory?: number;
  /**
   * `HttpClient` adds `traceparent` and `b3` headers to each request.
   * Default: true, the default of Effect. Set to false to remove them, for
   * example for a cross-origin prefix.
   */
  readonly tracePropagation?: boolean;
  /**
   * Applies when the session cannot be made or fails.
   * Default: 250 ms, factor 2, maximum 10 s, no end.
   */
  readonly sessionRetry?: RetrySchedule;
  /**
   * Applies to each push and pull.
   * Default: 250 ms, factor 2, maximum 10 s, no end.
   */
  readonly trackRetry?: RetrySchedule;
  /**
   * How long `iceConnectionState` can stay `disconnected` before the session
   * is replaced. Default: 7 s.
   */
  readonly iceDisconnectedTimeout?: Duration.Input;
  /**
   * The time limit of each API request except a pull (see `pullTimeout`),
   * of each browser SDP call and of the wait for a stable
   * signaling state. Default: 5 s.
   */
  readonly negotiationTimeout?: Duration.Input;
  /**
   * The time limit of a request that pulls remote tracks. The SFU answers
   * it only when each remote track has media, or when it stops waiting for
   * the media, which takes about 8 s. A pull request that runs out of time
   * replaces the session. Default: 15 s.
   */
  readonly pullTimeout?: Duration.Input;
  /** The maximum number of tracks in one request. Default: 32. */
  readonly maxBatchSize?: number;
  /**
   * How long the session stays open after the last push, pull or server event listener ends.
   * Default: 5 s.
   */
  readonly sessionIdleTimeout?: Duration.Input;
  /**
   * A session must stay connected for this time before the retry delay of
   * the session starts again from its first value. Default: 10 s.
   */
  readonly sessionStableAfter?: Duration.Input;
  /**
   * Each session first pushes a video media section that has no track,
   * before any other push or pull. Then a video track that the session
   * pushes after it pulled a video track does not get the error 500 of the
   * SFU in Firefox (BUG-60). The section sends no media. Default: true in
   * Firefox, false in other browsers.
   */
  readonly reserveVideoSection?: boolean;
}

const maxRetryDelay = Duration.seconds(10);

export const defaultRetrySchedule: RetrySchedule = Schedule.exponential(
  "250 millis",
  2
).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, maxRetryDelay))
  )
);

export interface ResolvedConfig {
  readonly prefix: string;
  readonly apiExtraParams: URLSearchParams;
  readonly headers: () => HeadersInit;
  readonly iceServers: ReadonlyArray<RTCIceServer> | undefined;
  readonly maxApiHistory: number;
  readonly tracePropagation: boolean;
  readonly sessionRetry: RetrySchedule;
  readonly trackRetry: RetrySchedule;
  readonly iceDisconnectedTimeout: Duration.Duration;
  readonly negotiationTimeout: Duration.Duration;
  readonly pullTimeout: Duration.Duration;
  readonly maxBatchSize: number;
  readonly sessionIdleTimeout: Duration.Duration;
  readonly sessionStableAfter: Duration.Duration;
  readonly reserveVideoSection: boolean;
}

/** Firefox on desktop and Android. Firefox on iOS uses WebKit. */
const isFirefox = () =>
  typeof navigator !== "undefined" && /\bFirefox\//.test(navigator.userAgent);

const duration = (
  input: Duration.Input | undefined,
  fallback: Duration.Duration
) => (input === undefined ? fallback : Duration.fromInputUnsafe(input));

export function resolveConfig(config: RealtimeConfig = {}): ResolvedConfig {
  const { headers } = config;
  return {
    prefix: config.prefix ?? "/realtime",
    apiExtraParams: new URLSearchParams(config.apiExtraParams),
    headers:
      headers === undefined
        ? () => ({})
        : typeof headers === "function"
          ? headers
          : () => headers,
    iceServers: config.iceServers,
    maxApiHistory:
      config.maxApiHistory === undefined || Number.isNaN(config.maxApiHistory)
        ? 100
        : Math.max(1, Math.floor(config.maxApiHistory)),
    tracePropagation: config.tracePropagation ?? true,
    sessionRetry: config.sessionRetry ?? defaultRetrySchedule,
    trackRetry: config.trackRetry ?? defaultRetrySchedule,
    iceDisconnectedTimeout: duration(
      config.iceDisconnectedTimeout,
      Duration.seconds(7)
    ),
    negotiationTimeout: duration(
      config.negotiationTimeout,
      Duration.seconds(5)
    ),
    pullTimeout: duration(config.pullTimeout, Duration.seconds(15)),
    maxBatchSize: Math.min(64, Math.max(1, config.maxBatchSize ?? 32)),
    sessionIdleTimeout: duration(
      config.sessionIdleTimeout,
      Duration.seconds(5)
    ),
    sessionStableAfter: duration(
      config.sessionStableAfter,
      Duration.seconds(10)
    ),
    reserveVideoSection: config.reserveVideoSection ?? isFirefox()
  };
}
