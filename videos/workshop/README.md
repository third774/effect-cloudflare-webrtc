# The Little Signal Workshop · Fourth cut

The two films stand alone. Both use the same portrait of Alice to mark a frame of video. Follow the portrait along the blue yarn and watch where it gets copied. The yellow ticket in the Library film carries only the details needed to find a track.

| Movie | Runtime | Frames | Chapters | English cues |
|---|---:|---:|---:|---:|
| [Push & Pull · effect-cloudflare-webrtc](Workshop-4-Library.mp4) | 4:24.542 | 6,349 | 16 | 92 |
| [Five viewers. Five uploads? · Cloudflare Realtime SFU](Workshop-4-SFU.mp4) | 1:34.458 | 2,267 | 10 | 31 |

Each MP4 contains 1600 × 900 H.264 picture at 24 fps, 48 kHz stereo AAC, chapters and a selectable English subtitle track. Players choose subtitle styling and whether to show the track initially. Matching SRT files are provided for players that need a sidecar.

## Find a shot

[Edit-list.md](Edit-list.md) gives the start, end, scene ID, renderer function and narration for each scene. The two digits after the dot in that list count frames. The times below are elapsed minutes and seconds.

| Film | Jump to | What to watch |
|---|---:|---|
| Library | 0:31 | Alice’s app sends a ticket to Bob. At 0:48 the video comes through Cloudflare. |
| Library | 0:50 | Bob creates one pull, updates its writable address and subscribes to its track. |
| Library | 1:02 | Request both devices together or ask separately. |
| Library | 1:23 | Alice sees her local preview while the broadcast sends black frames. |
| Library | 1:39 | The selector moves to the laptop and back when Alice reconnects the USB webcam. |
| Library | 2:06 | The local mic meter moves while Bob receives silence. The app can detect speech and warn Alice. |
| Library | 2:30 | The webcam light goes out. Black frames still travel from Alice to Bob. |
| Library | 2:43 | Blue offer and answer notes pass through the app’s server. |
| Library | 3:08 | Six pulls share a request. The screen share waits its turn and the fifth tile can retry independently. |
| Library | 3:33 | Alice loses her WebRTC session. Compare her new ticket at 3:51 with Bob’s old one at 3:58. |
| Library | 4:06 | Alice leaves the call. The three stages recap who does what. |
| SFU | 0:18 | One portrait enters the SFU and five leave it. Alice waves before her viewers see the wave. |
| SFU | 0:26 | The cutaway reveals one logical SFU. Chicago, London and Tokyo illustrate possible routes and travel times. |
| SFU | 0:49 | One copy crosses the Atlantic. Three leave London. A separate branch grows toward Tokyo. |
| SFU | 1:05 | The app’s control panel shows who can push each track and who subscribes. The SFU delivers the tracks. |
| SFU | 1:15 | Bob’s microphone has its own distribution tree. Follow the gold note to Alice and the cat in Tokyo. |
| SFU | 1:24 | The cat switches to video only. The unused gold branch winds back to London. Alice still hears Bob and both Tokyo viewers still see Alice. |

## Rebuild on macOS

Run these commands inside `videos/workshop` after [setting up the environment](../README.md). They replace the matching local exports. Pass just `Library` or `SFU` to rebuild and check one film.

```sh
source ../.venv/bin/activate
sh rebuild.sh Library SFU
python verify.py Library SFU
```

A fresh workspace needs Python 3.12 with the packages in `requirements.txt`, FFmpeg with libx264, ffprobe, Georgia Bold, Menlo and Arial Rounded Bold. Arial Bold is used for the phone proofs. A normal rebuild uses the included dry WAVs and timing files.

The renderer holds each pose for two frames, with a single exposure at the end of odd-length scenes. One frame spans 1,000 dry voice samples at 24 kHz. `music.py` creates the score and mix. `finish.sh` normalizes to a target of −16 LUFS and combines the streams and chapters. The picture uses limited-range BT.709.

`verify.py` decodes the exports, checks frame counts, color tags, audio format, chapter boundaries, subtitle text and timing. It measures loudness and true peak, then checks sync against the dry recording near the middle of each phrase. The allowed offset is 1 ms. The sync check uses the encoded audio downmixed to mono.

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
python workshop.py SFU checks 4:.67 4:.84 8:.79 10:.37 10:.65 62:.30 62:.65 62:.90 11:.94 12:.35 12:.60 12:.82
python workshop.py SFU proof
```

The first two commands save the posters as `Library-0.png` and `SFU-60.png`. The other commands create `Library-17.png`, the two `-checks.jpg` sheets and `SFU-proof.jpg`.

- **Picture.** The puppet sheets, props and sets are in `assets/`. See `reference/` and `prompts.txt` for the visual development material. `puppet_parts.py` hinges the paws and tail. Its pivots depend on the current trimmed sprites.
- **Movement and sound.** Edit `device_cues.py` and `sfu_cues.py` to move related props and sound effects together. Marks are local frames. In Library scene 24 the clock compresses the seven-second ICE disconnect timeout. The gaps of 250 ms, 500 ms and one second play at real speed. The default backoff tops out at ten seconds.
- **App control panel.** In `workshop.py`, edit `app_panel()` for the track and subscription switches in SFU scene 62. Blue yarn carries Alice’s video. The gold yarn stops at Bob’s switch until he turns on his microphone in scene 11.
- **Routes.** `sfu_yarn.py` draws the yarn, arrows, portrait and note. In `workshop.py`, edit `fan()`, `net()` and `listener()` for SFU paths and `media_path()` for the Library handoff. The second gold note in scene 12 reaches Alice on the two-note musical cue.
- **Captions.** Edit `FIRST_LINES` for wrapping and `split_take()` for pauses within a take. `captions.py` also holds the chapter titles, the lengths of the two title cards and the last Library handoff in `library_recap_cue()`.
- **Camera release.** Edit the calls in `camera-settings.json`. For a behavior change, update `switches()` too. If you change the narration in that file, run `python update_camera.py` to copy it into scene 17. It then tries to rebuild the Library narration from the cache.
- **Other speech.** Edit the film’s `-lines.json` and `-order.json`. Vertical bars mark phrase boundaries for captions and animation. Recheck phrase indices, movement, music, chapter starts and sample times in `verify.py` after retiming. Rebuild and verify the affected films.

### Regenerate narration

Both films use Deepgram Aura-2’s English Thalia voice through Cloudflare Workers AI. The `SPEAKER` setting in `voice.py` selects the voice. `voice.py` requests each scene as a single reading. It uses Whisper word times and pauses in the recording to locate phrase boundaries. When Whisper's transcript does not match the script, `--generate` requests another take, up to four. Each take has its own cache entry.

Run `python voice.py Library SFU` to rebuild the dry WAVs, scripts and cue frames from `takes/aura/`. This command works offline and stops if a recording or transcript is missing. The cache is local to your workspace.

To **pay for missing recordings and transcripts**, run `python voice.py --generate Library SFU`. Pass only the film you edited to limit the requests. This requires an authenticated Cloudflare CLI, `npx` and FFmpeg. The script uses `npx --yes cf@1.0.0-beta.5` for binary Aura-2 audio and the installed `cf` for Whisper timestamps. Check the new recording and timings before you rebuild the movie.

## Use the TypeScript examples

[panels.ts](panels.ts) brings together the sender, receiver, device and six-camera examples. Edit `code_stage.py` and `camera-settings.json`, then run `python snippets.py` or rebuild Library. A Library rebuild regenerates `panels.ts`. With the workspace library installed, `node --experimental-strip-types smoke.mjs` exercises the signaling and tile examples with simulated clients.

**What stays the same?** Alice calls `client.push(camera.broadcastTrack)` once for her camera. A readable can supply a replacement track to the existing sender. Her microphone uses a separate push. Bob passes a writable to `client.pull()` and subscribes to `received.track`. The three receiver panels share one scope. Install Bob’s listener before the server relays Alice’s first message. The short insert assumes its dedicated socket closes with the view.

**What changes on reconnect?** A and B stand in for session IDs. The example uses `cam` for a stable track name that defaults to a generated UUID. The `.get()` labels are snapshots. The metadata subscription delivers the current value immediately and then each change. Alice’s callback skips `undefined` while the session is down, so Bob’s app retains A until the callback sends B. The same pull can now deliver a new track.

**What does the app own?** The examples use an open, authorized WebSocket carrying validated camera metadata. The app supplies the relay, room policy, access checks and WebSocket reconnects. [camera-example.ts](camera-example.ts) demonstrates delayed opening, rebinding a replacement socket, checking incoming metadata and detaching listeners. The app’s server checks permission before calling `routeRealtimeRequest`. The helper adds the token before forwarding the request to Cloudflare. The library negotiates the browser’s peer connection and Cloudflare forwards the media.

**What does mute preserve?** Subscribe to `mic.localMonitorTrack` to analyze speech locally. `mic.stopBroadcasting()` retains capture, sends silence on the open push and lets Alice unmute without reopening the mic. For video, `camera.stopBroadcasting()` sends black frames on the open push. In this scene, no local preview is open, so the camera stops. If a preview is open, capture continues until the last preview closes or Alice resumes broadcasting.

**What gets batched?** Six distinct camera addresses share one `tracks/new` POST here. The 32 brass sockets show the default batch limit. If Cloudflare requires an answer, the library sends it before the queued screen share takes its turn. Each pull has its own state and retry behavior.
