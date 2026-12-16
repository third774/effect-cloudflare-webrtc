---
"effect-cloudflare-webrtc": minor
---

**Breaking change:** `push`, `pushStream` and `usePushedTrack` now require a
source's `broadcastTrack`. Replace `client.push(track)` with
`client.push(camera.broadcastTrack)` for camera video. A raw `MediaStreamTrack`,
a local preview or an arbitrary stream is no longer a valid push input.

Stopping the camera broadcast sends black video on the existing push.
Capture stops when broadcasting is off and no local previews remain.
After automatic release, opening a preview restarts local video if camera
permission is still granted. An explicit `release()` keeps the camera off.
Microphone mute keeps local audio available.
