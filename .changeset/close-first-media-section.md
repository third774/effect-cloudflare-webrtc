---
"effect-cloudflare-webrtc": patch
---

A close of the track in the first media section of a session no longer ends the connection. The browser removed the transport of the session when that transceiver was stopped, and no media went in or out until the session was replaced. The transceiver now stays, `inactive` and with no track, and the track is closed with no offer.
