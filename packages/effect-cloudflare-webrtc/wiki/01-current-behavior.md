# 01 Current behavior

This page lists what the RxJS implementation does today. The source is
`packages/partytracks/src` at commit `f0a2e97`.

The **Carry** column gives the proposed decision for the new version:

- **Keep**: the new version does the same.
- **Fix**: the intent is kept, but the behavior has a defect. See the
  `BUG-nn` entry in [02 Known issues](./02-known-issues.md).
- **Change**: the behavior changes on purpose. See the decision in
  [06 Decisions and open questions](./06-open-questions.md).
- **Replace**: a different API does the same job.
- **Remove**: the new version does not have this behavior.

The **Status** column gives the progress of the new version. **Done** means
that the behavior is implemented in the Effect API and has a test with its ID
in the name (`src/tests`). The fallback tracks (FB) are only browser API
calls, so their tests run in real browsers (`browser/`, `npm run
check:browser`). BC-05 has no unit test: the live test of checkpoint A
examines it. The plain API comes later
([08](./08-implementation-plan.md)).

## 1. Session and peer connection

Source: `client/PartyTracks.ts`, `makePeerConnectionSessionCombo` (line 745)
and the constructor (line 112).

| ID      | Behavior                                                                                                                                                                                  | Carry         | Status |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------ |
| SESS-01 | A session is one `RTCPeerConnection` and one SFU `sessionId`. They are made together and replaced together.                                                                               | Keep          | Done   |
| SESS-02 | The session is lazy. Nothing is requested until the first subscriber of `session$`, `push`, or `pull`.                                                                                    | Keep (Q-05)   | Done   |
| SESS-03 | The session is shared and reference counted (`shareReplay`, `refCount: true`). When the last subscriber goes away, the peer connection is closed. A later subscriber makes a new session. | Change (Q-05) | Done   |
| SESS-04 | To make a session, two requests run in parallel: `POST {prefix}/sessions/new?{params}` and `GET {prefix}/generate-ice-servers`. The second is skipped when `config.iceServers` is given.  | Fix (BUG-04)  | Done   |
| SESS-05 | The peer connection is made with `bundlePolicy: "max-bundle"` and the ICE servers.                                                                                                        | Keep          | Done   |
| SESS-06 | The session is emitted immediately after the peer connection is constructed. It does not wait for the connection to be connected.                                                         | Keep          | Done   |
| SESS-07 | Reconnect trigger: `connectionState` is `failed` or `closed`.                                                                                                                             | Keep          | Done   |
| SESS-08 | Reconnect trigger: `iceConnectionState` is `failed` or `closed`.                                                                                                                          | Keep          | Done   |
| SESS-09 | Reconnect trigger: `iceConnectionState` stays `disconnected` for 7 seconds. Each ICE state change cancels the timer. There is only one timer at a time.                                   | Keep          | Done   |
| SESS-10 | A reconnect is a full rebuild: new `sessionId`, new ICE server credentials, new peer connection. The old peer connection is closed. There is no ICE restart.                              | Keep (Q-11)   | Done   |
| SESS-11 | Session creation and reconnect retry forever. Delay: 250 ms, multiplied by 1.1 for each attempt, maximum 10 s. The attempt counter resets when a session is emitted.                      | Fix (BUG-07)  | Done   |
| SESS-12 | `peerConnection$` emits the current peer connection.                                                                                                                                      | Keep          | Done   |
| SESS-13 | `peerConnectionState$` emits `connectionState` on each `connectionstatechange` event of the current peer connection.                                                                      | Fix (BUG-08)  | Done   |
| SESS-14 | `sessionError$` is intended to emit session error messages.                                                                                                                               | Fix (BUG-06)  | Done   |
| SESS-15 | `transceiver$` emits each transceiver that is added (push) or resolved (pull). Applications use it for stats and for encoded transforms.                                                  | Fix (BUG-09)  | Done   |

## 2. API requests

Source: `client/PartyTracks.ts`, `#fetchWithRecordedHistory` (line 173),
`client/History.ts`.

| ID     | Behavior                                                                                                                                                        | Carry                | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------ |
| API-01 | `config.prefix` (default `/partytracks`) is the base of each request. It can be a path or a full URL of a different origin.                                     | Fix (BUG-05)         | Done   |
| API-02 | `config.apiExtraParams` is a query string that is added to each request.                                                                                        | Fix (BUG-04)         | Done   |
| API-03 | `config.headers` are appended to the headers of each request.                                                                                                   | Fix (BUG-04)         | Done   |
| API-04 | Each request uses `redirect: "manual"`.                                                                                                                         | Keep                 | Done   |
| API-05 | When the response status is `0` (a redirect, for example an expired Cloudflare Access session), the library calls `alert()` and then `location.reload()`.       | Change (Q-12)        | Done   |
| API-06 | Each request and each response body is recorded in `partyTracks.history`. The history keeps the last `maxApiHistory` entries and dispatches a `logentry` event. | Fix (BUG-01, BUG-02) | Done   |
| API-07 | The response body is always parsed as JSON.                                                                                                                     | Fix (BUG-03)         | Done   |

Endpoints that the client uses:

| Method | Path                           | Use                                                |
| ------ | ------------------------------ | -------------------------------------------------- |
| `POST` | `/sessions/new`                | Make a session.                                    |
| `GET`  | `/generate-ice-servers`        | Get ICE servers (partytracks server route).        |
| `POST` | `/sessions/{id}/tracks/new`    | Push tracks (with an offer) or pull tracks.        |
| `PUT`  | `/sessions/{id}/renegotiate`   | Send the answer after a pull.                      |
| `PUT`  | `/sessions/{id}/tracks/update` | Change `simulcast.preferredRid` of a pulled track. |
| `PUT`  | `/sessions/{id}/tracks/close`  | Close tracks (with an offer).                      |

## 3. Negotiation infrastructure

Source: `client/Peer.utils.ts`, `client/PartyTracks.ts`.

| ID     | Behavior                                                                                                                                                                                     | Carry               | Status |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------ |
| NEG-01 | All negotiations (push, pull, close) of one `PartyTracks` instance run one at a time, in FIFO order (`FIFOScheduler`). A failed task does not stop the queue.                                | Keep                | Done   |
| NEG-02 | Push requests that are made in the same event loop turn are sent as one request (`BulkRequestDispatcher`, dispatch in a `setTimeout(0)`). The same applies to pull and to close, separately. | Keep                | Done   |
| NEG-03 | The maximum batch size is 32. Entries above the limit start a new batch.                                                                                                                     | Fix (BUG-17)        | Done   |
| NEG-04 | When a batch fails, each entry of the batch fails with the same error.                                                                                                                       | Keep                | Done   |
| NEG-05 | After a negotiation, the code waits for `signalingState === "stable"`. The wait fails after 5 s.                                                                                             | Keep                | Done   |
| NEG-06 | A failed push or pull is retried forever. Delay: 250 ms, multiplied by 2 for each attempt, maximum 10 s.                                                                                     | Change (Q-08, Q-24) | Done   |

## 4. Push

Source: `client/PartyTracks.ts`, `push` (line 304) and `#pushTrackInBulk`
(line 214).

| ID      | Behavior                                                                                                                                                                                                                      | Carry        | Status |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| PUSH-01 | Input: a stream of `MediaStreamTrack`. Output: a stream of `TrackMetadata`.                                                                                                                                                   | Keep         | Done   |
| PUSH-02 | Nothing happens until the source emits its first track.                                                                                                                                                                       | Keep         | Done   |
| PUSH-03 | The track name is a random UUID. It is made one time for each subscription and stays the same across reconnects and track replacements.                                                                                       | Keep         | Done   |
| PUSH-04 | For each session, one `sendonly` transceiver is added with the latest track and the latest `sendEncodings`.                                                                                                                   | Fix (BUG-10) | Done   |
| PUSH-05 | Negotiation: `createOffer`, `setLocalDescription`, `POST tracks/new` with the offer and `{trackName, mid, location: "local"}` for each track, `setRemoteDescription` with the answer, then wait for a stable signaling state. | Keep         | Done   |
| PUSH-06 | Metadata is emitted only after the transceiver has sent data (`outbound-rtp` stats with `bytesSent > 0`). The check starts at 1 ms and the interval grows by 10% to a maximum of 100 ms.                                      | Fix (BUG-13) | Done   |
| PUSH-07 | The emitted metadata is `{trackName, sessionId, location: "remote"}`. The `mid` is removed because no other party can use it.                                                                                                 | Keep         | Done   |
| PUSH-08 | When the source emits a new track, `sender.replaceTrack(track)` is called. There is no renegotiation and no new metadata.                                                                                                     | Fix (BUG-14) | Done   |
| PUSH-09 | `sendEncodings$`: the first value is used when the transceiver is added. Each later value is applied with `sender.setParameters`.                                                                                             | Fix (BUG-14) | Done   |
| PUSH-10 | When the session is replaced, the track is pushed again on the new session. New metadata (new `sessionId`, same `trackName`) is emitted.                                                                                      | Fix (BUG-15) | Done   |
| PUSH-11 | The result is shared and reference counted. More than one subscriber shares one push. The last value is replayed to a new subscriber.                                                                                         | Keep         | Done   |
| PUSH-12 | When the last subscriber goes away, the track is closed (see section 6).                                                                                                                                                      | Keep         | Done   |
| PUSH-13 | When the source completes, the push stays active with the last track.                                                                                                                                                         | Keep (Q-09)  | Done   |
| PUSH-14 | When the source fails, the push fails with the same error and the track is closed.                                                                                                                                            | Keep (Q-09)  | Done   |
| PUSH-15 | Push failures are not shown to the application. They are retried (NEG-06).                                                                                                                                                    | Fix (BUG-11) | Done   |

## 5. Pull

Source: `client/PartyTracks.ts`, `pull` (line 516) and `#pullTrackInBulk`
(line 396).

| ID      | Behavior                                                                                                                                                                                                                                                   | Carry                | Status |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------ |
| PULL-01 | Input: a stream of `TrackMetadata`. Output: a stream of `MediaStreamTrack`.                                                                                                                                                                                | Keep                 | Done   |
| PULL-02 | Metadata that is equal to the previous metadata (JSON comparison) is ignored.                                                                                                                                                                              | Keep                 | Done   |
| PULL-03 | When the metadata changes or the session is replaced, the old track is closed and the track is pulled again. A new `MediaStreamTrack` is emitted.                                                                                                          | Fix (BUG-15)         | Done   |
| PULL-04 | Negotiation: `POST tracks/new` with the track list and no SDP. If the response has `requiresImmediateRenegotiation`, then `setRemoteDescription` (offer), `createAnswer`, `setLocalDescription`, `PUT renegotiate`, and wait for a stable signaling state. | Keep                 | Done   |
| PULL-05 | A response track is matched to a request by `trackName` and `sessionId`. The `mid` of the response identifies the transceiver.                                                                                                                             | Fix (BUG-19)         | Done   |
| PULL-06 | The transceiver is found on the `track` event of the peer connection. The wait fails after 5 s.                                                                                                                                                            | Fix (BUG-18)         | Done   |
| PULL-07 | The emitted track is `transceiver.receiver.track`.                                                                                                                                                                                                         | Keep                 | Done   |
| PULL-08 | `simulcast.preferredRid$`: the latest value is included in the pull request when it is not empty.                                                                                                                                                          | Fix (BUG-10)         | Done   |
| PULL-09 | Each later `preferredRid` value is sent with `PUT tracks/update`. There is no renegotiation and no new track. The empty string is permitted and means "no preference".                                                                                     | Fix (BUG-20)         | Done   |
| PULL-10 | The result is shared and reference counted, with replay of the last track.                                                                                                                                                                                 | Keep                 | Done   |
| PULL-11 | When the last subscriber goes away, the track is closed (see section 6).                                                                                                                                                                                   | Keep                 | Done   |
| PULL-12 | A top-level `errorCode` in the response is an error. Pull failures are not shown to the application.                                                                                                                                                       | Fix (BUG-11, BUG-12) | Done   |

## 6. Close

Source: `client/PartyTracks.ts`, `#closeTrackInBulk` (line 595).

| ID       | Behavior                                                                                                                                                                        | Carry        | Status |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| CLOSE-01 | Close is skipped when the peer connection is not `connected` or the transceiver is not found.                                                                                   | Fix (BUG-21) | Done   |
| CLOSE-02 | Close requests are batched (NEG-02) and run in the negotiation queue (NEG-01).                                                                                                  | Keep         | Done   |
| CLOSE-03 | The transceiver is stopped immediately before the offer is made. This prevents the reuse of the transceiver by a different negotiation before the track is closed.              | Fix (BUG-16) | Done   |
| CLOSE-04 | Negotiation: `transceiver.stop()`, `createOffer`, `setLocalDescription`, `PUT tracks/close` with `{tracks: [{mid}], sessionDescription, force: false}`, `setRemoteDescription`. | Fix (BUG-22) | Done   |
| CLOSE-05 | Close is skipped again inside the queue when the peer connection is `closed`.                                                                                                   | Keep         | Done   |

## 7. Device list and permissions

Source: `client/resilientTrack$.ts` (`devices$`, line 32),
`client/permission$.ts`.

| ID     | Behavior                                                                                                                                                 | Carry        | Status |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| DEV-01 | `devices$` emits the result of `enumerateDevices()` at subscription, on each `devicechange` event, and when the camera or microphone permission changes. | Fix (BUG-23) | Done   |
| DEV-02 | A list that is equal to the previous list (JSON comparison) is not emitted.                                                                              | Keep         | Done   |
| DEV-03 | `devices$` is shared and reference counted. It does not touch `navigator` until subscription, so the module can be loaded on a server.                   | Keep         | Done   |
| DEV-04 | `permissionState$` emits the permission state and its changes. It emits `"unknown"` when the Permissions API is not available or fails.                  | Keep         | Done   |

## 8. Resilient track acquisition

Source: `client/resilientTrack$.ts` (line 94), `client/trackIsHealthy.ts`.

| ID     | Behavior                                                                                                                                                                                                                                                                                         | Carry         | Status  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ------- |
| ACQ-01 | Input: a prioritized device list. The devices are tried in order until one gives a healthy track.                                                                                                                                                                                                | Keep          | Done    |
| ACQ-02 | `getUserMedia` is called with the caller constraints and with `exact` `deviceId` and `groupId` when the device has them. The caller cannot set `deviceId` or `groupId`.                                                                                                                          | Keep          | Done    |
| ACQ-03 | A track is healthy when it is not muted and its `readyState` is `live`.                                                                                                                                                                                                                          | Keep          | Done    |
| ACQ-04 | Not healthy: `onDeviceFailure(device)` is called, the track is stopped, and the next device is tried.                                                                                                                                                                                            | Keep          | Done    |
| ACQ-05 | `NotFoundError` and `NotReadableError` (device in use, frequent on Windows): the next device is tried.                                                                                                                                                                                           | Keep          | Done    |
| ACQ-06 | All other errors (for example `NotAllowedError`, `OverconstrainedError`) stop the stream with that error.                                                                                                                                                                                        | Keep          | Done    |
| ACQ-07 | When all devices are tried without success, the stream fails with `DevicesExhaustedError`.                                                                                                                                                                                                       | Fix (BUG-23)  | Done    |
| ACQ-08 | When the active track ends (for example the device is disconnected), the next device is tried.                                                                                                                                                                                                   | Keep          | Done    |
| ACQ-09 | When the device list changes, the current track is stopped and acquisition starts again from the top of the list. This is how the preferred device is selected again when it becomes available.                                                                                                  | Change (Q-13) | Done    |
| ACQ-10 | When the page becomes visible again, the health of the active track is checked. If it is not healthy, the track is stopped and the same device is acquired again.                                                                                                                                | Keep          | Done    |
| ACQ-11 | When the request had no `deviceId` and no `groupId` (permission was not given yet, so the browser showed its own selector), `onUnconstrainedDeviceSelection(device)` reports the device that the user selected.                                                                                  | Keep          | Done    |
| ACQ-12 | The track is shared and reference counted. It is stopped when the last subscriber goes away. After completion or an error, a new subscriber starts a new acquisition.                                                                                                                            | Keep          | Done    |
| ACQ-13 | If the subscriber goes away while `getUserMedia` or the health check is in progress, the track is stopped when it arrives. This prevents a device that is "stuck on".                                                                                                                            | Keep          | Done    |
| ACQ-14 | Test flag: when `localStorage["flags.randomTrackFailuresEnabled"]` is `"true"`, 20% of health checks fail.                                                                                                                                                                                       | Remove (Q-14) | Removed |
| ACQ-15 | After 3 reacquisitions in a row of one device (a `mute` event, or a page-visible check that finds the track not healthy), the device is treated as failed: `onDeviceFailure(device)` is called and the next device is tried. A track that stays in use for at least 10 s starts the count again. | Fix (BUG-48)  | Done    |

## 9. Device priority and preference

Source: `client/deviceManager.ts`, `client/getDevices.ts`.

| ID      | Behavior                                                                                                                                                                                                                                                                                                                  | Carry                | Status |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------ |
| PREF-01 | `setPreferredDevice(device)` stores the preference in `localStorage` (`partytracks-{kind}-preferred-device`). The preferred device is first in the priority list.                                                                                                                                                         | Keep                 | Done   |
| PREF-02 | Devices are matched by `kind` and `label`, not by `deviceId`, because device IDs can change.                                                                                                                                                                                                                              | Keep                 | Done   |
| PREF-03 | A device that fails the health check is put in a deprioritized list in `localStorage` (`partytracks-{kind}-deprioritized-devices`). Deprioritized devices go after the others, also when the device is the preferred device. The stored preferred device is kept, so the device is first again after the user selects it. | Fix (BUG-24, BUG-47) | Done   |
| PREF-04 | `setPreferredDevice` is intended to remove the device from the deprioritized list.                                                                                                                                                                                                                                        | Fix (BUG-24)         | Done   |
| PREF-05 | Devices with "virtual" or "iphone microphone" in the label go to the end of the list.                                                                                                                                                                                                                                     | Fix (BUG-25)         | Done   |
| PREF-06 | Preferences are synchronized between tabs (the `storage` event) and inside the same tab (a `storage` event that the library dispatches).                                                                                                                                                                                  | Keep                 | Done   |
| PREF-07 | When `localStorage` is not available, the preferences are kept in memory.                                                                                                                                                                                                                                                 | Keep                 | Done   |
| PREF-08 | `activeDevice$` is the device of the acquired track. If there is none, it is the first device in the priority list.                                                                                                                                                                                                       | Fix (BUG-26)         | Done   |
| PREF-09 | The device that the user selected in the browser selector (ACQ-11) becomes the preferred device. A deprioritized device is not reported: the browser selected it, not the user.                                                                                                                                           | Fix (BUG-47)         | Done   |
| PREF-10 | When the preferred device is not available, the other devices are tried. When it becomes available, the library changes to it (ACQ-09).                                                                                                                                                                                   | Keep                 | Done   |

## 10. Broadcast track

Source: `client/makeTrackSource.ts`, `fixtures/partytracks/source-flow.md`.

| ID    | Behavior                                                                                                                                                                                                      | Carry        | Status |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| BC-01 | Three states: `isEnabled` (the source can be acquired), "should broadcast" (the user request), and `isBroadcasting` (content is really in the broadcast track).                                               | Keep         | Done   |
| BC-02 | `broadcastTrack$` is the content track when the source is enabled and broadcast is requested. In all other conditions it is the fallback track.                                                               | Keep         | Done   |
| BC-03 | Mute and unmute change the track with `replaceTrack` (PUSH-08). There is no renegotiation. Remote parties do not pull again.                                                                                  | Keep         | Done   |
| BC-04 | The fallback track stays active while `broadcastTrack$` has a subscriber. It is not made again for each mute.                                                                                                 | Keep         | Done   |
| BC-05 | The fallback track sends a small quantity of data. This lets PUSH-06 complete when the push starts muted.                                                                                                     | Keep         | Done   |
| BC-06 | `isBroadcasting$` becomes `true` only when the content track is emitted, not when broadcast is requested.                                                                                                     | Keep         | Done   |
| BC-07 | `startBroadcasting()` also enables the source. `disable()` also stops the broadcast.                                                                                                                          | Keep         | Done   |
| BC-08 | `localMonitorTrack$` is the content track while the source is enabled, also when the broadcast is stopped. If the source is disabled, it is the fallback track.                                               | Keep         | Done   |
| BC-09 | `keepSourceAlive`: the content source stays acquired while the source is enabled, also with no broadcast. Default: `true` for the mic (immediate unmute), `false` for the camera (the camera light goes off). | Keep         | Done   |
| BC-10 | When the content source completes (for example the screen share ends), the source is disabled and the broadcast track goes back to the fallback.                                                              | Keep         | Done   |
| BC-11 | When the content source fails, the source is disabled, the error is emitted on `error$`, and the broadcast track goes back to the fallback. The broadcast track does not fail. Verified with a test script.   | Keep         | Done   |
| BC-12 | Transformations: an ordered list of `(track) => Observable<track>`. `addTransform` and `removeTransform` change the list. The content source is not released when the list changes.                           | Fix (BUG-27) | Done   |
| BC-13 | Transformations apply to the content track only, not to the fallback track.                                                                                                                                   | Keep         | Done   |
| BC-14 | Options: `broadcasting` (initial request, default `false`), `enabled` (initial `isEnabled`, default `true` for devices), `transforms`.                                                                        | Fix (BUG-28) | Done   |

## 11. Fallback tracks

Source: `client/inaudibleTrack$.ts`, `client/blackCanvasTrack$.ts`.

| ID    | Behavior                                                                                                                                                                                  | Carry | Status |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ |
| FB-01 | Audio fallback: an `AudioContext` with a 20 Hz triangle oscillator and a gain of 0. Some packets are sent although the gain is 0.                                                         | Keep  | Done   |
| FB-02 | The `AudioContext` is resumed on the first user gesture (capture listeners on `document` for click, pointer, touch, and key events). The listeners are removed after a successful resume. | Keep  | Done   |
| FB-03 | When the `AudioContext` becomes `suspended` or `interrupted` (Safari), it is resumed again.                                                                                               | Keep  | Done   |
| FB-04 | If an `AudioContext` started in this page before, the resume is tried immediately without a gesture.                                                                                      | Keep  | Done   |
| FB-05 | Video fallback: a 1280x720 black canvas that is drawn again each second, captured with `captureStream()`. The redraw is necessary to send frames.                                         | Keep  | Done   |
| FB-06 | Each fallback is one shared instance for the page, reference counted, and released when it has no subscriber.                                                                             | Keep  | Done   |

## 12. Mic, camera, and screen share

Source: `client/getDevices.ts`, `client/createScreenShareSource.ts`,
`client/screenshare$.ts`.

| ID    | Behavior                                                                                                                                                             | Carry        | Status |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| MC-01 | `createMicrophoneSource()` and `createCameraSource()` combine sections 7 to 11: device list, permission state, preference, resilient acquisition, broadcast track.   | Keep         | Done   |
| MC-02 | A device that fails is deprioritized, and the caller `onDeviceFailure` is also called.                                                                               | Keep         | Done   |
| SS-01 | `createScreenShareSource()` gives an `audio` and a `video` broadcast track from one `getDisplayMedia` call.                                                          | Keep         | Done   |
| SS-02 | `isEnabled` is shared by audio and video. Default: `false`. The browser prompt shows when the source is enabled and a track has a subscriber.                        | Keep         | Done   |
| SS-03 | When one screen share track ends, the full screen share completes. The source is disabled and the two tracks stop.                                                   | Keep         | Done   |
| SS-04 | When the user cancels the browser prompt (`NotAllowedError`), the screen share completes without an error.                                                           | Keep         | Done   |
| SS-05 | When the capture has no audio track, the audio content is the inaudible fallback track.                                                                              | Keep         | Done   |
| SS-06 | Top-level `startBroadcasting`, `stopBroadcasting`, `toggleBroadcasting` apply to audio and video. Top-level `isBroadcasting$` is `true` when one of them broadcasts. | Keep         | Done   |
| SS-07 | Options: `audio` and `video` can be `boolean` or `{constraints, options: {broadcasting}}`. `keepSourceAlive` applies to the two tracks.                              | Fix (BUG-28) | Done   |
| SS-08 | After the screen share ends, a new `startBroadcasting()` shows the browser prompt again.                                                                             | Keep         | Done   |

## 13. Audio sink

Source: `client/audioSink.ts`.

| ID      | Behavior                                                                                                                                  | Carry        | Status |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| SINK-01 | One `<audio>` element plays one `MediaStream` that contains all attached tracks.                                                          | Keep         | Done   |
| SINK-02 | `attach(track$)` adds each emitted track to the stream. The subscription removes the track when it is unsubscribed.                       | Fix (BUG-29) | Done   |
| SINK-03 | After each change, `srcObject` is set again and `play()` is called on `canplay`. This is a workaround for browser behavior.               | Fix (BUG-29) | Done   |
| SINK-04 | `setSinkId` selects the output device. `isSinkIdSupported` tells if the browser supports it (Safari does not). There is a warning if not. | Keep         | Done   |
| SINK-05 | `devices$` gives the `audiooutput` devices.                                                                                               | Keep         | Done   |
| SINK-06 | `cleanup()` removes all attached tracks and clears `srcObject`.                                                                           | Keep         | Done   |

## 14. React utilities

Source: `react/rxjsHooks.ts`.

| ID       | Behavior                                                                                                                                | Carry          | Status |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------ |
| REACT-01 | `useObservableAsValue(observable, default?)` gives the latest value. The value resets when the observable identity changes.             | Replace (Q-04) | Done   |
| REACT-02 | `useObservable(observable, observer)` subscribes for the life of the component. The latest callbacks are used.                          | Replace (Q-04) | Done   |
| REACT-03 | `useValueAsObservable(value)` gives a stable observable of a prop or state value. New values are emitted in a microtask, not in render. | Replace (Q-04) | Done   |

## 15. Logging

Source: `client/logging.ts`.

| ID     | Behavior                                                                                             | Carry         | Status |
| ------ | ---------------------------------------------------------------------------------------------------- | ------------- | ------ |
| LOG-01 | `setLogLevel(level)` sets a global level: `none`, `error`, `warn`, `info`, `debug`. Default: `warn`. | Keep (Q-15)   | Done   |
| LOG-02 | Logs go to `console`.                                                                                | Change (Q-15) | Done   |

## 16. Server

Source: `server/routePartyTracksRequest.ts`.

| ID     | Behavior                                                                                                                                                                                                  | Carry          | Status  |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------- |
| SRV-01 | `routePartyTracksRequest` forwards a request under `prefix` to `{realtimeApiBaseUrl}/apps/{appId}/...` and adds `Authorization: Bearer {token}`. The query string is kept.                                | Fix (BUG-31)   | Done    |
| SRV-02 | A path that does not start with `prefix` gives `404`.                                                                                                                                                     | Keep           | Done    |
| SRV-03 | `{prefix}/generate-ice-servers`: with TURN credentials, it requests ICE servers from the TURN API (`ttl` default 86400 s). Without them, it returns the Cloudflare STUN servers.                          | Keep           | Done    |
| SRV-04 | `lockSessionToInitiator`: the response of `sessions/new` sets a cookie `partytracks-session-{sessionId}` with a JWT (HS256). All other session requests must have a valid cookie, or the result is `401`. | Change (Q-16a) | Done    |
| SRV-05 | `lockSessionToInitiator` defaults to `true` only when `process.env.NODE_ENV === "production"`.                                                                                                            | Change (Q-16c) | Done    |
| SRV-06 | The cookie is `HttpOnly; Secure; SameSite=Strict; Path={prefix}`.                                                                                                                                         | Remove (Q-16a) | Removed |
