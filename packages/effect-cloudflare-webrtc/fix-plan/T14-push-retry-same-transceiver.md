# T14 A failed push is tried again with the same transceivers

- **Bugs:** BUG-57 (the defect that T13 found on the real SFU).
- **Depends on:** T02, T09, T13 (merged). It runs at the same time as T12.
  T12 adds spans and logs in the same files; the manager merges the two.
- **Branch:** `fix/T14-push-retry-same-transceiver`

## Files you own

- `src/effect/client/internal/Negotiator.ts` (the push resolver, `PushInput`)
- `src/effect/client/PartyTracks.ts` (only `publishOnce` and the
  `Retrying` state of a push)
- `src/tests/Negotiation.test.ts`, `src/tests/Push.test.ts`
- `src/tests/fakes/FakeWebRtc.ts` (add only)

## Read first

- 02: `#### BUG-57`. Then the T13 result below.
- `src/effect/client/internal/Negotiator.ts`: `pushResolver`, `recover`,
  `acquireRequest` (T09), the close resolver (the parked transceiver).
- `src/effect/client/PartyTracks.ts`: `publishOnce`, `publishOn` (the
  `Retrying` state and `resolved.trackRetry`).
- `live/run.ts`: the scenario "BUG-57 a failed push".

## What T13 found

The live test answers the first `tracks/new` with 503
`temporarily_unavailable_error`. Today the push resolver does a rollback,
stops the new transceiver, and fails the entry. The push is tried again on
the same session with a new transceiver. The retry fails in all three
engines:

- Chromium and WebKit: after the rollback the stopped transceiver keeps the
  JS `mid` "1". The new transceiver has `mid === null`, but the offer has
  `a=mid:1` for it. The request sends `"mid": ""`, and the SFU answers 406
  `invalid_params` ("Missing mid in track").
- Firefox: the offer keeps the stopped transceiver as `m=video 0 ...
a=inactive` with no `a=mid`. The SFU answers 400
  `invalid_session_description`.

A transceiver that was never negotiated must not be stopped: each later
offer of the session is then refused. A Playwright probe showed that an
offer of the same transceiver after a rollback is valid in all engines
(one m-section, `mid` 1).

## Required behavior

1. **Retry inside the batch.** When the exchange of a push batch fails and
   `errorAction(error)` is `"Retry"`: do the rollback, wait for the next
   delay of `config.trackRetry`, and run the exchange again with the same
   transceivers (a new `createOffer`, and the `mid` values read again from
   the transceivers after `setLocalDescription`). Keep the queue permit
   during the wait, so that no other offer contains these transceivers. Try
   at most `pushExchangeRetries = 3` times (a named constant next to
   `closeRetries`).
2. **Retrying state.** The push must still show `Retrying` with the error
   and the attempt number during these retries. Add a callback to
   `PushInput`, for example `onRetry: (error, attempt) => Effect<void>`,
   and call it before each wait. `publishOnce` gives a callback that sets
   the `Retrying` state. It must not fail and must not block.
3. **When the retries end, or the error is not `"Retry"`:**
   - `"ReplaceSession"`: as today (`recover` replaces the session). Do not
     stop the transceivers; the session closes its peer connection.
   - `"Retry"` after the last attempt, and `"Fail"`: do the rollback, do
     not stop the transceivers, and replace the session with
     `fail(unknown("tracks/new")(error))`, because the session cannot make
     a valid offer with these transceivers. Complete each entry with an
     error whose action is `"ReplaceSession"` for the retry case (for
     example the same `NegotiationOutcomeUnknown`), so the push waits for
     the new session. For `"Fail"`, complete each entry with the original
     error, so the push becomes `Failed`. Write a short comment that says
     why the transceivers are not stopped.
4. **Interruption (T09).** If all entries are abandoned during the retries,
   continue anyway. `acquireRequest` closes a late `mid`. Do not change
   `acquireRequest`.
5. Do not change the per-track error path (a track result with an
   `errorCode` after a successful exchange). Those transceivers were
   negotiated, so `stop()` is correct there.
6. The BUG-57 order stays: never `stop()` a transceiver before the rollback.
7. Remove the comments and tests that describe the old stop-and-retry path.
   The test `"BUG-57 a failed push rolls back before it stops its
transceivers"` asserts the old path. Change it to the new behavior.

## Tests

- `"BUG-57 a failed push is tried again with the same transceiver"`: the
  fake SFU answers the first `tracks/new` with 503. The second `tracks/new`
  has the same `mid`, `addTransceiver` was called one time, no transceiver
  was stopped, and the push becomes `Published` on the same session.
- `"BUG-57 the push shows Retrying during the retry in the batch"`.
- `"BUG-57 after the last retry the session is replaced and the push is
sent on the new session"`.
- `"BUG-57 a push that fails with a Fail error replaces the session and
fails"`: also check that another push on the old session is sent again on
  the new session.

## Live check

`live/.env` is in your worktree. It holds secrets: never print, cat, grep,
or log it. Run `npm run live` at the end. Report the result of each
scenario and browser. The scenario "BUG-57 a failed push" must pass in
Chromium, Firefox, and WebKit. If it does not pass, report the API events
and the offer, as T13 did.
