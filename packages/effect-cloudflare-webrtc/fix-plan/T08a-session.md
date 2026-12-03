# T08a Session: permanent errors, and stability as one connected period

- **Bugs:** BUG-35, BUG-37. Part 1: BUG-07, BUG-11.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T08a-session`

## Files you own

- `src/effect/client/internal/Session.ts`, **only** `oneSession` (the
  connection-state handling and the end of the session), `attempt`,
  `supervise`, and the `RcRef`. Do not change the pull `RcMap`,
  `pullInputs`, or `ActiveSession` (T09 and T10 change them later).
- `src/tests/Session.test.ts`

Do not change `errorAction.ts` (T02 owns it). Import `errorAction` and use
it.

## Read first

- 02: `#### BUG-35`, `#### BUG-37`, Part 1 `#### BUG-07`, `#### BUG-11`.
- 06: the Q-08 decision row and the Q-08 table.
- 04: "Session state" and "Configuration" (`sessionRetry`,
  `sessionStableAfter`, `iceDisconnectedTimeout`).

## Decision (made by the manager)

The Q-08 table is the newer decision. A permanent error of session creation
gives `Failed` immediately, also with the default `sessionRetry` policy
that never ends. The manager changes the wiki rows that say "retry
forever". Write the text that you propose in your report.

## Item 1: BUG-35 session creation uses the error table

Today `oneSession` changes each `ApiError` of `api.newSession` and
`api.iceServers` to `SessionEnded({ stable: false })`, and `supervise`
retries with `sessionRetry` only. `unauthorized`, `not_found`, and
`invalid_params` are tried again forever.

Required:

- When session creation (`api.newSession` or `api.iceServers`) fails with
  an `ApiError` and `errorAction(error)` is `"Fail"`, the state becomes
  `{ _tag: "Failed", error }`. No more attempts. Log the error one time
  (warning or error, as the nearby code does).
- When `errorAction(error)` is `"Retry"` or `"ReplaceSession"`, the
  behavior is as today (`Reconnecting`, then retry with `sessionRetry`).
  `ApiAuthRedirect` maps to `"Retry"`; keep that (Q-12).
- After `Failed`, when all uses of the session end and the idle time has
  passed, the `RcRef` releases. A later push or pull starts a new session
  from attempt 1. Confirm this with a test. If it does not work, fix it.
- Model the end of an attempt as a tagged union if that makes it clear
  (for example "ended, stable or not" and "permanent failure"). Do not use
  a boolean and an error together for three cases.

## Item 2: BUG-37 stability is one connected period with no break

Today `connectedAt` is set at the first `connected` state and never reset.
`stable` is the time from the first connection to the end of the session.

Required:

- A session is stable when its connection state stayed `connected` with no
  break for at least `config.sessionStableAfter`.
- If the connection leaves `connected` and comes back, the time starts
  again.
- If one period reached `sessionStableAfter`, the session is stable, also
  if a later period is short. (The session had worked. The retry delay
  goes back to its first value.)
- Use `Clock` or a timer fiber (for example: at `connected`, fork a sleep of
  `sessionStableAfter` that sets a `stable` flag; when the state leaves
  `connected`, interrupt it). Use the session scope for the fiber.

## Tests

- `"BUG-35 an unauthorized sessions/new gives Failed"`: the fake SFU
  answers `sessions/new` with 401 and `unauthorized`. One request. The
  state is `Failed` with that error. Advance the clock by 60 s: no other
  request.
- `"BUG-35 a not_found of the ICE server request gives Failed"`.
- `"BUG-35 a 503 of sessions/new is tried again"`.
- `"BUG-35 after Failed and the idle time, a new push starts a new
session"`.
- `"BUG-37 a session that connects and disconnects is not stable"`:
  `sessionStableAfter` 10 s. Connected 5 s, disconnected, connected 6 s,
  then the connection fails. The next retry delay is the second delay of
  the policy, not the first.
- `"BUG-37 a session connected for sessionStableAfter is stable"`.

## Not in this task

- What a push or a pull does when the session is `Failed`. T08b does it.
