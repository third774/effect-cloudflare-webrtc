# T02 Negotiator: per-track errors, close errors, rollback order, time limits

- **Bugs:** BUG-39, BUG-44, BUG-57, BUG-34 (the Negotiator part), and the
  first item of Part 2 "Other" (no test for a negotiated close that is
  tried again). Part 1: BUG-11, BUG-22.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T02-negotiator`

## Files you own

- `src/effect/client/internal/Negotiator.ts`
- `src/effect/client/internal/errorAction.ts`
- `src/tests/Negotiation.test.ts`
- `src/tests/errorAction.test.ts`

Do not change `src/effect/client/PartyTracks.ts` or
`src/effect/client/internal/Session.ts`. Other tasks change them now.

## Read first

- 02: `#### BUG-39`, `#### BUG-44`, `#### BUG-57`, `#### BUG-34`, Part 2
  `### Other`, and Part 1 `#### BUG-22`.
- 06: Q-08 (the table of SFU errors) and Q-24.
- 04: the push section (the order rollback, then stop) and the close
  behavior.
- 07: the close of the last transceiver.
- SFU error codes:
  https://developers.cloudflare.com/realtime/sfu/observability/error-codes/

## Item 1: BUG-39 a per-track `ReplaceSession` error replaces the session

Today the push and pull resolvers fail only the request entry with a
`TrackError` when the per-track result has an error code. When
`errorAction(trackError)` is `"ReplaceSession"` (for example per-track
`session_error` or `invalid_session_description`), `PartyTracks` sets
`WaitingForSession`, but the session stays `Open`, so the track waits
forever.

Required:

- In the push resolver and in the pull resolver: if a per-track error has
  the action `"ReplaceSession"`, the entry fails with the `TrackError` (as
  today), and the session is replaced. Call `fail(...)` one time for the
  batch, not one time for each entry.
- `fail` takes a `SessionError`. A `TrackError` is not a `SessionError`.
  Wrap it the same way as the `TransceiverNotFound` case in the pull
  resolver: `unknown("tracks/new")(trackError)`.
- Other per-track errors behave as today.

Tests (in `Negotiation.test.ts`, with the fake SFU):

- `"BUG-39 a per-track session_error of a push replaces the session"`: the
  first `tracks/new` gives a per-track `session_error`. A second
  `sessions/new` follows, and the push becomes `Published` on the new
  session.
- The same for a pull, with `invalid_session_description`.

## Item 2: BUG-44 `close_track_error` means "the track is closed"

Q-08: `close_track_error` → "The track is closed. No error."

Required:

- A `tracks/close` request that fails with `ApiResponseError` and
  `errorCode: "close_track_error"` is not tried again, writes no warning,
  and the close completes. Write a `logDebug` line if you want a trace.
- A negotiated close response that has per-track `close_track_error` errors
  and no `sessionDescription`: the close completes with no session
  replacement. Roll back the local offer if the signaling state is
  `have-local-offer`, so that the next negotiation starts from `stable`.
  If the rollback fails, replace the session (as `recover` does today).
- Find the right place for this rule. The close path is the only user of
  the rule. Do not change the action of other codes. If you add
  `close_track_error` to `actionByErrorCode`, explain why in your report.

Tests:

- `"BUG-44 a close_track_error response is not tried again"`: one
  `tracks/close` request only, no warning in the log (use a test logger),
  the session stays `Open`.
- `"BUG-44 a negotiated close with per-track close_track_error does not
replace the session"`: two pushed tracks, close one, the SFU answers with
  per-track `close_track_error` and no `sessionDescription`. No second
  `sessions/new`. The signaling state is `stable` after the close. A later
  push succeeds.
- `errorAction.test.ts`: add a case if you change the table.

## Item 3: BUG-57 roll back before you stop the transceivers

Today a failed push exchange calls `transceiver.stop()` on each new
transceiver, then `recover(...)` does the rollback. 04 says: rollback, then
stop.

Required: after a failed push exchange, call `recover(error)` first, then
stop the transceivers that the batch added, then fail the entries.

Test: `"BUG-57 a failed push rolls back before it stops its transceivers"`.
The fake WebRTC has no "stopping" state, so record the order of the calls
(for example with a spy on `setLocalDescription({ type: "rollback" })` and
on `stop`). Add a small spy helper to the fakes only if necessary (additive
only).

## Item 4: BUG-34 time limits inside the queue

The queue has a time limit for the HTTP requests (T01 adds the body) and for
`waitForStableSignalingState`, but not for the browser calls.

Required:

- Each call of `sdp(step, call)` has the time limit
  `config.negotiationTimeout`. When it is reached, the call fails with
  `NegotiationOutcomeUnknown({ step, cause: "The <step> call did not end" })`
  (or a similar text). The existing failure path then replaces the session
  and releases the queue.
- `transceiver.sender.replaceTrack(null)` of the parked transceiver in the
  close resolver has the same time limit. When it is reached, continue the
  close (the call is best effort today).

Tests:

- `"BUG-34 a createOffer that does not end releases the queue"`: make the
  fake `createOffer` never resolve for the first push. Advance the
  `TestClock` past `negotiationTimeout`. The push fails, the session is
  replaced, and a push on the new session becomes `Published`.
- `"BUG-34 a replaceTrack(null) that does not end does not block the
close"`.

## Item 5: a negotiated close that is rolled back and tried again

Test: `"BUG-22 a negotiated close that the SFU refuses one time is tried
again"`. Push two tracks. Close one. The SFU answers the first
`tracks/close` with HTTP 503 and `temporarily_unavailable_error`, then
accepts the second. Expected: a rollback after the first answer, a second
`tracks/close` with a new offer that has the same `mid`, the session stays
`Open`, and the other track is still published.

If this test shows a defect (for example the second offer does not have the
`mid`, because the transceiver was stopped in the first attempt), fix it in
`Negotiator.ts` and describe it in your report.

## Not in this task

- The SFU behavior of BUG-56 (several last tracks in one batch). T13 tests
  it on a real SFU. Do not change the parking logic.
- `partytracks_session_token_invalid`: keep `ReplaceSession`. The manager
  changes the Q-08 table.
