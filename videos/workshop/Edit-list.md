# The Little Signal Workshop · Edit list

Times give minutes, seconds and frames at 24 fps. The end is the first frame of the next scene. Use the scene ID with `python workshop.py Library still 17 160` or `python workshop.py SFU still 12 100`. The last argument counts frames from the start of that scene.

## Library

| Start | End | Scene | Function | Narration |
|---|---|---|---|---|
| 00:00.00 | 00:08.13 | 0 | room / gantry | What if Alice unplugs her webcam in the middle of a call? Or loses her connection? How many times does her app need to call push? |
| 00:08.13 | 00:17.11 | 1 | publish | Once. With Effect Cloudflare WebRTC, push publishes a track. The library gives Alice's app the metadata that identifies it. |
| 00:17.11 | 00:22.07 | 2 | room / gantry | Her app decides who gets that metadata. Watch the yellow ticket head to Bob. |
| 00:22.07 | 00:30.03 | 32 | code_stage | Subscribe to the metadata once. Each time the track is published, this callback sends its details over the app's open WebSocket. |
| 00:30.03 | 00:34.22 | 3 | room / gantry | The ticket tells Bob which track to pull. The video itself comes through Cloudflare. |
| 00:34.22 | 00:44.06 | 33 | code_stage | Bob calls pull once, with a value that can change. When a message arrives, his app updates that same value. The subscription puts each new track on screen. |
| 00:44.06 | 01:02.13 | 14 | library / preview | Your app decides when to ask for access. Request both devices in one call, or ask separately. Alice could join with just her microphone, then request the camera for a preview. The browser controls the prompts. By default, that preview stays local. Start broadcasting to put her video on the published track. |
| 01:02.13 | 01:10.07 | 15 | fallback | Now back to that webcam. Alice prefers her USB camera. When she unplugs it, the library can switch to her laptop camera. |
| 01:10.07 | 01:24.16 | 45 | readable | Why does one push keep working? Push accepts a single media stream track. Alice gave it a readable instead. That's a value the library can watch for changes. When the laptop camera takes over, the library swaps tracks on the existing sender. |
| 01:24.16 | 01:42.10 | 16 | switches | Watch both sides when Alice mutes. The library swaps in a silent track. Bob stays subscribed, but hears silence. Alice's microphone is still live locally, so her app can warn her when she's speaking while muted. And there's no wait to reopen the mic when she unmutes. That helps Bob catch her first word. |
| 01:42.10 | 01:55.07 | 17 | switches | For video, Alice's app releases the camera. Since nothing else is using it, the light goes out. Her browser keeps the push open by sending black frames. When she turns video back on, the library reacquires the camera. |
| 01:55.07 | 02:02.21 | 18 | negotiate | What does push handle behind the scenes? The library creates a WebRTC offer describing what Alice wants to send. |
| 02:02.21 | 02:12.19 | 19 | negotiate | Your server checks her permissions. The library's server helper adds the secret and forwards the request. The library applies Cloudflare's answer in Alice's browser. |
| 02:12.19 | 02:18.13 | 20 | batch | Now Bob opens six camera tiles at once. Does his browser have to negotiate six times? |
| 02:18.13 | 02:26.18 | 21 | batch | The library batches simultaneous pulls. Here, all six fit in one request. The default limit is 32 tracks per request. |
| 02:26.18 | 02:34.18 | 22 | queue | Negotiations on the same connection take turns. If Bob starts sharing his screen during that batch, the next negotiation waits. |
| 02:34.18 | 02:40.20 | 23 | queue / batch | But each pull still has its own state. One unavailable camera can retry while the other five play. |
| 02:40.20 | 02:49.18 | 24 | room / gantry | Now Alice loses her connection. The library gives a brief interruption time to clear. If the session fails, it retries with increasing delays. |
| 02:49.18 | 02:59.08 | 25 | publish | A webcam swap changed the input. A lost session changes the address. The library publishes again automatically. Same track name, new session ID. |
| 02:59.08 | 03:04.08 | 55 | code_stage | Remember that callback? It sends the new metadata without another call to push. |
| 03:04.08 | 03:11.19 | 26 | room / gantry | Bob's app updates the same value it used the first time. His existing pull delivers a fresh track to the video element. |
| 03:11.19 | 03:18.03 | 27 | library | When Alice leaves, her app closes the push, releases the devices, and disposes of the client. |
| 03:18.03 | 03:29.03 | 28 | recap | One push, one pull. Your app chooses who subscribes. Cloudflare forwards the media. The library handles negotiation, device changes and retries. |

## SFU

| Start | End | Scene | Function | Narration |
|---|---|---|---|---|
| 00:00.00 | 00:08.20 | 60 | fan | Alice shares her camera with Bob. Now four more friends want to watch. Does her laptop have to upload the same video five times? |
| 00:08.20 | 00:17.22 | 4 | fan | Watch the cable on the left. Alice sends her camera track once to a selective forwarding unit, or SFU. It forwards the video to each subscriber. |
| 00:17.22 | 00:22.06 | 5 | inside | Cloudflare gives us one logical SFU. Let's peek inside. |
| 00:22.06 | 00:29.04 | 6 | net | Alice is in Chicago, and Bob's in London. These faint lines show possible routes through Cloudflare's network. |
| 00:29.04 | 00:34.12 | 7 | net | Bob subscribes. Follow the blue thread from Chicago to London, and out to Bob. |
| 00:34.12 | 00:41.14 | 8 | net | Two more friends in London tune in. Watch where the thread splits. One copy crosses the Atlantic for all three viewers. |
| 00:41.14 | 00:47.14 | 9 | net | When two friends in Tokyo join, another branch grows. Alice still sends just one camera track. |
| 00:47.14 | 00:52.03 | 10 | net | That branching shape is a distribution tree. Each track gets its own. |
| 00:52.03 | 00:58.21 | 11 | net | Now Bob turns on his microphone. Follow the gold thread back to Alice, and to just one friend in Tokyo. |
| 00:58.21 | 01:05.18 | 12 | listener / net | That friend stops listening to Bob, but keeps watching Alice. The gold branch disappears. The blue one stays. |
| 01:05.18 | 01:15.01 | 61 | fan | Five viewers. Just one upload from Alice. Each new viewer uses Cloudflare's bandwidth. Alice's laptop still sends one copy. |
