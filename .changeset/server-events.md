---
"effect-cloudflare-webrtc": minor
---

Subscribe to the SFU's `server-events` DataChannel with `client.onServerEvent`
or the Effect `realtime.serverEvents` stream. Listeners can start a session
without media. They receive the original message with `data` typed as `unknown`.
