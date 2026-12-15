# The Little Signal Workshop

The [library film](workshop/Workshop-4-Library.mp4) and [SFU film](workshop/Workshop-4-SFU.mp4) are the fourth cut. Open either MP4 directly after checkout. The editable production is in [workshop](workshop/README.md). See the [scene index](workshop/Edit-list.md) for timing and narration.

## Run the streaming player

From the repo root with Python 3, FFmpeg (including libx264) and ffprobe on your PATH, run

```sh
sh videos/player/encode.sh
python3 -m http.server 8754 --bind 127.0.0.1 --directory videos/player/dist
```

Open [the local player](http://127.0.0.1:8754/). The script builds and decodes three renditions of each film, writes the master playlists, and extracts captions, chapters and thumbnails. The generated files under `dist/` are ignored. Edit the HTML or JavaScript in `player/` and copy the changed files to `dist/` for a quick refresh. Re-run the encoder if a film changes.

The [hosted player](https://little-signal-workshop-films.bushymangrove6.chatgpt.site) is a separate deployment. Pushing this branch does not update it. The player uses native HLS when available and the bundled light build of [hls.js 1.4.10](https://github.com/video-dev/hls.js/tree/v1.4.10) otherwise. See the [license](player/LICENSE.txt).

### Playback issue to investigate

Playback stalled after a while on airplane Wi-Fi. The cause is unconfirmed. Data Saver selects the 360p playlist directly. Auto uses the master playlist. Check which playback engine is active, the buffered time ahead, and responses for the next four-second fragments at the point of failure. The 16–24 second buffer settings in `player.js` apply only to hls.js. A fatal error currently requires a manual retry.

## Edit the films

For a fresh macOS setup, run from the repo root

```sh
cd videos
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r workshop/requirements.txt
cd workshop
python workshop.py Library proof
python workshop.py SFU proof
```

See [the production guide](workshop/README.md) for fonts, rendering and verification. The dry narration WAVs are included. Only new speech needs the model files. To fetch them from the release while in `videos/workshop`, run

```sh
base=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
curl -fL "$base/kokoro-v1.0.onnx" -o kokoro.onnx
curl -fL "$base/voices-v1.0.bin" -o voices.bin
shasum -a 256 -c models.sha256
```

To exercise the TypeScript teaching examples against this checkout, use a Node version with TypeScript stripping and run from the repo root

```sh
pnpm install --frozen-lockfile
pnpm build:packages
mkdir -p videos/workshop/node_modules
ln -s ../../../packages/effect-cloudflare-webrtc videos/workshop/node_modules/effect-cloudflare-webrtc
node --experimental-strip-types videos/workshop/smoke.mjs
```

Create the local package link only once per checkout.
