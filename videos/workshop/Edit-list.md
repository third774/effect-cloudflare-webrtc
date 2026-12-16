# The Little Signal Workshop · Edit list

Times give minutes, seconds and frames at 24 fps. The end is the first frame of the next scene. Use the scene ID with `python workshop.py Library still 17 160` or `python workshop.py SFU still 12 100`. The last argument counts frames from the start of that scene.

## Library

| Start | End | Scene | Function | Narration |
|---|---|---|---|---|
| 00:00.00 | 00:21.08 | 0 | room / gantry | Imagine you're building a video calling app. Alice wants to share her camera with Bob. Sounds simple enough. But what happens when Alice changes cameras? Or loses her connection? How do you keep Bob's video playing? That's where Effect Cloudflare WebRTC comes in. It's a library that helps you build video calls on Cloudflare Realtime. |
| 00:21.08 | 00:31.14 | 1 | publish | Let's start with two operations: push and pull. Alice's app pushes her camera track to Cloudflare. The library gives her app the metadata that identifies it. |
| 00:31.14 | 00:37.02 | 2 | room / gantry | Her app decides who gets that metadata. Watch the yellow ticket head to Bob. |
| 00:37.02 | 00:45.00 | 32 | code_stage | Subscribe to the metadata once. Each time the track is published, this callback sends its details over the app's open WebSocket. |
| 00:45.00 | 00:50.16 | 3 | room / gantry | The ticket tells Bob which track to pull. The video itself comes through Cloudflare. |
| 00:50.16 | 01:01.17 | 33 | code_stage | Bob calls pull once, with a value that can change. When a message arrives, his app updates that same value. The subscription puts each new track on screen. |
| 01:01.17 | 01:39.07 | 14 | library / preview | Before Alice can share her camera, she needs to give the browser permission to use it. Your app decides when to ask for access. You can request both devices together, or ask separately. But acquiring a camera does more than open a device. The library keeps track of which cameras are available and tries to keep a working video track ready for Alice. Alice can check her camera before anyone else sees her. The library gives her app two separate outputs: a local preview and a broadcast track. Only the broadcast track can be pushed. By default, it sends black frames until Alice starts broadcasting. |
| 01:39.07 | 01:54.06 | 15 | fallback | Alice prefers her USB webcam. Watch what happens when she unplugs it. The library switches to her laptop camera. And when she plugs her webcam back in, the library switches back. All of this happens without another call to push. |
| 01:54.06 | 02:05.15 | 45 | readable | The broadcast track is a value that changes over time. When the camera changes, the library replaces the track on the existing sender. Bob keeps watching without another call to pull. |
| 02:05.15 | 02:24.22 | 16 | switches | Watch both sides when Alice mutes. The library swaps in a silent track. Bob stays subscribed, but hears silence. Alice's microphone is still live locally, so her app can warn her when she's speaking while muted. And there's no wait to reopen the mic when she unmutes. That helps Bob catch her first word. |
| 02:24.22 | 02:43.08 | 17 | switches | Turning off the camera works a little differently. When Alice stops broadcasting video, the library releases her camera. If nothing else is using it, the light goes out. Her browser keeps sending black frames, so the push stays open. When Alice turns video back on, the library reacquires the camera. |
| 02:43.08 | 02:50.19 | 18 | negotiate | What does push handle behind the scenes? The library creates a WebRTC offer describing what Alice wants to send. |
| 02:50.19 | 03:01.14 | 19 | negotiate | Your server checks her permissions. The library's server helper adds the secret and forwards the request. The library applies Cloudflare's answer in Alice's browser. |
| 03:01.14 | 03:07.18 | 20 | batch | Now Bob opens six camera tiles at once. Does his browser have to negotiate six times? |
| 03:07.18 | 03:17.10 | 21 | batch | The library batches simultaneous pulls. Here, all six fit in one request. The default limit is 32 tracks per request. |
| 03:17.10 | 03:26.07 | 22 | queue | Negotiations on the same connection take turns. If Bob starts sharing his screen during that batch, the next negotiation waits. |
| 03:26.07 | 03:32.23 | 23 | queue / batch | But each pull still has its own state. One unavailable camera can retry while the other five play. |
| 03:32.23 | 03:41.22 | 24 | room / gantry | Now Alice loses her connection. The library gives a brief interruption time to clear. If the session fails, it retries with increasing delays. |
| 03:41.22 | 03:52.20 | 25 | publish | A webcam swap changed the input. A lost session changes the address. The library publishes again automatically. Same track name, new session ID. |
| 03:52.20 | 03:58.03 | 55 | code_stage | Remember that callback? It sends the new metadata without another call to push. |
| 03:58.03 | 04:05.20 | 26 | room / gantry | Bob's app updates the same value it used the first time. His existing call to pull delivers a fresh track to the video element. |
| 04:05.20 | 04:12.05 | 27 | library | When Alice leaves, her app closes the push, releases the devices, and disposes of the client. |
| 04:12.05 | 04:24.13 | 28 | recap | One push, one pull. Your app chooses who subscribes. Cloudflare forwards the media. The library handles negotiation, device changes and retries. |

## SFU

| Start | End | Scene | Function | Narration |
|---|---|---|---|---|
| 00:00.00 | 00:09.08 | 60 | fan | Alice shares her camera with Bob. Now four more friends want to watch. Does her laptop have to upload the same video five times? |
| 00:09.08 | 00:19.18 | 4 | fan | Watch the cable on the left. Alice sends her camera track once to a selective forwarding unit, or SFU. It forwards the video to each subscriber. |
| 00:19.18 | 00:24.13 | 5 | inside | Cloudflare gives us one logical SFU. Let's peek inside. |
| 00:24.13 | 00:31.19 | 6 | net | Alice is in Chicago, and Bob's in London. These faint lines show possible routes through Cloudflare's network. |
| 00:31.19 | 00:37.22 | 7 | net | Bob subscribes. Follow the blue thread from Chicago to London, and out to Bob. |
| 00:37.22 | 00:46.11 | 8 | net | Two more friends in London tune in. Watch where the thread splits. One copy crosses the Atlantic for all three viewers. |
| 00:46.11 | 00:52.18 | 9 | net | When two friends in Tokyo join, another branch grows. Alice still sends just one camera track. |
| 00:52.18 | 00:57.04 | 10 | net | That branching shape is a distribution tree. Each track gets its own. |
| 00:57.04 | 01:08.10 | 62 | app_panel | But who decides which tracks go where? That's up to your app. Your app decides who pushes tracks to the SFU and who pulls them. The SFU takes care of delivering them. |
| 01:08.10 | 01:14.15 | 11 | net | Now Bob turns on his microphone. Follow the gold thread back to Alice, and to just one friend in Tokyo. |
| 01:14.15 | 01:22.05 | 12 | listener / net | That friend stops listening to Bob, but keeps watching Alice. The gold branch disappears. The blue one stays. |
| 01:22.05 | 01:34.11 | 61 | fan | Five viewers. Just one upload from Alice. Cloudflare handles the fan-out, sending each copy the shortest way. Alice's laptop still sends one copy. |
