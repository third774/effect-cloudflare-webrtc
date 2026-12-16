# effect-cloudflare-webrtc

## 0.2.0

### Minor Changes

- c8640e4: **Breaking change:** `push`, `pushStream` and `usePushedTrack` now require a
  source's `broadcastTrack`. Replace `client.push(track)` with
  `client.push(camera.broadcastTrack)` for camera video. A raw `MediaStreamTrack`,
  a local preview or an arbitrary stream is no longer a valid push input.
  
  Stopping the camera broadcast sends black video on the existing push.
  Capture stops when broadcasting is off and no local previews remain.
  After automatic release, opening a preview restarts local video if camera
  permission is still granted. An explicit `release()` keeps the camera off.
  Microphone mute keeps local audio available.
- c8640e4: Subscribe to the SFU's `server-events` DataChannel with `client.onServerEvent`
  or the Effect `realtime.serverEvents` stream. Listeners can start a session
  without media. They receive the original message with `data` typed as `unknown`.
  
  **Breaking change for custom proxies:** allow `POST /sessions/:id/datachannels/establish`
  and `PUT /sessions/:id/renegotiate`. Every session, including each replacement,
  waits for the peer connection and the open channel before any push or pull.
  This applies even when there are no listeners.

## 0.1.0

### Minor Changes

- 8c5bc0b: `MediaDevicesBackend` has a new required member, `createMediaStream`. The `MediaDevices` service uses it to make each new media stream, so a test backend can give fake streams.

### Patch Changes

- 735c4e6: A close of the track in the first media section of a session no longer ends the connection. The browser removed the transport of the session when that transceiver was stopped, and no media went in or out until the session was replaced. The transceiver now stays, `inactive` and with no track, and the track is closed with no offer.
- 4f431fa: In Firefox, a session can push a video track after it pulled a video track. Before, the SFU answered that push with error 500, and the track was never published. Each session now first pushes a video section with no track, so that the payload types of later video sections agree. The new option `reserveVideoSection` controls this. Its default is true in Firefox and false in other browsers.

## 0.0.1

### Patch Changes

- d758971: Use HTTPS for the GitHub repository URL in npm package metadata.
