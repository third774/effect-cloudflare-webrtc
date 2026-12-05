# effect-cloudflare-webrtc wiki

> **Historical design notes.** Device capture changed after these proposals.
> For `acquire`, `release`, and the current broadcast controls, see the
> [plain API](../../../README.md#muting-the-microphone-and-turning-off-the-camera)
> and [Effect API](../docs/effect-api.md#microphone-and-camera).

This wiki records the design and the progress of the rebuild of `partytracks`
on [Effect](https://effect.website). The new package is `effect-cloudflare-webrtc`.
When the work is complete and approved, it replaces `packages/partytracks`.

**Status: all 18 phases of [08](./08-implementation-plan.md) are done: the
Effect API, the plain API, the React hooks, and the server. The live tests
pass on a real SFU in three browser engines. Checkpoints B and C (your
manual tests and your approval) are open. `partytracks` is not replaced.**

**A review on 2026-12-02 found BUG-34 to BUG-57 in
[02](./02-known-issues.md#part-2-effect-cloudflare-webrtc). On 2026-12-03 all of
them were fixed, and the fixes are on `main`. BUG-56 is not a defect. The
live tests pass on a real SFU in three browser engines. The only open issue
is BUG-50, which is deferred.**

## Pages

| Page                                                      | Contents                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [01 Current behavior](./01-current-behavior.md)           | Each behavior of the RxJS implementation, with an ID and a carry-over decision.             |
| [02 Known issues](./02-known-issues.md)                   | Bugs and hazards in the RxJS implementation, and open issues in `effect-cloudflare-webrtc`. |
| [03 RxJS to Effect](./03-rxjs-to-effect.md)               | Which Effect module replaces each RxJS pattern, and the risks of the change.                |
| [04 Effect API](./04-api-effect.md)                       | Proposed API for Effect applications.                                                       |
| [05 Plain API](./05-api-plain.md)                         | Proposed API for applications that do not use Effect.                                       |
| [06 Decisions and open questions](./06-open-questions.md) | The decisions that were made, and the questions that are open.                              |
| [07 Spike results](./07-spike-results.md)                 | The results of the spikes, and facts from the SFU documentation.                            |
| [08 Implementation plan](./08-implementation-plan.md)     | The phases, the checkpoints, and the test strategy.                                         |

## Goals

1. Remove RxJS. Build the core on Effect.
2. Keep all the work that `partytracks` does for the application today
   (see [01](./01-current-behavior.md)). Exact conformance is not necessary.
   Known bugs are corrected (see [02](./02-known-issues.md)).
3. Supply two APIs:
   - an Effect API, for Effect applications
   - a plain JavaScript API, which does not show Effect types to the caller
4. Keep the property that made Observables better than Promises: the
   application does not have to know when a device, a track, or a peer
   connection is replaced.

## Sources

- RxJS implementation: `packages/partytracks/src` at commit `f0a2e97`.
  Line numbers in this wiki refer to that commit.
- Effect version examined: `effect@4.1.7` (the `latest` tag on 2026-12-01).
  The API sketches use names that exist in that version. Each sketch is a
  proposal, not compiled code.

## Rules for this wiki

- Each behavior in [01](./01-current-behavior.md) has a stable ID
  (for example `PUSH-04`). Use the ID in tests, commits, and discussions.
- Each issue in [02](./02-known-issues.md) has an ID (`BUG-nn`). Add new
  issues of `effect-cloudflare-webrtc` to its Part 2, with the next free ID.
- When a decision is made, record it in
  [06 Decisions and open questions](./06-open-questions.md) and update the
  page that it changes.
- When implementation starts, add a status column to the behavior tables.

## Terms

| Term            | Meaning                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| SFU             | Cloudflare Realtime SFU. The server that receives pushed tracks and sends pulled tracks.               |
| Session         | One `RTCPeerConnection` and its SFU `sessionId`. They are always replaced together.                    |
| Push            | Send a local `MediaStreamTrack` to the SFU. The result is `TrackMetadata`.                             |
| Pull            | Receive a remote track from the SFU. The input is `TrackMetadata`. The result is a `MediaStreamTrack`. |
| Content track   | The real track from a device or a screen capture.                                                      |
| Fallback track  | A silent audio track or a black video track that is sent when the content is not broadcast.            |
| Broadcast track | The track that the application pushes. It changes between the content track and the fallback track.    |
| Monitor track   | A local track that stays on the content while the source is enabled (for "talking while muted").       |
