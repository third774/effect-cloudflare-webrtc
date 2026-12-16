# The Effect API

The plain JavaScript client and server wrap the Effect 4 implementations.
Follow the [setup instructions](../../../README.md) for the SFU app and TURN key.

## Server

```ts
import { FetchHttpClient, HttpRouter } from "effect/http";
import { Realtime } from "effect-cloudflare-webrtc/effect/server";

const options = { appId: env.SFU_APP_ID, token: env.SFU_APP_TOKEN };
const RealtimeLive = Realtime.layer(options).pipe(
  HttpRouter.provideRequest(FetchHttpClient.layer)
);
```

The layer registers every method under `/realtime/*`. Set `prefix` on both
client and server to change the path. Add `turnServerAppId` and
`turnServerAppToken` for TURN. All [server options](../../../README.md#server)
apply except `fetch`. Supply an Effect `HttpClient` to select the transport.

With HttpApi, merge the route with your implemented API using
`Layer.mergeAll(ApiLive, RealtimeLive)`. The route lives outside the API
schema and OpenAPI document. Middleware on the API or its groups does
not protect this route. Apply shared router authentication or check
access in a custom handler before issuing sessions or TURN credentials.

For example, given an authorization effect that fails on denied access,
mount this route in place of the layer above.

```ts
import { Effect } from "effect";

const ProtectedRealtime = HttpRouter.add(
  "*",
  "/realtime/*",
  Effect.andThen(authorize, Realtime.handler(options))
).pipe(HttpRouter.provideRequest(FetchHttpClient.layer));
```

Map authorization failures to the appropriate HTTP response in your app.
For a Web Request outside the router, use
`Realtime.routeRealtimeRequest({ ...options, request })`. It returns an
Effect yielding a Web Response. Upstream HTTP error statuses pass through
as responses. Transport failures use the Effect error channel.

## Client

Import the client from `effect-cloudflare-webrtc/effect/client`.

## A first program

A single import gives you both the type and the constructor. For example,
`AudioSink.make(options)` creates an effect that yields an `AudioSink`.
The same convention applies to `TrackSource` and `ScreenShareSource`.
Import option types such as `AudioSinkOptions` directly from the same entry point.

```ts
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  AudioSink,
  MicrophoneSource,
  RealtimeClient
} from "effect-cloudflare-webrtc/effect/client";

const program = Effect.gen(function* () {
  const realtime = yield* RealtimeClient;
  const mic = yield* MicrophoneSource.make({ broadcasting: true });

  yield* mic.acquire;

  // Push. The track is published while the scope is open.
  const pushed = yield* realtime.push(mic.broadcastTrack);

  // Send the metadata to the other users, for example with a WebSocket.
  yield* pushed.metadata.pipe(
    Stream.runForEach((metadata) => sendToRoom({ type: "mic", metadata })),
    Effect.forkScoped
  );

  // Pull, on the computer of a different user. `remoteMic` is a stream of
  // the metadata that the other user sent.
  const pulled = yield* realtime.pull(remoteMic);
  const sink: AudioSink = yield* AudioSink.make({ audioElement });
  yield* sink.attach(pulled.track);

  yield* Effect.never;
});

program.pipe(
  Effect.scoped,
  Effect.provide(RealtimeClient.layerBrowser()),
  Effect.runFork
);
```

`sendToRoom`, `remoteMic` and `audioElement` are parts of your application.
The library does not send the metadata to the other users.

Interrupt the fiber to stop. The scope closes, and the push, the pull, the
microphone and the audio sink stop.

## Layers

`RealtimeClient.layerBrowser(options)` gives three services:

- `RealtimeClient`: the session, push, pull and statistics.
- `MediaDevices`: the devices and the media capture of the browser.
  `MediaSources.make`, `MicrophoneSource.make`, `CameraSource.make`, `ScreenShareSource.make` and `AudioSink.make` need it.
- `DevicePreferences`: the device that the user selected, in `localStorage`.
  `MediaSources.make`, `MicrophoneSource.make` and `CameraSource.make` need it.

The options are all optional:

| Option                   | Default         | What it does                                                                                                                                          |
| ------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prefix`                 | `"/realtime"`   | The path or the full URL of the server route.                                                                                                         |
| `credentials`            | `"same-origin"` | The `credentials` of `fetch`. Use `"include"` for a route on a different origin.                                                                      |
| `headers`                | none            | Headers for each request. A function is called for each request, for example for a token that changes.                                                |
| `apiExtraParams`         | none            | Added to the query string of each request.                                                                                                            |
| `iceServers`             | none            | Use these ICE servers, and do not request them from the route.                                                                                        |
| `tracePropagation`       | `true`          | Adds `traceparent` and `b3` headers to each request. Set it to `false` for a route on a different origin that does not allow them.                    |
| `sessionRetry`           | see below       | The retry policy when the session cannot be made or fails. A `Schedule` that gets the error as its input.                                             |
| `trackRetry`             | see below       | The retry policy of each push and each pull.                                                                                                          |
| `negotiationTimeout`     | 5 s             | The time limit of each API request (but not of a pull), of each SDP call of the browser, and of the wait for a stable signaling state.                |
| `pullTimeout`            | 15 s            | The time limit of a pull request. The SFU answers only when each track has media, or after about 8 s.                                                 |
| `iceDisconnectedTimeout` | 7 s             | How long the ICE connection can stay `disconnected` before the session is replaced.                                                                   |
| `sessionIdleTimeout`     | 5 s             | How long the session stays open after the last push, pull or server event listener ends.                                                              |
| `sessionStableAfter`     | 10 s            | How long a session must stay connected before the retry delay starts again from its first value.                                                      |
| `maxBatchSize`           | 32              | The maximum number of tracks in one request (1 to 64).                                                                                                |
| `maxApiHistory`          | 100             | How many API requests and responses `realtime.history` keeps.                                                                                         |
| `reserveVideoSection`    | Firefox: true   | After server-events opens, reserve a video section before other media. In Firefox, this prevents an SFU error when a video push follows a video pull. |

The default retry policy is `defaultRetrySchedule`: the first delay is
250 ms, each delay is two times the delay before it, the maximum delay is
10 s, and the retries do not stop. To stop after some attempts, give a
different schedule:

```ts
import * as Schedule from "effect/Schedule";
import {
  defaultRetrySchedule,
  RealtimeClient
} from "effect-cloudflare-webrtc/effect/client";

const layer = RealtimeClient.layerBrowser({
  // At most 5 retries.
  trackRetry: Schedule.max([defaultRetrySchedule, Schedule.recurs(5)])
});
```

When the retries of a push or a pull stop, its state becomes `Failed`. When
the retries of the session stop, the session state becomes `Failed`, and
each push and each pull fails with `SessionFailed`.

The session starts with the first push, pull or `serverEvents` subscription.
Each session, including a replacement, establishes `server-events` and sends
its answer to the SFU. It waits for a connected peer and an open channel
before any push or pull, even without subscribers. If the channel closes
unexpectedly, the client starts session recovery.

## SFU server events

Run `realtime.serverEvents` to start or keep a session without media. All
subscribers share one negotiated `server-events` channel per session. They
follow session replacements. Closing the scope below stops this listener.

```ts
yield *
  realtime.serverEvents.pipe(
    Stream.runForEach(({ data }) =>
      typeof data === "string" ? Effect.logDebug(data) : Effect.void
    ),
    Effect.forkScoped
  );
```

Cloudflare does not specify a payload schema. The stream delivers
`MessageEvent<unknown>` without decoding its data. A silent channel is normal.
There is no replay. Slow listeners can miss messages after 256 queued events.
The stream fails with `SessionError` if the SFU denies access or the session
exhausts its retries.

## Push

`realtime.push(source, options)` publishes a track while the scope is open.
Pass the source's `broadcastTrack` to `push` or `pushStream`. When it gives a new track, the
sender changes to the new track with `replaceTrack`. There is no new
negotiation, and other users do not pull again. The `broadcastTrack` of
`MicrophoneSource`, `CameraSource` and `ScreenShareSource` is such a stream.

```ts
const pushed =
  yield *
  realtime.push(camera.broadcastTrack, {
    trackName: "camera", // default: a random UUID
    sendEncodings: [
      { rid: "h", maxBitrate: 1_200_000 },
      { rid: "l", maxBitrate: 200_000, scaleResolutionDownBy: 4 }
    ]
  });
```

The handle has these parts:

- `trackName`: it does not change, also after a reconnect.
- `state`: the push state. See [States](#states).
- `metadata`: a `Stream` of the `TrackMetadata` each time the track is
  published, at the start and after each reconnect. Send each value to the
  users that pull the track.
- `setSendEncodings(encodings)`: applies new encodings to the sender. It
  fails with `SenderError` when the browser refuses them.

`realtime.push` does not fail. Its errors are in its state.

## Pull

`realtime.pull(metadata, options)` pulls a remote track while the scope is
open. `metadata` is one `TrackMetadata`, or a `Stream` of them. When the
stream gives different metadata, for example after the other user
reconnected, the track is pulled again.

```ts
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TrackMetadata } from "effect-cloudflare-webrtc/effect/client";

// Metadata from the network: check it before you use it.
const remoteCamera = messages.pipe(
  Stream.mapEffect((message) =>
    Schema.decodeUnknownEffect(TrackMetadata)(message.metadata)
  )
);

const pulled = yield * realtime.pull(remoteCamera, { preferredRid: "h" });

yield *
  pulled.track.pipe(
    Stream.runForEach((track) =>
      Effect.sync(() => {
        video.srcObject = new MediaStream([track]);
      })
    ),
    Effect.forkScoped
  );
```

The handle has these parts:

- `state`: the pull state. See [States](#states).
- `track`: a `Stream` of each new `MediaStreamTrack`: at the start, after a
  change of the metadata, and after a reconnect.
- `setPreferredRid(rid)`: changes the simulcast layer. No new track is made.

Two pulls of the same track share one transceiver. The track is closed when
the last pull closes. The simulcast layer belongs to the track: the first
pull gives the first value, and a `setPreferredRid` call on any of the pulls
changes it.

`realtime.pull` does not fail. Its errors are in its state.

## `pushStream` and `pullStream`

When a stream is better than a scope, use these functions:

```ts
import { pullStream, pushStream } from "effect-cloudflare-webrtc/effect/client";

// Pushes while the stream runs. Gives the metadata each time the track is published.
const micMetadata = pushStream(mic.broadcastTrack);

// Pulls while the stream runs. Gives each new track.
const remoteTracks = pullStream(remoteCamera, { preferredRid: "h" });
```

The streams need `RealtimeClient`. They fail when the state becomes `Failed`.
Each run is one more push or pull: they are not shared. Use `Stream.share`
to share one.

## States

`realtime.sessionState`, `pushed.state` and `pulled.state` are each a
`Subscribable`:

```ts
interface Subscribable<A> {
  readonly get: Effect.Effect<A>; // the current value
  readonly changes: Stream.Stream<A>; // the current value, then each change
}
```

A slow consumer of `changes` gets the newest value, and not the values
between. The states are tagged unions. Use them to show the user what
occurs:

```ts
yield *
  pushed.state.changes.pipe(
    Stream.runForEach((state) =>
      state._tag === "Retrying"
        ? Effect.logWarning("mic push failed", state.error)
        : Effect.void
    ),
    Effect.forkScoped
  );
```

| Session state  | Meaning                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| `Idle`         | No session is in use. There is no peer connection.                                                             |
| `Connecting`   | The client sets up the session, ICE and server-events (`attempt`).                                             |
| `Open`         | Setup completed. Check `connectionState` for later changes (`sessionId`, `peerConnection`, `connectionState`). |
| `Reconnecting` | The session failed (`error`). A new session is made after the retry delay.                                     |
| `Failed`       | The retries of the session stopped (`error`). No new session is made.                                          |

| Push state          | Meaning                                                                             |
| ------------------- | ----------------------------------------------------------------------------------- |
| `WaitingForTrack`   | The source has given no track.                                                      |
| `WaitingForSession` | The session is not open, for example during a reconnect.                            |
| `Negotiating`       | The request is in progress.                                                         |
| `WaitingForData`    | The SFU accepted the track. The track has sent no data yet.                         |
| `Published`         | Other users can pull the track. The state has the `metadata`.                       |
| `Retrying`          | The last attempt failed (`error`). The next one comes after the retry delay.        |
| `Failed`            | The source failed, the session failed, or the retries stopped. The track is closed. |

| Pull state           | Meaning                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `WaitingForMetadata` | The metadata stream has given no value.                                      |
| `WaitingForSession`  | The session is not open.                                                     |
| `Negotiating`        | The request is in progress.                                                  |
| `Live`               | The track plays. The state has the `track`.                                  |
| `Retrying`           | The last attempt failed (`error`). The next one comes after the retry delay. |
| `Failed`             | The metadata stream failed, the session failed, or the retries stopped.      |

A push stays in `WaitingForData` while its track sends no data. The fallback
audio track of the microphone sends no data before the first click or key
press of the user, because the browser does not start an audio context
earlier.

## Microphone and camera

Construct sources and subscribe freely before the user chooses to capture.
Run `media.acquire` in the button handler. When both devices are idle, it requests
them together and waits for usable tracks. Handle failure in that handler.
The browser decides how to present permission prompts.

```ts
import { Effect } from "effect";
import { MediaSources } from "effect-cloudflare-webrtc/effect/client";

const makeControls = Effect.gen(function* () {
  const media = yield* MediaSources.make({
    microphone: { constraints: { echoCancellation: true } },
    camera: { broadcasting: true }
  });

  // Run these effects from the corresponding buttons while the scope is open.
  return {
    setUpBoth: media.acquire,
    unmute: media.microphone.startBroadcasting,
    mute: media.microphone.stopBroadcasting,
    cameraOn: media.camera.startBroadcasting,
    cameraOff: media.camera.stopBroadcasting,
    releaseBoth: media.release
  };
});
```

For one device, run `media.microphone.acquire` or `media.camera.acquire` independently.
Standalone `MicrophoneSource.make` and `CameraSource.make` have the same lifecycle.
An explicit `release` stops capture and preserves the broadcast preference.
Each device accepts these options.

| Option          | Default                 | What it does                                                                |
| --------------- | ----------------------- | --------------------------------------------------------------------------- |
| `broadcasting`  | `false`                 | Send the captured track when acquired.                                      |
| `constraints`   | none                    | `MediaTrackConstraints`, but not `deviceId` and `groupId`.                  |
| `transforms`    | none                    | Functions that make a new track from the content track, for example a blur. |
| `fallbackTrack` | silence, or black video | The track that is sent while there is no content.                           |

The `broadcastTrack` changes between the content track and the fallback
track. Push it once, and mute with the broadcast:

- `startBroadcasting` and toggling on acquire the device if needed and wait for
  a usable track. Handle acquisition errors in the calling effect.
  `stopBroadcasting` and toggling off send the fallback. The microphone stays
  active. The camera stops immediately if `localMonitorTrack` has no subscribers.
  Otherwise, it stops when the last preview closes, unless broadcasting resumes.
- `isAcquiring` is true while waiting for the first usable track. `isAcquired`
  stays true for a muted microphone. `isBroadcasting` requires an active broadcast consumer.
- `localMonitorTrack`: the content track also while the broadcast is
  stopped, for a "you talk while you are muted" message.
- `errors`: a `Stream` of each `DevicesExhausted`, `MediaAccessError` and
  `TransformFailed`. An error also disables the source.
- `addTransform(transform)`: adds a transformation while the scope is open.

Subscriptions do not start the first capture. After automatic camera release,
the first new `localMonitorTrack` subscriber restarts capture if the browser
still reports `granted`. Only the preview receives live video. An explicit
`release` cancels this behavior. If permission is unknown, denied or requires
a prompt, use `acquire` to start capture. A push alone uses the fallback.

If one device is already active, `media.acquire` reuses it and requests only
the missing device. If a joint request fails, handle the error from
`media.acquire` and offer individual controls. The library does not automatically
repeat the prompt for each device.

For a device selector:

- `availableDevices`: the devices of this kind, as a `Subscribable`.
- `activeDevice`: the device identified by the captured track. If there is no match,
  this is the first device the source would try, or `undefined` if the list is empty.
  This can differ from the saved preference and does not indicate whether capture is active.
- `setPreferredDevice(device)`: use this device. `DevicePreferences` keeps
  the choice. When the device is not available, the other devices are
  tried. When it is available again, it is used.
- `permissionState`: `"granted"`, `"denied"`, `"prompt"` or `"unknown"`.
- `deviceFailures`: each device that gave a track that does not work. The
  next device is tried.

### How the source chooses an input

Each explicit selection moves that camera or microphone to the front of its
own history. If your first choice is missing, the source tries your other
choices in order. It then tries the browser selection or last working input
remembered by this source, followed by ordinary inputs in browser order.
Automatic choices stay local to the source. Only explicit choices update
the saved order.

The source matches the device ID within its kind. If the ID changes, a
nonempty label can identify the device only when exactly one input matches.
Older saved preferences still work. The library ignores unlabeled choices
and old failure records that have no expiry.

A failed input goes behind ordinary inputs for one minute. Another failure
before recovery doubles the delay, up to one day. The count resets a day
after the last cooldown ends. Selecting the input
or capturing successfully for a minute clears its penalty. The source checks
expiry when capture starts, so a timer alone cannot interrupt a call.
Inputs labeled “virtual” or “iPhone microphone” come last unless selected.
A failed input in this group stays last.

Inspect `device.priority.reason` on a `realtime.acquire` span to see why
the source tried that input. Values include `preferred`, `previously-selected`,
`local-fallback`, `default`, `recent-failure`,
`unlikely`, and `unknown` if the input disappeared.

### Migrating a custom preference service

The built-in layers handle migration automatically. An older saved choice
becomes the first history entry. Older records cannot tell whether the user
or browser chose that device.

Custom implementations of `DevicePreferences` must provide
`ranking(kind)`, a `Subscribable<DeviceRanking>` containing ordered `choices`
and `deprioritized` failures together. Each `DeviceFailure` includes a
failure count (`failures`) and a Unix timestamp in milliseconds (`retryAt`).
The `deprioritized(kind)` accessor also returns these records, including
expired entries retained for backoff. Implement `recovered(device, devices?)`
to clear the matching failure without changing the order. The optional
device list lets mutations resolve rotated IDs safely.

## Screen share

`ScreenShareSource.make(options)` gives a screen share with an `audio` and a
`video` track. Each one has its own `broadcastTrack` to push:

```ts
import { ScreenShareSource } from "effect-cloudflare-webrtc/effect/client";

const screenshare = yield * ScreenShareSource.make({ audio: true });
yield * realtime.push(screenshare.video.broadcastTrack);
yield * realtime.push(screenshare.audio.broadcastTrack);

// From a click: the browser shows its prompt.
yield * screenshare.startBroadcasting;
```

The source flags are on the screen share, not on each track:
`isEnabled`, `enable`, `disable`,
`toggleEnabled`. `isEnabled` becomes `false` when the user
stops the share in the browser, and when the user cancels the prompt.
`startBroadcasting`, `stopBroadcasting` and `toggleBroadcasting` are on the
screen share and on each track.

| Option            | Default                 | What it does                                                                 |
| ----------------- | ----------------------- | ---------------------------------------------------------------------------- |
| `enabled`         | `false`                 | Request the screen at the start.                                             |
| `keepSourceAlive` | `false`                 | Keep the screen share while the broadcast is stopped.                        |
| `audio`           | `true`                  | `false` requests no audio. An object gives `constraints` and `broadcasting`. |
| `video`           | `true`                  | An object gives `constraints` and `broadcasting`.                            |
| `fallbackTracks`  | silence and black video | `{ audio, video }`: the tracks that are sent while there is no content.      |

## Audio sink

`AudioSink.make({ audioElement, sinkId })` plays the attached tracks in one
`<audio>` element. Use one sink for the audio of all remote users:

```ts
import { AudioSink } from "effect-cloudflare-webrtc/effect/client";

const sink = yield * AudioSink.make({ audioElement });

// Plays the track while the scope of `attach` is open.
yield *
  Effect.scoped(Effect.andThen(sink.attach(pulled.track), Effect.never)).pipe(
    Effect.forkScoped
  );
```

- `attach(track)`: plays each track of the stream while the scope is open.
  A new track replaces the track before it.
- `setSinkId(id)`: selects the audio output device. It fails with
  `SinkError`.
- `isSinkIdSupported`: `false` in a browser that cannot select the output
  device, for example Safari.
- `availableDevices`: the audio output devices.
- `isPlaying`: `false` when the element does not play, for example because
  the browser blocked it. Then call `audioElement.play()` from a click.

## Connection statistics

`realtime.stats(options)` is a `Stream` of samples of the open session. The
default interval is 2 seconds. Each count and each rate is for the time since
the previous sample. The stream gives nothing while no session is open, and
it does not keep a session open.

```ts
import * as Stream from "effect/Stream";

yield *
  realtime.stats({ interval: "5 seconds" }).pipe(
    Stream.runForEach((stats) =>
      Effect.log(
        stats.transport?.roundTripTimeMillis,
        stats.sent,
        stats.received
      )
    ),
    Effect.forkScoped
  );
```

A sample has `transport` (the round trip time and the bitrate estimates of
the selected ICE candidate pair), `sent` (one entry for each pushed track,
with one entry for each simulcast layer) and `received` (one entry for each
pulled track). A value that the browser does not give is `null`.

## Errors

Each error is a `Schema.TaggedError`. Use `_tag`, or `Effect.catchTag` on an
effect that can fail.

| Error                       | When                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ApiTransportError`         | A request got no response. The result on the server is not known.                                                           |
| `ApiResponseError`          | The server sent an error: a status that is not 2xx, or an `errorCode` in the body.                                          |
| `ApiInvalidResponse`        | The response is successful, but its body is not the expected JSON.                                                          |
| `ApiAuthRedirect`           | The request was redirected. An expired Cloudflare Access login causes this.                                                 |
| `PeerConnectionFailed`      | The peer connection cannot be used any more (`reason`).                                                                     |
| `NegotiationOutcomeUnknown` | A negotiation step did not complete. The session is replaced.                                                               |
| `SessionFailed`             | The retries of the session stopped (`error`). A push or a pull that waits for a session cannot continue.                    |
| `TrackError`                | The SFU refused one track (`errorCode`).                                                                                    |
| `TransceiverNotFound`       | The SFU answered, but the peer connection has no transceiver for the track.                                                 |
| `SenderError`               | The browser refused `replaceTrack` or `setParameters`.                                                                      |
| `MediaAccessError`          | The browser refused `getUserMedia`, `getDisplayMedia` or `enumerateDevices` (`errorName`, for example `"NotAllowedError"`). |
| `DevicesExhausted`          | No device of the list gave a track that works.                                                                              |
| `TransformFailed`           | A transformation of a content track failed.                                                                                 |
| `SinkError`                 | The audio output device was not selected (`reason`: `"not-supported"` or `"rejected"`).                                     |

Where they occur:

| Place                                  | Error type                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| Session state `Reconnecting`, `Failed` | `SessionError`: `ApiError`, `PeerConnectionFailed`, `NegotiationOutcomeUnknown` |
| Push state `Retrying`                  | `PushError`: `ApiError`, `NegotiationOutcomeUnknown`, `TrackError`              |
| Push state `Failed`                    | The error of the source, `PushError` or `SessionFailed`                         |
| Pull state `Retrying`                  | `PullError`: `PushError` and `TransceiverNotFound`                              |
| Pull state `Failed`                    | The error of the metadata stream, `PullError` or `SessionFailed`                |
| `errors` of a mic or a camera          | `SourceError` (`DevicesExhausted`, `MediaAccessError`) or `TransformFailed`     |
| `errors` of a screen share track       | `MediaAccessError` or `TransformFailed`                                         |
| `setSendEncodings`                     | `SenderError`                                                                   |
| `setPreferredRid`                      | `ApiError` or `TrackError`                                                      |
| `setSinkId`                            | `SinkError`                                                                     |

`ApiError` is `ApiTransportError`, `ApiResponseError`, `ApiInvalidResponse`
or `ApiAuthRedirect`.

## Other parts

- `realtime.transceivers`: a `Stream` of each transceiver that a push adds or
  that a pull finds. A new run does not get the transceivers from before.
- `realtime.history` and `realtime.apiEvents`: the last API requests and
  responses, and each one when it occurs. Use them to debug.
- `TrackSource.make({ contentTrack, fallbackTrack })`: the mute behavior
  of `MicrophoneSource` for your own source, for example a canvas.
- `resilientTrack({ kind })`: a stream of tracks of a device that tries the
  next device when a track does not work. `MicrophoneSource` and `CameraSource` use it.
- `inaudibleAudioTrack` and `blackVideoTrack`: the default fallback tracks.
- `devices`: the device list of `MediaDevices` as a `Stream`.

The library logs with `Effect.log*`, with the annotations `sessionId`,
`trackName` and `mid`. Set the level and the output with the logger of your
application. The spans are `realtime.session`, `realtime.push`,
`realtime.pull`, `realtime.negotiate` and `realtime.acquire`. Add a tracer
layer to export them.

## Replace the services in tests

`RealtimeClient.layerBrowser` is made from layers that you can replace:

| Service             | Browser layer                         | Replacement                                                                        |
| ------------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| `RealtimeApi`       | `RealtimeApi.layer(config)`           | A fake that answers like the SFU, or `RealtimeApi.layer` with a fake `HttpClient`. |
| `PeerConnections`   | `PeerConnections.layerBrowser`        | A fake that makes fake peer connections.                                           |
| `MediaDevices`      | `MediaDevices.layerBrowser`           | `MediaDevices.layerBackend(backend)` with fake devices, tracks and streams.        |
| `DevicePreferences` | `DevicePreferences.layerLocalStorage` | `DevicePreferences.layerMemory`, or `DevicePreferences.layerStorage(storage)`.     |

`RealtimeClient.layer(config)` needs only `RealtimeApi` and `PeerConnections`:

```ts
import {
  DevicePreferences,
  MediaDevices,
  PeerConnections,
  RealtimeClient,
  RealtimeApi
} from "effect-cloudflare-webrtc/effect/client";

const testLayer = Layer.mergeAll(
  RealtimeClient.layer({ iceServers: [] }).pipe(
    Layer.provide(Layer.succeed(RealtimeApi, fakeApi)),
    Layer.provide(Layer.succeed(PeerConnections, fakePeerConnections))
  ),
  MediaDevices.layerBackend(fakeBackend),
  DevicePreferences.layerMemory
);
```

The timers use the `Clock` of Effect, so `TestClock` controls the retry
delays and the time limits. The library does not export its own fakes.

## The design

[`wiki/04-api-effect.md`](../wiki/04-api-effect.md) is the design record of
this API: the design rules, and why the API has this shape.
