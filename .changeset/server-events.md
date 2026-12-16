---
"effect-cloudflare-webrtc": minor
---

Subscribe to the SFU's `server-events` DataChannel with `client.onServerEvent`
or the Effect `realtime.serverEvents` stream. Listeners can start a session
without media. They receive the original message with `data` typed as `unknown`.

**Breaking change for custom proxies:** allow `POST /sessions/:id/datachannels/establish`
and `PUT /sessions/:id/renegotiate`. Every session, including each replacement,
waits for the peer connection and the open channel before any push or pull.
This applies even when there are no listeners.
