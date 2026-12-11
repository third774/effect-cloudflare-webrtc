---
"effect-cloudflare-webrtc": minor
---

`MediaDevicesBackend` has a new required member, `createMediaStream`. The `MediaDevices` service uses it to make each new media stream, so a test backend can give fake streams.
