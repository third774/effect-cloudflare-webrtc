# T04 A screen share with no audio disables the source when it ends

- **Bugs:** BUG-49.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T04-screenshare`

## Files you own

- `src/effect/client/Screenshare.ts`
- `src/tests/Screenshare.test.ts`

Do not change `BroadcastTrack.ts` or `FallbackTracks.ts`. If the fix needs
a change there, stop and report.

## Read first

- 02: `#### BUG-49`.
- 01: SS-03 and BC-10.
- 04: "Screen share".
- `src/effect/client/Screenshare.ts`: the `audio` and `video` broadcast
  tracks and the `capture` stream.
- `src/effect/client/BroadcastTrack.ts`: where `disableSource` runs when the
  content stream ends.

## The problem

When the capture has no audio track, the audio content is
`capture.pipe(Stream.switchMap(() => fallbackAudio))`. The fallback stream
never ends, so the audio content stream does not end when the capture
ends. `disableSource` runs only when a content stream ends. If the video
content is not running (for example `video.stopBroadcasting()` with no
monitor), the user ends the share in the browser, and `isSourceEnabled`
stays `true`.

## Required behavior

- When the capture ends, the audio content stream ends too, also when the
  capture has no audio track. Then `isSourceEnabled` becomes `false`, as
  SS-03 says.
- While the capture runs and has no audio, the audio content still gives
  the fallback track (no change).
- A capture that has audio behaves as today.

## Suggested approach

The audio content of a capture with no audio is the fallback stream until
the capture ends. Find the signal that shows the end of the capture (how
the video content ends today), and end the fallback stream with it (for
example `Stream.interruptWhen` or `Stream.takeUntil` with an effect that
waits for the end). Read the Effect 4 source of the function that you use.

## Tests

- `"BUG-49 a screen share with no audio disables the source when it
ends"`: a capture with a video track and no audio track. Stop the video
  broadcast so that the video content does not run. End the video track
  (the user stops the share). `isSourceEnabled` becomes `false`.
- `"BUG-49 a screen share with no audio sends the fallback audio while it
runs"` (if no test covers this yet).
