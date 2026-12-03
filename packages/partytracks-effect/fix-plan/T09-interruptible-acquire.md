# T09 Push and pull acquisition can be interrupted

- **Bugs:** BUG-42. Part 1: BUG-21 (keep its fix).
- **Depends on:** T02, T08a, T08b (merged into the integration branch).
  Wave 2.
- **Branch:** `fix/T09-interruptible-acquire`

## Files you own

- `src/effect/client/PartyTracks.ts` (`publishOnce`, `pullOnce`)
- `src/effect/client/internal/Session.ts` (the pull `RcMap` lookup)
- `src/effect/client/internal/Negotiator.ts` (only if the batch needs a
  change, see item 3)
- `src/tests/Push.test.ts`, `src/tests/Pull.test.ts`,
  `src/tests/Negotiation.test.ts`, `src/tests/plain/react.test.ts`

## Read first

- 02: `#### BUG-42`, Part 1 `#### BUG-21`.
- 03: RISK-3. 05: the React section (Strict Mode). 08: the Strict Mode
  test. 04: push and pull (close behavior).
- `src/effect/client/MediaDevices.ts`: `acquireMediaStream`. It is the
  pattern to copy: `uninterruptibleMask`, `forkDetach`, `restore(join)`,
  `onInterrupt` that cleans up the late result.
- `node_modules/effect/src/Request.ts`, `RequestResolver.ts`, and the
  request code in `node_modules/effect/src/internal/` : what happens to a
  request entry when the fiber that made the request is interrupted before
  the batch runs.

## The problem

`publishOnce` and the pull `RcMap` lookup put `negotiator.push` and
`negotiator.pull` in the acquire step of `Effect.acquireRelease`. The
acquire step cannot be interrupted. Thus the batch delay, the wait for the
queue, the HTTP request (up to `negotiationTimeout`), the SDP calls, and
the wait for a stable signaling state all run before an interruption takes
effect. Probes showed:

- After the session failed during a `tracks/new`, the push on the new
  session started after about 5 s, not after about 260 ms.
- `handle.close()` during a `tracks/new` took about 5 s.
- React Strict Mode with a session that is already open: the SFU got one
  `tracks/new` with two tracks, then one `tracks/close`.

The `acquireRelease` is there for BUG-21: a push that is interrupted after
its `mid` is set must still be closed.

## Required behavior

1. Interrupting a push or a pull in `Negotiating` (scope close, a new
   session, new pull metadata) takes effect immediately. It does not wait
   for the HTTP request or the SDP calls.
2. BUG-21 stays fixed: if the request was sent, and its result arrives
   after the interruption with a `mid`, that track is closed on the SFU
   (`negotiator.close(mid)`) in the background, on the session scope.
3. If the interruption comes before the batch is sent, the request is not
   in the batch: the SFU does not get the track. If Effect 4 does not
   remove an interrupted entry from a pending batch, find the smallest
   change that does it (for example a check in the resolver that skips an
   entry whose requester was interrupted, with `Deferred` or a flag in the
   input). If no safe method exists, keep 1 and 2, and report.
4. The pull `RcMap` entry: the same rules. Two pulls of one track still
   share one transceiver.

## Tests

- `"BUG-42 closing a push during negotiation does not wait for the
response"`: the fake SFU holds `tracks/new`. Close the handle. The close
  ends without a clock advance of the request time.
- `"BUG-42 a push interrupted after the request is sent is closed when the
response arrives"`: then the SFU answers. One `tracks/close` with that
  `mid` follows.
- `"BUG-42 a push interrupted before the batch is sent is not sent"`.
- `"BUG-42 a push starts on the new session without a wait for the old
request"`.
- The same two main cases for a pull.
- `"BUG-42 React Strict Mode on an open session sends one track"` in
  `react.test.ts`: open the session first (a mounted component that pushes
  one track), then mount a second component in `StrictMode`. The SFU gets
  one `tracks/new` with one track for it, and no `tracks/close`. Read the
  test "Strict Mode" that is there (it passes today only because
  `sessions/new` is not complete during the double mount).

## Not in this task

- Commands during `Negotiating`: T10.
