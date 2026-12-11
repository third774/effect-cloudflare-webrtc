# 06 Decisions and open questions

## Still open

No question needs a decision now.

### Safari and iOS (spike S-1)

The manual test of the user gesture in real Safari on macOS and on iOS was
not done. Decided on 2026-12-02: assume that it works, as it does in
Playwright WebKit. If Safari refuses a call, find a workaround then. Two are
known: the microtask scheduler (Q-22, already decided), and a direct call of
the browser API in the click handler by the plain API.

### Q-11 ICE restart

Decided: the first version keeps the full rebuild (SESS-10).

S-4: the SFU documentation does not describe an ICE restart. It describes
only the replacement of the connection. This was not tested on a live SFU.
The question stays closed unless the Realtime team says that an ICE restart
is supported.

### Spike S-5

Not tested on a live SFU. The design change of
[07](./07-spike-results.md) (add the transceiver inside the negotiation
task) removes the question.

### Q-20 Source status

Decided: the two flags `isEnabled` and `isBroadcasting` stay. They show
a real difference in use: a mic mute stops the broadcast but keeps the source
(for "talking while muted"), and a camera "off" must release the source so
that the camera light goes off (BC-09).

Deferred: a read-only source status beside the flags, for example
`sourceState: Disabled | Idle | Acquiring | Acquired | Failed`, for a
"acquiring the camera" message. It can be added later without a breaking
change.

## Changes during implementation

Found in phases 0 to 7 (2026-12-02). Each one is in the code and in
[04](./04-api-effect.md). They are small changes to the sketches, not to a
decision. Tell me if one must be different.

| Change                                                                                                                                                                                                                                        | Reason                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SessionState` has a `Failed` state.                                                                                                                                                                                                          | A `sessionRetry` policy can end. The default has no end.                                                           |
| A new error `ApiInvalidResponse`.                                                                                                                                                                                                             | A 2xx response with a body that is not valid has an unknown outcome. A status that is not 2xx has a known outcome. |
| `NegotiationError` and `SignalingTimeout` do not exist. Their cases are `NegotiationOutcomeUnknown`.                                                                                                                                          | A rejected SDP call and a signaling state that is not stable both leave the session in an unknown state.           |
| `TransceiverNotFound` replaces `TransceiverTimeout`.                                                                                                                                                                                          | The transceiver is read after the offer is applied. There is no wait.                                              |
| A new error `SenderError`. `setSendEncodings` fails with it.                                                                                                                                                                                  | `setParameters` is not part of a negotiation.                                                                      |
| `setPreferredRid` fails with `ApiError` or `TrackError`.                                                                                                                                                                                      | The SFU reports `update_track_error` for one track.                                                                |
| New option `sessionStableAfter` (10 s). (`dataSentTimeout` was removed at checkpoint A.)                                                                                                                                                      | BUG-07 needs a rule for "the session was good". BUG-13 needs a time limit.                                         |
| After a session that was connected for `sessionStableAfter` ends, the new session is made with no delay. Today the delay is 250 ms.                                                                                                           | The retry policy starts again, and the first attempt of a policy has no delay.                                     |
| `credentials` is an option of `RealtimeClient.layerBrowser`, not of `RealtimeConfig`.                                                                                                                                                         | It is an option of `fetch`, not of `HttpClient`.                                                                   |
| A relative `prefix` works only in a browser.                                                                                                                                                                                                  | `HttpClient` needs a full URL where there is no page location.                                                     |
| A close that the SFU refuses is tried again 5 times, then a warning is written to the log. `close_track_error` is not a refusal: the track is closed, and the close completes (BUG-44). A close with no response replaces the session (Q-24). | The transceiver is stopped locally in all cases, and the SFU removes a track that gets no packets for 30 s.        |
| Two pulls of one track share one simulcast layer.                                                                                                                                                                                             | They share one transceiver (BUG-19).                                                                               |
| The peer dependency is `effect@^4.2.0`.                                                                                                                                                                                                       | `effect@4.2.0` is the `latest` tag now, and `@effect/vitest@4.2.0` needs it.                                       |

### Changes in phases 8 to 14

Found on 2026-12-02. Tell me if one must be different.

| Change                                                                                                                                                                                        | Reason                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resilientTrack` is not shared. `TrackSource` acquires the content one time for all its consumers (ACQ-12).                                                                                   | A handle with a state is simpler than a shared stream. To share a `resilientTrack` stream, use `Stream.share`.                                                                                        |
| `resilientTrack` has the option `onUnconstrainedDeviceSelection`.                                                                                                                             | An application that does not use `MicrophoneSource` or `CameraSource` needs it for PREF-09.                                                                                                           |
| A device list change is examined after 50 ms with no more changes.                                                                                                                            | Device changes come in groups. It also prevents a second request immediately after the first permission (ACQ-11).                                                                                     |
| In one round of attempts, a device is tried one time, also when the list changes in the round.                                                                                                | A failure changes the list (PREF-03). Without this rule, the devices before it are tried again (BUG-30).                                                                                              |
| A `mute` event of the active track acquires the same device again. If the new track is also muted, the device fails and the next device is tried.                                             | This is Q-13 in detail. **Risk:** a phone call on iOS mutes all microphones, so the microphone source ends with `DevicesExhausted` and is disabled. Examine this at checkpoint B.                     |
| Input priority and failure expiry                                                                                                                                                             | Resolved in the [input selection guide](../docs/effect-api.md#how-the-source-chooses-an-input).                                                                                                       |
| `DevicePreferences` keeps the ID, kind and label. Older records can match by a unique label.                                                                                                  | PREF-02.                                                                                                                                                                                              |
| `TrackTransform` is `(track) => Effect<MediaStreamTrack, unknown, Scope>`. A failure gives `TransformFailed` in `errors` and disables the source.                                             | Sending the track with no transformation (for example no background blur) is not safe.                                                                                                                |
| `TrackSource<E>.errors` has the error type of the content stream. `removeTransform` does not exist: close the scope of `addTransform`.                                                        | The sketch.                                                                                                                                                                                           |
| The monitor track gives no track while the source is enabled and the content is not acquired yet.                                                                                             | The fallback is not made only for this short time.                                                                                                                                                    |
| `disable` of a screen share stops the broadcast of the two tracks.                                                                                                                            | Today the track that did not end keeps its request, and starts again with `enable`.                                                                                                                   |
| `MicrophoneSource.make`, `CameraSource.make` have the option `fallbackTrack`. `ScreenShareSource.make` has `fallbackTracks`.                                                                  | Tests need it, and an application can use its own track.                                                                                                                                              |
| `DeviceSource.devices` is `[]` and `permissionState` is `"unknown"` until the browser answers.                                                                                                | A `Subscribable` always has a value. The device list for the acquisition waits for the real list (BUG-23).                                                                                            |
| `AudioSink.make` accepts each object with `srcObject`, `play`, and the event methods. `setSinkId` fails with `SinkError` (`not-supported` or `rejected`). There is no warning in the console. | Rule 4 of [04](./04-api-effect.md).                                                                                                                                                                   |
| `AudioSink.isPlaying` follows the `playing` and `pause` events of the element.                                                                                                                | The application can call `play()` from a user gesture, and the value becomes true.                                                                                                                    |
| `RealtimeClient.layerBrowser` also gives `MediaDevices` and `DevicePreferences`.                                                                                                              | The sketch.                                                                                                                                                                                           |
| New implementation rule: no `Stream.changes` and no `Equal.equals` on a value that can contain a browser object.                                                                              | `Stream.changes` compares by structure. With a real `MediaStreamTrack` this did not end, and the page stopped. Found with the fixture in Chromium. A test with a track that cannot be read guards it. |

### Changes at checkpoint A

Found on 2026-12-02 with a real SFU. The details are in
[07](./07-spike-results.md), "Checkpoint A".

| Change                                                                                                                                                                   | Reason                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The last transceiver of a session is not stopped when its track is closed. It becomes `inactive` with no track, and the track is closed with `force: true` and no offer. | A browser cannot make an offer with no active media section, and the transport of the session ends with its last media section.                                                    |
| `NoDataSent` and the option `dataSentTimeout` do not exist. A new push state `WaitingForData` has the transceiver and no time limit.                                     | A track of an audio context sends no data before the first user gesture. To close and push such a track again does not help. BUG-13 is corrected because the state is now visible. |

### Changes found in the app

| Change                                                                                                                                                                    | Reason                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The first transceiver of a session is not stopped when its track is closed. It becomes `inactive` with no track, and the track is closed with `force: true` and no offer. | The first media section has the BUNDLE tag. A browser removes the transport of the session when it is stopped (BUG-59). |

### Changes in part 3 (plain API, React, server)

Found on 2026-12-02. Tell me if one must be different.

| Change                                                                                                                                                                                                                             | Reason                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The plain `PushState` and `PullState` have one more state, `Closed`.                                                                                                                                                               | After `close()`, the `Readable` must have a value that is correct.                                                                                            |
| A state value of a media source (`isBroadcasting`, `availableDevices`, `permissionState`, ...) follows the browser from the first use of the source (a subscriber or a command), not only while that value has a subscriber.       | `get()` with no subscriber must be correct. `createMicrophoneSource()` itself reads nothing from the browser (DEV-03).                                        |
| `broadcastTrack` and `localMonitorTrack` are `undefined` with no subscriber, as in the proposal.                                                                                                                                   | The hardware is released.                                                                                                                                     |
| A command of a media source (`startBroadcasting()`, ...) runs synchronously after the source is made.                                                                                                                              | The browser must see the user gesture, for example for the screen share prompt.                                                                               |
| `availableDevices` is `Readable<ReadonlyArray<MediaDeviceInfo>>`.                                                                                                                                                                  | The list must not be changed by the application.                                                                                                              |
| `DeviceSource.onDeviceFailure` and `AudioSink.dispose()` and `ScreenShareSource.dispose()` exist. `AudioSink.attach` returns a function that removes the track.                                                                    | The proposal did not give the full shape.                                                                                                                     |
| The types of the plain API are written as plain interfaces (`src/client/types.ts`).                                                                                                                                                | The caller sees no Effect type. A test page compiles the two against each other.                                                                              |
| `onAuthRedirect` is called for each redirected request.                                                                                                                                                                            | Q-12.                                                                                                                                                         |
| `retry.maxAttempts` is the number of attempts after the first.                                                                                                                                                                     | The Effect `Schedule.recurs`.                                                                                                                                 |
| The plain API does not have `devices`, `resilientTrack`, and `TrackSource.make`. They are only in the Effect API.                                                                                                                  | No request for them. `fixtures/video-echo` used `devices$` and `resilientTrack$`; the new fixture uses `createCameraSource()` and `createMicrophoneSource()`. |
| `usePushedTrack` and `usePulledTrack` give the first state (`WaitingForTrack`, `WaitingForMetadata`) before the component is mounted.                                                                                              | The handle is made in an effect.                                                                                                                              |
| Server: the session token is a JWT (HS256) made with Web Crypto. `jose` and `cookie` are not dependencies. The header is `X-RealtimeClient-Session-Token`, and the body field is `sessionToken`.                                   | Q-16a. No dependency is necessary for one algorithm.                                                                                                          |
| Server: the token expires after `sessionTokenTTL` (default 24 hours). The server answers 401 with `errorCode: "realtime_session_token_invalid"`, and the client then makes a new session.                                          | BUG-32. A call that is longer than the limit continues on a new session.                                                                                      |
| Server: the option for the signing secret is `sessionTokenSecret`.                                                                                                                                                                 | Q-16b.                                                                                                                                                        |
| Server: with the lock on, a path that is not `sessions/new`, `sessions/{id}/...`, or `generate-ice-servers` gets 403.                                                                                                              | Today such a request gets 401, because it has no cookie. The browser must not reach other parts of the API with the app token.                                |
| Server: only `Content-Type`, `Accept`, and the headers of `forwardHeaders` go to the Realtime API. The trace headers of the client (Q-25) are not sent on, if they are not in `forwardHeaders`.                                    | BUG-31.                                                                                                                                                       |
| Server: the request body is read completely before it is sent. A prefix must match a full path part (`/realtimefoo` is not under `/realtime`). The option `fetch` replaces the global `fetch`.                                     | BUG-31, and tests.                                                                                                                                            |
| The fixtures are new directories: `fixtures/partytracks-next` (plain API), `fixtures/video-echo-next` (React hooks), `fixtures/partytracks-effect` (Effect API). `fixtures/partytracks` and `fixtures/video-echo` are not changed. | The current package and its fixtures stay as they are until the replacement.                                                                                  |

## Decisions

The decisions below were made on 2026-12-01, unless a date is given.

### API shape

| ID   | Decision                                                                                                                                                                                                                                           |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-01 | Entry points: `partytracks/effect/client` (Effect API), with `partytracks/effect/server` reserved. `partytracks/client`, `partytracks/react`, `partytracks/server` are the plain API. The package name during development is `partytracks-effect`. |
| Q-02 | In the Effect API, `push` and `pull` return a handle in a `Scope` with a state union. `pushStream` and `pullStream` helpers give the same shape as the RxJS API.                                                                                   |
| Q-03 | The plain API uses `Readable<T>` (`get` + `subscribe`), written in the package. `Atom`, `EventTarget`, and `AsyncIterable` were rejected.                                                                                                          |
| Q-04 | React hooks for the plain API only (`useReadable`, `usePushedTrack`, `usePulledTrack`). No hooks for the Effect API.                                                                                                                               |
| Q-07 | `sendEncodings` and `preferredRid` are a static first value. Later changes use `setSendEncodings()` and `setPreferredRid()` on the handle. The methods return their error.                                                                         |
| Q-10 | A transformation is one track in, one track out, with cleanup. Effect API: `(track) => Effect<MediaStreamTrack, E, Scope>`. Plain API: `(track, {signal}) => MediaStreamTrack \| Promise<MediaStreamTrack>`.                                       |
| Q-21 | `TrackMetadata` is strict: `{sessionId: string; trackName: string; location: "remote"}`. A `Schema` is exported so that applications can validate metadata from the network.                                                                       |

### Behavior

| ID   | Decision                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-05 | The session is lazy and reference counted, as today. After the last push or pull closes, the session waits some seconds (default 5 s) before it closes.                                                                                                                                                                                                                                                 |
| Q-08 | The default is "retry forever with backoff" for a transient error. The state shows `Retrying` with the error. The caller can supply a schedule that ends, and then the state becomes `Failed`. An error whose action in the table below is "No retry" gives `Failed` at once, also with the default schedule (BUG-35). Decided on 2026-12-02: the action for each SFU error code is in the table below. |
| Q-09 | A custom source that completes: the push stays active with the last track. A custom source that fails: the track is closed and the state is `Failed`. Same as today.                                                                                                                                                                                                                                    |
| Q-12 | A redirect response gives `ApiAuthRedirect`. The plain API calls `onAuthRedirect` if it is given. There is no `alert()` and no page reload. With no handler: log an error and continue the retry.                                                                                                                                                                                                       |
| Q-13 | When the device list changes and the first device of the new list is the active device with a healthy track, nothing is done. The health check also runs on the `mute` event of the active track.                                                                                                                                                                                                       |
| Q-14 | The random track failure flag is removed. Tests use a fake `MediaDevices` layer.                                                                                                                                                                                                                                                                                                                        |
| Q-15 | Effect API: `Effect.log*`, controlled by the application. Plain API: `logLevel` and `logger` options on `createRealtimeClient`, and a global `setLogLevel()` as the default level for the source functions.                                                                                                                                                                                             |
| Q-22 | Decided on 2026-12-02: `effect-cloudflare-webrtc` runs the fibers that it starts with a microtask scheduler (`Scheduler.MixedScheduler("sync")`), not with the default timer scheduler of Effect. A hidden tab is measured during implementation.                                                                                                                                                       |
| Q-24 | Decided on 2026-12-02: when the outcome of a negotiation request is unknown (network error, timeout, a response that cannot be decoded), the session is replaced. The request is not repeated on the same session. This applies to `tracks/new` with SDP, `/renegotiate`, and a negotiated close.                                                                                                       |

#### Q-08 Action for each SFU error

From the SFU documentation
([error codes](https://developers.cloudflare.com/realtime/sfu/observability/error-codes/)),
not from real responses. Change the table when real responses show a
different behavior.

| Error                                                                                                                          | Action                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `unauthorized`, `not_found` (the app), `decoding_error`, `invalid_params`, `payload_too_large`                                 | No retry. The state is `Failed`. The request or the configuration is wrong.                   |
| `401` from the proxy route (`realtime_session_token_invalid`)                                                                  | Replace the session. The usual cause is an expired token, and a new session gets a new token. |
| `not_found_track_error`, `empty_track_error`                                                                                   | Retry the item with backoff. The publisher is not ready.                                      |
| `retryable_transient_error`, `temporarily_unavailable_error`, `transport_unavailable_error`, `backend_error`, `internal_error` | Retry the item with backoff.                                                                  |
| `session_error` with HTTP `425`                                                                                                | Wait, then retry on the same session.                                                         |
| `session_error` with HTTP `410`, `invalid_session_description`                                                                 | Replace the session.                                                                          |
| `update_track_error`                                                                                                           | `setPreferredRid` fails with the error. No retry.                                             |
| `close_track_error`                                                                                                            | The track is closed. No error.                                                                |
| A code that is not in this table                                                                                               | Retry the item with backoff.                                                                  |
| No response (network error, timeout)                                                                                           | See Q-24.                                                                                     |

### Packaging

| ID   | Decision                                                                                                                                                                                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-06 | `effect` is a `peerDependency`. Decided on 2026-12-02: the target is `effect@^4`.                                                                                                                                          |
| Q-17 | The `RealtimeApi` service uses Effect's `HttpClient`. The application can supply its own `HttpClient` layer.                                                                                                               |
| Q-18 | `Schema` decodes each SFU response and defines the errors (`Schema.TaggedError`). Spike S-3 only measures the bundle size.                                                                                                 |
| Q-19 | Each `Readable` has `Symbol.observable`, so that `rxjs.from(readable)` works. There is no RxJS dependency.                                                                                                                 |
| Q-23 | Decided on 2026-12-02: the bundle size is accepted (57.5 kB gzip for the representative client of spike S-3, against 16.4 kB today). `Schema` and `HttpClient` stay. Each source file uses deep imports (`effect/Effect`). |
| Q-25 | Decided on 2026-12-02: the trace headers of `HttpClient` (`traceparent`, `b3`) keep the default of Effect, which is on. An option turns them off.                                                                          |

### Server

| ID    | Decision                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-16  | `routeRealtimeRequest` stays a plain function (`Request` in, `Promise<Response>` out). BUG-31 to BUG-33 are corrected. There is no Effect version in the first version.                                                                                                                                                                                                      |
| Q-16a | The session lock uses no cookie. The server adds the JWT to the JSON body of the `sessions/new` response. The client keeps it in memory and sends it in a request header on each later request of that session. The server verifies the header and removes it before it forwards the request. This removes the cookie growth (BUG-32) and the cross-origin problem (BUG-05). |
| Q-16b | A new option sets the JWT signing secret. The default is the SFU app token.                                                                                                                                                                                                                                                                                                  |
| Q-16c | `lockSessionToInitiator` defaults to `true` in all environments. It does not read `process.env` (BUG-33).                                                                                                                                                                                                                                                                    |

Details of Q-16a to decide during implementation:

- The name of the body field (for example `sessionToken`) and of the header
  (for example `X-RealtimeClient-Session-Token`). `Authorization` is not used,
  because an application can use it for its own authentication.
- With a cross-origin `prefix`, the CORS configuration of the application
  must permit the header.
- The token is readable by page script. The `HttpOnly` cookie prevented that.
  This was accepted.
