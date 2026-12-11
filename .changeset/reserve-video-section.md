---
"effect-cloudflare-webrtc": patch
---

In Firefox, a session can push a video track after it pulled a video track. Before, the SFU answered that push with error 500, and the track was never published. Each session now first pushes a video section with no track, so that the payload types of later video sections agree. The new option `reserveVideoSection` controls this. Its default is true in Firefox and false in other browsers.
