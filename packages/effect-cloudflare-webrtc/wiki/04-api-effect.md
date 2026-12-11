# 04 Effect API (proposal)

> **Historical design notes.** Device capture changed after these proposals.
> For `acquire`, `release`, and the current broadcast controls, see the
> [plain API](../../../README.md#muting-the-microphone-and-turning-off-the-camera)
> and [Effect API](../docs/effect-api.md#microphone-and-camera).

**Status: implemented. Sections 2 to 5 agree with the code. Section 6 gives
the shape of the media sources; the exact types are in the source files that
each part names, and the differences from the first sketch are in
[06](./06-open-questions.md), "Changes in phases 8 to 14".** The target is
`effect@^4`.

The client and server entry points are documented in the
[Effect API guide](../docs/effect-api.md).

## 1. Design rules

1. **A handle in a `Scope` is the primary shape.** `push` and `pull` return a
   handle. The track is published or pulled while the scope is open. Closing
   the scope closes the track. This replaces "subscribed means active".
2. **State is a tagged union.** The application can see "negotiating",
   "retrying", and "reconnecting". A state that is not valid cannot be
   represented.
3. **Streams are views.** Each handle gives `Stream` values for composition.
   A `Stream` convenience function gives the same shape as the RxJS API.
4. **Operations that can fail return their error.** There are no
   fire-and-forget calls.
5. **Retry is a policy.** The default is the same as today (retry forever
   with backoff), but the application supplies a `Schedule` to change it, and
   can always see the retry in the state.
6. **Browser APIs are services.** The default layers use the real browser.
   Tests supply fakes.

### Implementation rules from the spikes

These come from [07 Spike results](./07-spike-results.md).

1. **Deep imports.** Each source file imports `effect/Effect`,
   `effect/Stream`, and so on. No file imports from the `effect` barrel
   (Q-23). The sketches on this page use the barrel only to be short.
2. **Microtask scheduler.** `effect-cloudflare-webrtc` runs the fibers that it starts
   with `Scheduler.MixedScheduler("sync")` (Q-22). It does not change the
   scheduler of the application.
3. **Batching.** Push, pull, and close each use a `Request` and a
   `RequestResolver` with `batchN(maxBatchSize)` and a small `setDelay`
   (spike S-2).
4. **The transceiver is added inside the negotiation task**, immediately
   before `createOffer`, for the entries of that batch only. Each offer then
   contains exactly the transceivers that the request lists (spike S-5).
5. **One negotiation queue for each session**, not for each client. When the
   session is replaced, its queue is dropped.
6. **An unknown outcome replaces the session.** When a negotiation request
   gets no response, a timeout, or a response that cannot be decoded, the
   request is not repeated. The session fails with `NegotiationOutcomeUnknown`
   and a new session is made (Q-24).
7. **No structural comparison of browser objects.** `Stream.changes` and
   `Equal.equals` read each property of an object. Use
   `Stream.changesWith(identical)` (`internal/identical.ts`) for a value
   that can contain a `MediaStreamTrack` or a different browser object.
8. **Add an event listener before the object is given to other code**, when
   an event must not be lost. `Stream.fromEventListener` adds its listener
   later, when the stream is pulled.
9. **An SFU error has a defined action** for each error code (Q-08, the
   table in [06](./06-open-questions.md)).

## 2. Shared types

```ts
/** A value that changes. It always has a current value. */
interface Subscribable<A> {
  /** The current value. */
  readonly get: Effect.Effect<A>;
  /** The current value, then each change. Latest wins: a slow consumer does not get old values. */
  readonly changes: Stream.Stream<A>;
}

/** What one party sends to a different party, so that it can pull the track. */
interface TrackMetadata {
  readonly sessionId: string;
  readonly trackName: string;
  readonly location: "remote";
}
```

`TrackMetadata` is strict (today all fields are optional). A `Schema` for it
is exported, so that applications can validate metadata from the network
(Q-21).

## 3. Errors

Each error is a `Schema.TaggedError` class (Q-18). Source:
`src/effect/client/Errors.ts`.

| Error                       | Fields                                                                                                               | Source                                                                                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ApiTransportError`         | `endpoint`, `cause`                                                                                                  | The request got no response (network error, time limit).                                                                                                                                                 |
| `ApiResponseError`          | `endpoint`, `status`, `errorCode?`, `errorDescription?`                                                              | A status that is not 2xx, or an `errorCode` in the body.                                                                                                                                                 |
| `ApiInvalidResponse`        | `endpoint`, `status`, `message`                                                                                      | A successful response whose body is not the expected JSON.                                                                                                                                               |
| `ApiAuthRedirect`           | `endpoint`                                                                                                           | Response status `0` (API-05).                                                                                                                                                                            |
| `PeerConnectionFailed`      | `reason`: `"connection-failed"`, `"connection-closed"`, `"ice-failed"`, `"ice-closed"`, `"ice-disconnected-timeout"` | SESS-07 to SESS-09.                                                                                                                                                                                      |
| `NegotiationOutcomeUnknown` | `step`, `cause`                                                                                                      | A negotiation step did not complete and the state on the SFU is not known (Q-24). This includes a rejected SDP call and a signaling state that does not become stable (NEG-05). The session is replaced. |
| `TrackError`                | `trackName?`, `mid?`, `errorCode`, `errorDescription?`                                                               | A track entry of a response has an error.                                                                                                                                                                |
| `TransceiverNotFound`       | `trackName?`, `mid?`                                                                                                 | The SFU answered a pull, but the peer connection has no transceiver for it (BUG-18).                                                                                                                     |
| `SenderError`               | `operation`, `cause`                                                                                                 | `replaceTrack` or `setParameters` rejected (BUG-14).                                                                                                                                                     |
| `SessionFailed`             | `error`: `SessionError`                                                                                              | The session failed, and its retry policy ended. A push or pull that waits for a session cannot continue (BUG-36).                                                                                        |

```ts
type ApiError =
  | ApiTransportError
  | ApiResponseError
  | ApiInvalidResponse
  | ApiAuthRedirect;
type SessionError = ApiError | PeerConnectionFailed | NegotiationOutcomeUnknown;
type PushError = ApiError | NegotiationOutcomeUnknown | TrackError;
type PullError =
  | ApiError
  | NegotiationOutcomeUnknown
  | TrackError
  | TransceiverNotFound;
```

The errors of the media sources (`DevicesExhausted`, `MediaAccessError`) come
with part 2 of the plan.

The action for each error (try again, stop, or replace the session) is in
`src/effect/client/internal/errorAction.ts`. It follows the table of Q-08.

## 4. Services and layers

```mermaid
flowchart TD
  App[Application] --> PT[RealtimeClient]
  App --> Dev[MicrophoneSource / CameraSource / ScreenShareSource]
  PT --> Api[RealtimeApi]
  PT --> Rtc[PeerConnections]
  Dev --> MD[MediaDevices]
  Dev --> Prefs[DevicePreferences]
  Api --> Fetch[fetch]
  Rtc --> Browser[RTCPeerConnection]
  MD --> Nav[navigator.mediaDevices / permissions]
  Prefs --> LS[localStorage]
```

| Service             | Responsibility                                                                                                                                                                      | Default layer                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `RealtimeClient`    | Session, push, pull.                                                                                                                                                                | `RealtimeClient.layer(config)`                        |
| `RealtimeApi`       | Typed requests to the proxy route with `HttpClient` (Q-17). Decodes each response with `Schema`. Keeps the session token and sends it in a header (Q-16a). Records the API history. | `RealtimeApi.layer(config)`, needs `HttpClient`       |
| `PeerConnections`   | Makes an `RTCPeerConnection` in a `Scope`.                                                                                                                                          | `PeerConnections.layerBrowser`                        |
| `MediaDevices`      | `enumerateDevices`, device changes, `getUserMedia`, `getDisplayMedia`, permissions.                                                                                                 | `MediaDevices.layerBrowser`                           |
| `DevicePreferences` | [Ordered choices and temporary failure penalties](../docs/effect-api.md#how-the-source-chooses-an-input).                                                                           | `DevicePreferences.layerLocalStorage`, `.layerMemory` |

One layer gives all defaults, with the fetch `HttpClient`:

```ts
const RealtimeLive: Layer.Layer<
  RealtimeClient | MediaDevices | DevicePreferences
> = RealtimeClient.layerBrowser({ prefix: "/realtime" });
```

### Configuration

Source: `src/effect/client/Config.ts`.

```ts
interface RealtimeConfig {
  /** Path or full URL of the proxy route. Default: "/realtime". */
  readonly prefix?: string;
  /** Added to the query string of each request. */
  readonly apiExtraParams?: string | URLSearchParams;
  /** Added to each request. A function is called for each request. */
  readonly headers?: HeadersInit | (() => HeadersInit);
  /** Skips the request for ICE servers. */
  readonly iceServers?: ReadonlyArray<RTCIceServer>;
  /** Default: 100. */
  readonly maxApiHistory?: number;
  /** The `traceparent` and `b3` request headers. Default: true (Q-25). */
  readonly tracePropagation?: boolean;
  /** Default: 250 ms, factor 2, maximum 10 s, no end. */
  readonly sessionRetry?: Schedule.Schedule<unknown, unknown>;
  /** Default: 250 ms, factor 2, maximum 10 s, no end. */
  readonly trackRetry?: Schedule.Schedule<unknown, unknown>;
  /** Default: 7 s (SESS-09). */
  readonly iceDisconnectedTimeout?: Duration.Input;
  /** The time limit of each API request except a pull, of each browser SDP call, and of the wait for a stable signaling state. Default: 5 s. */
  readonly negotiationTimeout?: Duration.Input;
  /** The time limit of a request that pulls remote tracks. The SFU waits for the media of each track first, about 8 s at most. Default: 15 s (BUG-58). */
  readonly pullTimeout?: Duration.Input;
  /** Default: 32 (NEG-03). The SFU limit is 64. */
  readonly maxBatchSize?: number;
  /** How long the session stays open after the last push or pull closes. Default: 5 s (Q-05). */
  readonly sessionIdleTimeout?: Duration.Input;
  /** A session must stay connected for this time before the retry delay starts again from its first value. Default: 10 s (BUG-07). */
  readonly sessionStableAfter?: Duration.Input;
  /** Each session first pushes a video section with no track. Default: true in Firefox, false in other browsers (BUG-60). */
  readonly reserveVideoSection?: boolean;
}
```

`credentials` is an option of `RealtimeClient.layerBrowser` only, because it is
an option of `fetch`. With a different `HttpClient`, the application sets it
there.

A relative `prefix` works only in a browser. In a different runtime, `prefix`
must be a full URL.

## 5. `RealtimeClient`

```ts
class RealtimeClient extends Context.Service<
  RealtimeClient,
  {
    /** The state of the session (section 1 of 01). */
    readonly sessionState: Subscribable<SessionState>;

    /** Publishes a track while the scope is open. */
    readonly push: <E, R>(
      source: Stream.Stream<MediaStreamTrack, E, R>,
      options?: PushOptions
    ) => Effect.Effect<PushedTrack<E>, never, R | Scope.Scope>;

    /** Pulls a track while the scope is open. */
    readonly pull: <E = never, R = never>(
      metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
      options?: PullOptions
    ) => Effect.Effect<PulledTrack<E>, never, R | Scope.Scope>;

    /** Each transceiver that is added or resolved. Live events only, no replay (BUG-09). */
    readonly transceivers: Stream.Stream<TransceiverEvent>;

    /**
     * A sample of the statistics of the open session and of its pushed and
     * pulled tracks, at each interval (default: 2 seconds). Each count and
     * each rate is for the time since the previous sample. It gives nothing
     * while no session is open, and starts again with each new session. It
     * does not keep a session open.
     */
    readonly stats: (options?: {
      readonly interval?: Duration.Input;
    }) => Stream.Stream<ConnectionStats>;

    /** The last API requests and responses. */
    readonly history: Effect.Effect<ReadonlyArray<ApiHistoryEntry>>;
    /** Each API request and response when it occurs. */
    readonly apiEvents: Stream.Stream<ApiHistoryEntry>;
  }
>()("effect-cloudflare-webrtc/RealtimeClient") {}
```

### Session state

```ts
type SessionState =
  /** No push and no pull is active. There is no peer connection (SESS-02, SESS-03). */
  | { readonly _tag: "Idle" }
  /** The session and the ICE servers are requested. */
  | { readonly _tag: "Connecting"; readonly attempt: number }
  /** A peer connection exists. Negotiation is possible. */
  | {
      readonly _tag: "Open";
      readonly sessionId: string;
      readonly peerConnection: RTCPeerConnection;
      /** Always the current value, also immediately after "Open" (BUG-08). */
      readonly connectionState: RTCPeerConnectionState;
    }
  /** The session failed. A new one is made after the delay (BUG-06 becomes visible). */
  | {
      readonly _tag: "Reconnecting";
      readonly error: SessionError;
      readonly attempt: number;
    }
  /** The retry policy of the session ended. No new session is made. */
  | { readonly _tag: "Failed"; readonly error: SessionError };
```

`attempt` is the number of sessions that failed one after the other. The
retry delay starts again from its first value only after a session stayed
`connected` for `sessionStableAfter` with no break (BUG-07, BUG-37). A break
in the connection starts the time again. When one connected period was long
enough, a later short period does not change this. After such a session
ends, the new session is made with no delay.

`Failed` occurs when the `sessionRetry` policy ends. It also occurs at once
for an error whose action in the Q-08 table is "No retry" (for example
`unauthorized`, `not_found`, or `invalid_params` from `sessions/new`)
(BUG-35). The default policy has no end, so a transient error is tried again
forever.

### Push

```ts
interface PushOptions {
  /** Used when the transceiver is added. Change it later with `setSendEncodings`. */
  readonly sendEncodings?: ReadonlyArray<RTCRtpEncodingParameters>;
  /** Default: a random UUID (PUSH-03). */
  readonly trackName?: string;
}

interface PushedTrack<E> {
  /** Stable for the life of the handle (PUSH-03). */
  readonly trackName: string;
  readonly state: Subscribable<PushState<E>>;
  /**
   * The metadata each time the track is published: one time at the start,
   * and one time after each reconnect (PUSH-10). No old value is given again
   * (BUG-15).
   */
  readonly metadata: Stream.Stream<TrackMetadata>;
  /** Applies new encodings with `setParameters` (PUSH-09). A value that is set during a negotiation is applied when the transceiver is ready. The value is also used after a reconnect (BUG-40). */
  readonly setSendEncodings: (
    encodings: ReadonlyArray<RTCRtpEncodingParameters>
  ) => Effect.Effect<void, SenderError>;
}

type PushState<E> =
  /** The source has not given a track (PUSH-02). */
  | { readonly _tag: "WaitingForTrack" }
  /** The session is not open. */
  | { readonly _tag: "WaitingForSession" }
  /** The offer is in the queue or in progress (PUSH-05). */
  | { readonly _tag: "Negotiating" }
  /** The SFU accepted the track. The track has sent no data yet (PUSH-06, BUG-13). No time limit. */
  | { readonly _tag: "WaitingForData"; readonly transceiver: RTCRtpTransceiver }
  | {
      readonly _tag: "Published";
      readonly metadata: TrackMetadata;
      readonly transceiver: RTCRtpTransceiver;
    }
  /** The last attempt failed. The next attempt comes after the delay. */
  | {
      readonly _tag: "Retrying";
      readonly error: PushError;
      readonly attempt: number;
    }
  /** The source failed, the session failed, or no more attempts are made. The track is closed. */
  | { readonly _tag: "Failed"; readonly error: E | PushError | SessionFailed };
```

Behavior that stays the same: PUSH-01 to PUSH-12. A new source track calls
`replaceTrack`. A new session publishes again. Closing the scope closes the
track.

Details of the implementation:

- The transceiver is added inside the negotiation task (spike S-5). The track
  that the source gave last is applied with `replaceTrack` immediately after
  the negotiation.
- An error of the SFU that can be corrected by a retry gives `Retrying`. The
  local offer is removed with a rollback, and the exchange is tried again
  with the same transceivers on the same session, at most 3 times. The
  negotiation queue waits for these retries. The `mid` is read from the
  transceiver after the new offer. A transceiver that was never negotiated is
  not stopped, because the SFU then refuses each later offer of the session
  (BUG-57). When the retries end, or the error says "No retry", the session
  is replaced.
- An error that replaces the session gives `WaitingForSession`.
- A rejected `replaceTrack` is written to the log. It does not change the
  state.

### Pull

```ts
interface PullOptions {
  /** The first simulcast layer. The first pull of a track supplies it. Change it later with `setPreferredRid`. */
  readonly preferredRid?: string;
}

interface PulledTrack<E> {
  readonly state: Subscribable<PullState<E>>;
  /** Each new track: at the start, after a metadata change, after a reconnect (PULL-03). */
  readonly track: Stream.Stream<MediaStreamTrack>;
  /**
   * Sends `tracks/update` (PULL-09). A value that is set during a negotiation is sent when the track is live (BUG-40).
   * The value belongs to the track: a call on any pull of the track sets it, and it is used for the next re-pull (BUG-43).
   */
  readonly setPreferredRid: (
    rid: string
  ) => Effect.Effect<void, ApiError | TrackError>;
}

type PullState<E> =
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
  | { readonly _tag: "Failed"; readonly error: E | PullError | SessionFailed };
```

Two pulls of the same `sessionId` and `trackName` share one transceiver with
a reference count (BUG-19). The track is closed when the last one closes. The
shared subscription has one simulcast layer: the first pull supplies the
first value, and the last `setPreferredRid` call of any of the pulls sets it.

The transceiver is read from the peer connection after the offer of the SFU
is applied. There is no wait for a `track` event (BUG-18).

### Stream convenience

For code that wants the same shape as the RxJS API:

```ts
/** Runs `push` in the scope of the stream. Ending the stream closes the track. */
declare const pushStream: <E, R>(
  source: Stream.Stream<MediaStreamTrack, E, R>,
  options?: PushOptions
) => Stream.Stream<
  TrackMetadata,
  E | PushError | SessionFailed,
  R | RealtimeClient
>;

declare const pullStream: <E, R>(
  metadata: TrackMetadata | Stream.Stream<TrackMetadata, E, R>,
  options?: PullOptions
) => Stream.Stream<
  MediaStreamTrack,
  E | PullError | SessionFailed,
  R | RealtimeClient
>;
```

These streams fail only with a `Failed` state. They are not shared. Use
`Stream.share` to share one. They are functions of the module, not of the
service.

### Example

```ts
const program = Effect.gen(function* () {
  const realtime = yield* RealtimeClient;
  const mic = yield* MicrophoneSource.make();

  const pushed = yield* realtime.push(mic.broadcastTrack);

  // Send the metadata to the other parties each time it changes.
  yield* pushed.metadata.pipe(
    Stream.runForEach((metadata) => sendToRoom({ type: "mic", metadata })),
    Effect.forkScoped
  );

  // Pull the track of a different party.
  const pulled = yield* realtime.pull(remoteMicMetadata);
  const sink = yield* AudioSink.make({ audioElement });
  yield* sink.attach(pulled.track);

  yield* mic.startBroadcasting;
  yield* Effect.never;
}).pipe(Effect.scoped, Effect.provide(RealtimeClient.layerBrowser()));
```

## 6. Media sources

Source files: `TrackSource.ts`, `DeviceSource.ts` (`MicrophoneSource`, `CameraSource`),
`ScreenShareSource.ts`, `ResilientTrack.ts`, `MediaDevices.ts`,
`DevicePreferences.ts`, `FallbackTracks.ts`, `AudioSink.ts`. Each of `TrackSource`, `ScreenShareSource`, and `AudioSink` names both the type and the value with its `.make` constructor. Import their option types directly from the client entry point.

### Broadcast track (section 10 of 01)

```ts
interface TrackSource<E = never> {
  /** Content or fallback (BC-02). Never fails (BC-11). Shared: one acquisition for all consumers. */
  readonly broadcastTrack: Stream.Stream<MediaStreamTrack>;
  /** Content while the source is enabled (BC-08). */
  readonly localMonitorTrack: Stream.Stream<MediaStreamTrack>;

  readonly isEnabled: Subscribable<boolean>;
  readonly isBroadcasting: Subscribable<boolean>;

  readonly enable: Effect.Effect<void>;
  readonly disable: Effect.Effect<void>;
  readonly toggleEnabled: Effect.Effect<void>;
  readonly startBroadcasting: Effect.Effect<void>;
  readonly stopBroadcasting: Effect.Effect<void>;
  readonly toggleBroadcasting: Effect.Effect<void>;

  /** Errors of the content source and of the transforms. Each error also disables the source (BC-11). */
  readonly errors: Stream.Stream<E | TransformFailed>;

  /** Adds a transformation while the scope is open. Closing the scope removes it (BC-12). */
  readonly addTransform: (
    transform: TrackTransform
  ) => Effect.Effect<void, never, Scope.Scope>;
}

/** Makes a new track from the content track. Its finalizers run when the track is replaced or released. */
type TrackTransform = (
  track: MediaStreamTrack
) => Effect.Effect<MediaStreamTrack, unknown, Scope.Scope>;
```

Changes from today:

- The transforms run one time, and the monitor track and the broadcast
  track share the result (BUG-27).
- `addTransform` uses a `Scope`. There is no `removeTransform`.
- A transformation gives one output track for one input track (Q-10).

### Mic and camera (sections 7 to 9 and 12 of 01)

```ts
interface DeviceSourceOptions {
  /** Initial broadcast request. Default: false. */
  readonly broadcasting?: boolean;
  /** Default: true for the mic, false for the camera (BC-09). */
  readonly keepSourceAlive?: boolean;
  /** Initial `isEnabled`. Default: true. */
  readonly enabled?: boolean;
  readonly constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  readonly transforms?: ReadonlyArray<TrackTransform>;
}

interface DeviceSource extends TrackSource<SourceError> {
  readonly permissionState: Subscribable<PermissionState | "unknown">;
  readonly availableDevices: Subscribable<ReadonlyArray<MediaDeviceInfo>>;
  /** `undefined` when there is no device (BUG-26). */
  readonly activeDevice: Subscribable<MediaDeviceInfo | undefined>;
  readonly setPreferredDevice: (device: MediaDeviceInfo) => Effect.Effect<void>;
  /** Each device that failed the health check (ACQ-04). */
  readonly deviceFailures: Stream.Stream<MediaDeviceInfo>;
}

declare const MicrophoneSource: {
  readonly make: (
    options?: DeviceSourceOptions
  ) => Effect.Effect<
    DeviceSource,
    never,
    Scope.Scope | MediaDevices | DevicePreferences
  >;
};
declare const CameraSource: typeof MicrophoneSource;
```

`onDeviceFailure` becomes the `deviceFailures` stream.
`onUnconstrainedDeviceSelection` is internal (PREF-09, BUG-28).

### Screen share (section 12 of 01)

```ts
interface ScreenShareSourceOptions {
  /** Default: false (SS-02). */
  readonly enabled?: boolean;
  readonly keepSourceAlive?: boolean;
  readonly audio?:
    | boolean
    | {
        readonly constraints?: MediaTrackConstraints;
        readonly broadcasting?: boolean;
      };
  readonly video?:
    | boolean
    | {
        readonly constraints?: MediaTrackConstraints;
        readonly broadcasting?: boolean;
      };
}

type ScreenShareTrack = Omit<
  TrackSource,
  "isEnabled" | "enable" | "disable" | "toggleEnabled"
>;

interface ScreenShareSource {
  readonly audio: ScreenShareTrack;
  readonly video: ScreenShareTrack;
  readonly isEnabled: Subscribable<boolean>;
  readonly isBroadcasting: Subscribable<boolean>;
  readonly enable: Effect.Effect<void>;
  readonly disable: Effect.Effect<void>;
  readonly toggleEnabled: Effect.Effect<void>;
  readonly startBroadcasting: Effect.Effect<void>;
  readonly stopBroadcasting: Effect.Effect<void>;
  readonly toggleBroadcasting: Effect.Effect<void>;
}

declare const ScreenShareSource: {
  readonly make: (
    options?: ScreenShareSourceOptions
  ) => Effect.Effect<ScreenShareSource, never, Scope.Scope | MediaDevices>;
};
```

### Building blocks

These are public for applications that do not use the default device
management.

```ts
/** DEV-01 to DEV-03. */
declare const devices: Stream.Stream<
  ReadonlyArray<MediaDeviceInfo>,
  never,
  MediaDevices
>;

/** Section 8 of 01. */
declare const resilientTrack: (options: {
  readonly kind: "audioinput" | "videoinput";
  readonly devicePriority?: Stream.Stream<ReadonlyArray<MediaDeviceInfo>>;
  readonly constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  readonly onDeviceFailure?: (device: MediaDeviceInfo) => Effect.Effect<void>;
}) => Stream.Stream<MediaStreamTrack, SourceError, MediaDevices>;

/** Section 10 of 01. */
declare const TrackSource: {
  readonly make: <E, R>(options: {
    readonly contentTrack: Stream.Stream<MediaStreamTrack, E, R>;
    readonly fallbackTrack: Stream.Stream<MediaStreamTrack>;
    readonly broadcasting?: boolean;
    readonly keepSourceAlive?: boolean;
    readonly transforms?: ReadonlyArray<TrackTransform>;
  }) => Effect.Effect<TrackSource, never, R | Scope.Scope>;
};

/** Section 11 of 01. */
declare const inaudibleAudioTrack: Stream.Stream<MediaStreamTrack>;
declare const blackVideoTrack: Stream.Stream<MediaStreamTrack>;
```

### Audio sink (section 13 of 01)

```ts
interface AudioSink {
  /** Plays each track of the stream while the scope is open. A new track replaces the old track (BUG-29). */
  readonly attach: <E, R>(
    track: Stream.Stream<MediaStreamTrack, E, R>
  ) => Effect.Effect<void, never, R | Scope.Scope>;
  readonly isSinkIdSupported: boolean;
  readonly setSinkId: (sinkId: string) => Effect.Effect<void, SinkError>;
  readonly availableDevices: Subscribable<ReadonlyArray<MediaDeviceInfo>>;
  /** `false` when the browser blocked `play()`. The application can then ask the user for a gesture. */
  readonly isPlaying: Subscribable<boolean>;
}

declare const AudioSink: {
  readonly make: (options: {
    readonly audioElement: HTMLAudioElement;
    readonly sinkId?: string;
  }) => Effect.Effect<AudioSink, never, Scope.Scope | MediaDevices>;
};
```

## 7. Logging and tracing

- All logs use `Effect.log*` with annotations (`sessionId`, `trackName`,
  `mid`). The application controls the level and the output with the standard
  Effect logger layers. There is no global `setLogLevel` in this API (Q-15).
- Spans: `realtime.session`, `realtime.push`, `realtime.pull`,
  `realtime.negotiate`, `realtime.acquire`.

## 8. Tests

- Unit tests use fake layers for `RealtimeApi`, `PeerConnections`,
  `MediaDevices`, and `DevicePreferences`, and `TestClock` for all timers.
- Each test name contains the behavior ID from
  [01](./01-current-behavior.md), for example `PUSH-10 publishes again after
a reconnect`.
- Browser tests (real WebRTC against the SFU) are a later decision.
