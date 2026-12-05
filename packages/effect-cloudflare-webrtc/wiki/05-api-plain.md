# 05 Plain API (proposal)

> **Historical design notes.** Device capture changed after these proposals.
> For `acquire`, `release`, and the current broadcast controls, see the
> [plain API](../../../README.md#muting-the-microphone-and-turning-off-the-camera)
> and [Effect API](../docs/effect-api.md#microphone-and-camera).

**Status: implemented (`src/client`, `src/react`, `src/server`). The exact
types are in the source files. The differences from this page are in
[06](./06-open-questions.md), "Changes in part 3". The usage and the
migration table are also in the [README](../../../README.md) of the repository.**

Entry points: `effect-cloudflare-webrtc/client`, `effect-cloudflare-webrtc/react`, `effect-cloudflare-webrtc/server`
(Q-01).

This API is for applications that do not use Effect. The caller does not
import `effect` and does not see an Effect type.

## 1. Design rules

1. **A thin layer.** This API contains no logic. Each function runs a
   function of the [Effect API](./04-api-effect.md) in an internal runtime
   (`ManagedRuntime`). The behavior tests are written against the Effect API.
2. **Do not go back to promises for values that change.** A promise of
   `TrackMetadata` was the first design, and it was a leaky abstraction. Each
   value that can change is a `Readable`.
3. **Promises only for one command.** `close()`, `setPreferredRid()`, and
   equivalent commands return a promise, because they complete one time.
4. **Lifetime is explicit.** `push()` and `pull()` return a handle with
   `close()`. Device hardware is lazy (section 4).

## 2. `Readable`

One small type replaces `Observable`.

```ts
interface Readable<T> {
  /** The current value. */
  get(): T;
  /**
   * Calls the listener immediately with the current value, then for each change.
   * Returns a function that stops the subscription.
   */
  subscribe(listener: (value: T) => void): () => void;
  /** RxJS interoperability: `rxjs.from(readable)` works (Q-19). */
  [Symbol.observable](): unknown;
}
```

Reasons:

- It always has a current value. The value type says when there is nothing:
  `Readable<MediaStreamTrack | undefined>`.
- It works with React `useSyncExternalStore(readable.subscribe, readable.get)`.
- It is the Svelte store contract.
- It needs no library.
- The value does not go through a buffer, so the latest value always wins.

Not a `Readable`: events that have no current value (transceivers, errors,
API history entries). They use `onX(listener): () => void`.

The alternatives that were rejected are in Q-03.

## 3. Client

```ts
import { createRealtimeClient } from "effect-cloudflare-webrtc/client";

const realtime = createRealtimeClient({
  prefix: "/realtime",
  logLevel: "warn"
});
```

```ts
interface RealtimeClientOptions {
  prefix?: string;
  apiExtraParams?: string | URLSearchParams;
  headers?: HeadersInit | (() => HeadersInit);
  iceServers?: RTCIceServer[];
  maxApiHistory?: number;
  credentials?: RequestCredentials;
  /** Default: "warn" (LOG-01). Overrides the global `setLogLevel()` for this client (Q-15). */
  logLevel?: "none" | "error" | "warn" | "info" | "debug";
  /** Replaces the default `console` output. */
  logger?: (entry: LogEntry) => void;
  /** Retry delays. Default: 250 ms, factor 2, maximum 10 s, no end. */
  retry?: {
    initialDelay?: number;
    factor?: number;
    maxDelay?: number;
    maxAttempts?: number;
  };
  /** Default: true. Set to false to remove the `traceparent` and `b3` request headers (Q-25). */
  tracePropagation?: boolean;
  /** Called when a request is redirected (API-05, Q-12). There is no `alert()` and no page reload. */
  onAuthRedirect?: () => void;
}

interface RealtimeClient {
  readonly sessionState: Readable<SessionState>;

  push(
    source: MediaStreamTrack | Readable<MediaStreamTrack | undefined>,
    options?: { sendEncodings?: RTCRtpEncodingParameters[]; trackName?: string }
  ): PushedTrack;

  pull(
    metadata: TrackMetadata | Readable<TrackMetadata | undefined>,
    options?: { preferredRid?: string }
  ): PulledTrack;

  onTransceiver(listener: (event: TransceiverEvent) => void): () => void;
  /** The samples of `stats` in the Effect API. `interval` is in milliseconds. */
  onStats(
    listener: (stats: ConnectionStats) => void,
    options?: { interval?: number }
  ): () => void;
  onApiEvent(listener: (entry: ApiHistoryEntry) => void): () => void;
  getApiHistory(): ApiHistoryEntry[];

  /** Closes all handles, the session, and the runtime. */
  dispose(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
```

`SessionState`, `PushState`, `PullState`, and the error objects are the same
tagged unions as in the Effect API. They are plain objects with a `_tag`
field. `PushState` and `PullState` have no type parameter here: a source
error is `unknown`.

### Push

```ts
interface PushedTrack {
  readonly trackName: string;
  readonly state: Readable<PushState>;
  /** `undefined` until the track is published, and during a reconnect. */
  readonly metadata: Readable<TrackMetadata | undefined>;
  setSendEncodings(encodings: RTCRtpEncodingParameters[]): Promise<void>;
  /** Stops the push and closes the track on the SFU. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
```

### Pull

```ts
interface PulledTrack {
  readonly state: Readable<PullState>;
  /** `undefined` until the track arrives, and during a re-pull. */
  readonly track: Readable<MediaStreamTrack | undefined>;
  /** Changes the simulcast layer (PULL-09). */
  setPreferredRid(rid: string): Promise<void>;
  /** Stops the pull and closes the track on the SFU. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
```

Because `pull` accepts a `Readable`, the metadata of a remote party can be a
`Readable` that the application updates from its WebSocket. A helper makes
one:

```ts
import { writable } from "effect-cloudflare-webrtc/client";

const remoteMic = writable<TrackMetadata | undefined>(undefined);
websocket.onmessage = (e) => remoteMic.set(JSON.parse(e.data).metadata);
const pulled = realtime.pull(remoteMic);
```

## 4. Media sources

The media factories are `createMicrophoneSource`, `createCameraSource`, `createScreenShareSource`,
`createAudioSink`. They do not need a `RealtimeClient` instance. They use one
shared internal runtime that is made at the first call.

```ts
interface TrackSource {
  readonly broadcastTrack: Readable<MediaStreamTrack | undefined>;
  readonly localMonitorTrack: Readable<MediaStreamTrack | undefined>;
  readonly isEnabled: Readable<boolean>;
  readonly isBroadcasting: Readable<boolean>;
  enable(): void;
  disable(): void;
  toggleEnabled(): void;
  startBroadcasting(): void;
  stopBroadcasting(): void;
  toggleBroadcasting(): void;
  onError(listener: (error: SourceError) => void): () => void;
  /** Returns a function that removes the transformation. */
  addTransform(transform: TrackTransform): () => void;
}

/**
 * Makes a new track from the content track. `signal` aborts when the
 * transformed track must be released: stop the work and free the resources.
 */
type TrackTransform = (
  track: MediaStreamTrack,
  context: { signal: AbortSignal }
) => MediaStreamTrack | Promise<MediaStreamTrack>;

interface DeviceSource extends TrackSource {
  readonly permissionState: Readable<PermissionState | "unknown">;
  readonly availableDevices: Readable<MediaDeviceInfo[]>;
  readonly activeDevice: Readable<MediaDeviceInfo | undefined>;
  setPreferredDevice(device: MediaDeviceInfo): void;
  onDeviceFailure(listener: (device: MediaDeviceInfo) => void): () => void;
  /** Releases the hardware and all internal resources. */
  dispose(): Promise<void>;
}
```

### Laziness

Today, the hardware is acquired only while `broadcastTrack$` or
`localMonitorTrack$` has a subscriber. The plain API keeps this rule:

- `broadcastTrack` and `localMonitorTrack` are **active while they have a
  subscriber**. A `push` handle that uses one is a subscriber.
- When a track `Readable` has no subscriber, `get()` returns `undefined` and
  the hardware is released (the camera light goes off).
- State values (`isBroadcasting`, `availableDevices`, `permissionState`) always have a
  value. `availableDevices` and `permissionState` read from the browser only while
  they have a subscriber.

## 5. Example

```ts
import {
  createRealtimeClient,
  createMicrophoneSource,
  createCameraSource,
  createAudioSink
} from "effect-cloudflare-webrtc/client";

const realtime = createRealtimeClient();
const mic = createMicrophoneSource();
const camera = createCameraSource();

micButton.onclick = () => mic.toggleBroadcasting();
mic.isBroadcasting.subscribe((on) => {
  micButton.innerText = on ? "mic is on" : "mic is off";
});
mic.onError(console.error);

const pushedMic = realtime.push(mic.broadcastTrack);
const pushedCamera = realtime.push(camera.broadcastTrack);

pushedMic.metadata.subscribe((metadata) => {
  if (metadata) websocket.send(JSON.stringify({ type: "mic", metadata }));
});

pushedMic.state.subscribe((state) => {
  if (state._tag === "Retrying") console.warn("mic push failed", state.error);
});

// On a different machine
const pulledCamera = realtime.pull(remoteCameraMetadata, {
  preferredRid: "h"
});
pulledCamera.track.subscribe((track) => {
  remoteVideo.srcObject = track ? new MediaStream([track]) : null;
});

const sink = createAudioSink({ audioElement });
const detach = sink.attach(realtime.pull(remoteMicMetadata).track);

// Later
await pushedCamera.close();
await realtime.dispose();
```

## 6. React

`effect-cloudflare-webrtc/react` replaces the three RxJS hooks (section 14 of 01).

```ts
/** The current value of a Readable. */
function useReadable<T>(readable: Readable<T>): T;

/** Pushes while the component is mounted. */
function usePushedTrack(
  realtime: RealtimeClient,
  source: MediaStreamTrack | Readable<MediaStreamTrack | undefined> | undefined,
  options?: { sendEncodings?: RTCRtpEncodingParameters[] }
): { metadata: TrackMetadata | undefined; state: PushState };

/** Pulls while the component is mounted. A new `metadata` value pulls again. */
function usePulledTrack(
  realtime: RealtimeClient,
  metadata: TrackMetadata | undefined,
  options?: { preferredRid?: string }
): { track: MediaStreamTrack | undefined; state: PullState };
```

```tsx
function RemoteVideo({ metadata }: { metadata: TrackMetadata }) {
  const realtime = useRealtime();
  const { track } = usePulledTrack(realtime, metadata, {
    preferredRid: "h"
  });
  return <Video track={track} />;
}
```

Notes:

- `useValueAsObservable` is not necessary. The hooks accept plain values and
  send changes to the handle (`setPreferredRid`, `setSendEncodings`).
- React Strict Mode mounts each component two times in development. A push
  that is closed and made again immediately must not cause two negotiations.
  The batching (NEG-02) can remove the first one if the close arrives before
  the batch is sent. This must be tested.

## 7. Server

`effect-cloudflare-webrtc/server` keeps `routeRealtimeRequest` as a plain function
(`Request` in, `Promise<Response>` out) with the corrections of BUG-31 to
BUG-33 (Q-16).

Changes that the caller can see:

- The session lock uses no cookie. The JWT is in the body of the
  `sessions/new` response, and the client sends it in a request header
  (Q-16a). The client does this automatically.
- A new option sets the JWT signing secret. The default is the SFU app token
  (Q-16b).
- `lockSessionToInitiator` defaults to `true` in all environments (Q-16c).
- A path after the prefix with an encoded `/` or `\`, a literal `\`, or a
  `.` or `..` segment gets `400` with `errorCode: "realtime_invalid_path"`.
  This applies with and without the lock (BUG-54).

## 8. Migration from the RxJS API

| RxJS API                                                               | Plain API                                                              |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `new PartyTracks(config)`                                              | `createRealtimeClient(config)`                                         |
| `partyTracks.push(track$)` + `subscribe`                               | `realtime.push(source).metadata.subscribe(...)`                        |
| `subscription.unsubscribe()`                                           | `handle.close()`                                                       |
| `partyTracks.pull(metadata$, {simulcast})`                             | `realtime.pull(metadata, {preferredRid}).track`                        |
| `preferredRid$`, `sendEncodings$`                                      | `handle.setPreferredRid()`, `handle.setSendEncodings()`                |
| `session$`, `peerConnection$`, `peerConnectionState$`, `sessionError$` | `realtime.sessionState`                                                |
| `transceiver$`                                                         | `realtime.onTransceiver(...)`                                          |
| `history`                                                              | `getApiHistory()`, `onApiEvent(...)`                                   |
| `mic.isBroadcasting$`                                                  | `mic.isBroadcasting`                                                   |
| `mic.error$`                                                           | `mic.onError(...)`                                                     |
| `addTransform` / `removeTransform`                                     | `const remove = addTransform(...)`                                     |
| `setLogLevel(level)`                                                   | `setLogLevel(level)` stays. Also `createRealtimeClient({ logLevel })`. |
| `useObservableAsValue(x$)`                                             | `useReadable(x)`                                                       |
| `of(value)`, `useValueAsObservable(value)`                             | Give the value directly.                                               |

Each `Readable` has `Symbol.observable`, so that `rxjs.from(readable)` works
for applications that keep RxJS (Q-19).
