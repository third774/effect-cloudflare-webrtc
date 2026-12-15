# The Little Signal Workshop · Fourth cut

The two films stand alone. Both use the same portrait of Alice to mark a frame of video. Follow the portrait along the blue yarn and watch where it gets copied. The yellow ticket in the Library film carries only the details needed to find a track.

| Movie | Runtime | Frames | Chapters | English cues |
|---|---:|---:|---:|---:|
| [Push & Pull · effect-cloudflare-webrtc](Workshop-4-Library.mp4) | 3:29.125 | 5,019 | 15 | 77 |
| [Five viewers. Five uploads? · Cloudflare Realtime SFU](Workshop-4-SFU.mp4) | 1:15.042 | 1,801 | 9 | 27 |

Each MP4 contains 1600 × 900 H.264 picture at 24 fps, 48 kHz stereo AAC, chapters and a selectable English subtitle track. Players choose subtitle styling and whether to show the track initially. Matching SRT files are provided for players that need a sidecar. This cut keeps the third edition’s narration and running times.

## Find a shot

[Edit-list.md](Edit-list.md) gives the start, end, scene ID, renderer function and narration for each scene. The two digits after the dot in that list count frames. The times below are elapsed minutes and seconds.

| Film | Jump to | What to watch |
|---|---:|---|
| Library | 0:22 | Alice sends a ticket through the app’s open WebSocket. At 0:32 the video comes through Cloudflare. |
| Library | 0:35 | Bob creates one pull, updates its writable address and subscribes to its track. |
| Library | 0:44 | Request both devices together or ask separately. A local preview can run while the outgoing video is still black. |
| Library | 1:03 | The USB plug drops. The selector moves to the laptop and the same push keeps running. |
| Library | 1:25 | The local mic meter moves while Bob receives silence. The app can detect speech and warn Alice. |
| Library | 1:42 | The laptop camera light goes out. Black frames still travel from Alice to Bob. |
| Library | 1:55 | Blue offer and answer notes pass through the app’s server. |
| Library | 2:13 | Six pulls share a request. The screen share waits its turn and the fifth tile can retry independently. |
| Library | 2:41 | Alice loses her WebRTC session. Compare her new ticket at 2:57 with Bob’s old one at 3:06. |
| Library | 3:12 | Alice leaves the call. The three stages recap who does what. |
| SFU | 0:15 | One portrait enters the SFU and five leave it. Alice waves before her viewers see the wave. |
| SFU | 0:22 | The cutaway reveals one logical SFU. Chicago, London and Tokyo illustrate possible routes and travel times. |
| SFU | 0:40 | One copy crossed the Atlantic. Three leave London. A separate branch grows toward Tokyo. |
| SFU | 0:52 | Bob’s microphone has its own distribution tree. Follow the gold note to Alice and the cat in Tokyo. |
| SFU | 0:59 | The cat switches to video only. The unused gold branch winds back to London. Alice still hears Bob and both Tokyo viewers still see Alice. |

## Rebuild on macOS

Run these commands inside `videos/workshop` after [setting up the environment](../README.md). They replace the matching local exports. Pass just `Library` or `SFU` to rebuild and check one film.

```sh
source ../.venv/bin/activate
sh rebuild.sh Library SFU
python verify.py Library SFU
```

A fresh workspace needs Python 3.12 with the packages in `requirements.txt`, FFmpeg with libx264, ffprobe, Georgia Bold, Menlo and Arial Rounded Bold. Arial Bold is used for the phone proofs. The included dry WAVs suffice for a normal rebuild. Only speech changes need the external model files.

The renderer holds each pose for two frames, with a single exposure at the end of odd-length scenes. One frame spans 1,000 dry voice samples at 24 kHz. `music.py` creates the score and mix. `finish.sh` normalizes to a target of −16 LUFS and combines the streams and chapters. The picture uses limited-range BT.709.

`verify.py` decodes the exports, checks frame counts, color tags, audio format, chapter boundaries, subtitle text and timing. It measures loudness and true peak, then checks sync against the dry recording near the middle of every speech take. The allowed offset is 1 ms. The sync check uses the encoded audio downmixed to mono.

- [Library frames](Library-frames.jpg) and [SFU frames](SFU-frames.jpg) include the first and last frames of each export.
- [Opening sequence](review-opening.jpg) and [TypeScript inserts](code-preview.jpg) are refreshed by Library verification.
- [Library phone proof](direction/Library-phone.jpg) and [SFU phone proof](direction/SFU-phone.jpg) simulate 16-pixel captions at 384 × 216. Other sheets in `direction/` are earlier shot studies and may differ from the final edit.

## Edit a scene

Use `still` with a scene ID and local frame number, or `checks` with scene IDs and fractions of their lengths. Stills and checks use the same two-frame holds as the encoded movie. These commands leave the MP4s unchanged.

```sh
python workshop.py Library still 0 0
python workshop.py SFU still 60 0
python workshop.py Library still 17 160
python workshop.py Library checks 15:.67 15:.90 16:.65 16:.93 17:.30 17:.43
python workshop.py SFU checks 4:.67 4:.84 8:.79 10:.37 10:.65 11:.94 12:.35 12:.60 12:.82
python workshop.py SFU proof
```

The first two commands save the posters as `Library-0.png` and `SFU-60.png`. The other commands create `Library-17.png`, the two `-checks.jpg` sheets and `SFU-proof.jpg`.

- **Picture.** The puppet sheets, props and sets are in `assets/`. See `reference/` and `prompts.txt` for the visual development material. `puppet_parts.py` hinges the paws and tail. Its pivots depend on the current trimmed sprites.
- **Movement and sound.** Edit `device_cues.py` and `sfu_cues.py` to move related props and sound effects together. Marks are local frames. In Library scene 24 the clock compresses the seven-second ICE disconnect timeout. The gaps of 250 ms, 500 ms and one second play at real speed. The default backoff tops out at ten seconds.
- **Routes.** `sfu_yarn.py` draws the yarn, arrows, portrait and note. In `workshop.py`, edit `fan()`, `net()` and `listener()` for SFU paths and `media_path()` for the Library handoff. The second gold note in scene 12 reaches Alice on the two-note musical cue.
- **Captions.** Edit `FIRST_LINES` for wrapping and `split_take()` for pauses within a take. `captions.py` also holds the chapter titles, the lengths of the two title cards and the last Library handoff in `library_recap_cue()`.
- **Camera release.** Edit the calls in `camera-settings.json`. For a behavior change, update `switches()` too. If you change the four spoken phrases in that file, run `python update_camera.py` to copy them into scene 17 and regenerate the Library voice and timings.
- **Other speech.** Edit the film’s `-lines.json` and `-order.json`. Vertical bars separate takes. Run `python voice.py Library SFU` to regenerate the WAVs, scripts and cue frames. Recheck phrase indices, movement, music, chapter starts and sample times in `verify.py` after retiming. Rebuild and verify the affected films.

Speech uses Kokoro `af_heart` at speed 1.045. Keep `kokoro.onnx` and `voices.bin` together here or in the parent directory. The original model files are `kokoro-v1.0.onnx` and `voices-v1.0.bin` from the kokoro-onnx model-files-v1.0 release. The expected hashes are in `models.sha256`. The cache in `takes/` is keyed by phrase. If you change the voice or speed, give it a fresh cache.

## Use the TypeScript examples

[panels.ts](panels.ts) brings together the sender, receiver, device and six-camera examples. Edit `code_stage.py` and `camera-settings.json`, then run `python snippets.py` or rebuild Library. A Library rebuild regenerates `panels.ts`. The production examples reference effect-cloudflare-webrtc revision `4f431fa`. With the library installed, `node --experimental-strip-types smoke.mjs` exercises the signaling and tile examples with simulated clients.

**What stays the same?** Alice calls `client.push(camera.broadcastTrack)` once for her camera. A readable can supply a replacement track to the existing sender. Her microphone uses a separate push. Bob passes a writable to `client.pull()` and subscribes to `received.track`. The three receiver panels share one scope. Install Bob’s listener before the server relays Alice’s first message. The short insert assumes its dedicated socket closes with the view.

**What changes on reconnect?** A and B stand in for session IDs. The example uses `cam` for a stable track name that defaults to a generated UUID. The `.get()` labels are snapshots. The metadata subscription delivers the current value immediately and then each change. Alice’s callback skips `undefined` while the session is down, so Bob’s app retains A until the callback sends B. The same pull can now deliver a new track.

**What does the app own?** The examples use an open, authorized WebSocket carrying validated camera metadata. The app supplies the relay, room policy, access checks and WebSocket reconnects. [camera-example.ts](camera-example.ts) demonstrates delayed opening, rebinding a replacement socket, checking incoming metadata and detaching listeners. The app’s server checks permission before calling `routeRealtimeRequest`. The helper adds the token before forwarding the request to Cloudflare. The library negotiates the browser’s peer connection and Cloudflare forwards the media.

**What does mute preserve?** Subscribe to `mic.localMonitorTrack` to analyze speech locally. `mic.stopBroadcasting()` retains capture, sends silence on the open push and lets Alice unmute without reopening the mic. For video, `await camera.release()` releases capture. The light goes out when nothing else holds the hardware. The browser generates black frames for the active camera push until `await camera.startBroadcasting()` reacquires it.

**What gets batched?** Six distinct camera addresses share one `tracks/new` POST here. The 32 brass sockets show the default batch limit. If Cloudflare requires an answer, the library sends it before the queued screen share takes its turn. Each pull has its own state and retry behavior.
