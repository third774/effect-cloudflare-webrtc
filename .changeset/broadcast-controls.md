---
"effect-cloudflare-webrtc": minor
---

Pass a source's `broadcastTrack` to `push`, `pushStream` and `usePushedTrack`.
Stopping the camera broadcast sends black video on the existing push.
Capture stops when broadcasting is off and no local previews remain.
After automatic release, opening a preview restarts local video if camera
permission is still granted. An explicit `release()` keeps the camera off.
Microphone mute keeps local audio available.
