# T08b Push and pull states: a failed session, a final `Failed`, counters, poll interval

- **Bugs:** BUG-36, BUG-41, BUG-45, BUG-46. Part 1: BUG-11, BUG-13.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T08b-push-pull-state`

## Files you own

- `src/effect/client/PartyTracks.ts`, **except** the objects that `push` and
  `pull` return and the `PartyTracks.of(...)` call (T07 changes them now).
  You own: `openSession`, `waitForSentData`, `publishOnce`, `publishOn`,
  `waiting`, `publisher`, the source fiber, `pullOnce`, `pullOn`,
  `targets`, `puller`, the metadata fiber, `pushStream`, `pullStream`, and
  the state types at the top of the file.
- `src/effect/client/Errors.ts` (add only)
- `src/effect/client/index.ts` (add exports only)
- `src/client/types.ts` (if the plain types repeat the state types)
- `src/tests/Push.test.ts`
- `src/tests/Pull.test.ts`
- `src/tests/Streams.test.ts`

Do not change `Session.ts` (T08a) or `errorAction.ts` (T02).

## Read first

- 02: `#### BUG-36`, `#### BUG-41`, `#### BUG-45`, `#### BUG-46`, and Part 1
  `#### BUG-11`, `#### BUG-13`.
- 04: "Push", "Pull", "Stream convenience" (the states, and "Failed: no
  more attempts are made").
- 01: PUSH-06.

## Item 1: BUG-36 a failed session reaches the pushes and pulls

Today `openSession` maps the session state `Failed` to `Option.none()`, the
same value as "no session yet". Each push and pull stays in
`WaitingForSession` forever, and `pushStream` and `pullStream` never fail.

Required:

- When the session state becomes `Failed`, each push and pull goes to its
  `Failed` state. The error says that the session failed, and it holds the
  `SessionError`.
- Add a tagged error for this in `Errors.ts`, for example
  `class SessionFailed extends Schema.TaggedError<SessionFailed>()(
"SessionFailed", { error: ... })`, in the style of the other errors.
  Add it to the `Failed` error type of `PushState` and `PullState`, and to
  the error type of `pushStream` and `pullStream`. Prefer not to add it to
  `PushError` and `PullError`, because those are the errors of one attempt
  and they go to `errorAction` (which T02 owns). If you must add it there,
  say why.
- Export the new error from `src/effect/client/index.ts`, and from the
  plain types if the plain API names the errors.
- The model of `openSession`: a tagged union of three cases (no session,
  open session, failed session) is better than an `Option`.

## Item 2: BUG-41 `Failed` is final

Today `publishOn` and `pullOn` set `Failed` and return. The `publisher` and
`puller` fibers stay subscribed to the session, so a reconnect changes the
state from `Failed` to `WaitingForSession`, and the track is sent again.

Required:

- When a push or a pull reaches `Failed` (an error with the action
  `"Fail"`, the end of `trackRetry`, a failed session, or a failed source),
  the `publisher` or `puller` stops. The state stays `Failed` until the
  scope of the handle closes. No more requests for that track.
- A failed source already interrupts the publisher. Keep that, and use the
  same mechanism for all cases if possible.

## Item 3: BUG-45 the attempt count and the waiting state

Required:

- The `attempt` of `Retrying` starts at 1 for each new retry cycle: on a new
  session, and for a pull, on new target metadata. Set `attempts` to 0 at
  the start of each `publishOn` and `pullOn` (keep the reset after a
  success).
- A push in `WaitingForTrack` changes to `WaitingForSession` when the
  first track arrives while the session is not open. Today `waiting` reads
  `latestTrack` one time. Make the waiting state follow `latestTrack`.

## Item 4: BUG-46 the poll interval of `waitForSentData`

PUSH-06 says that the interval grows to a maximum of 100 ms. The code uses
500 ms. Change the maximum to 100 ms. Put it in a named constant.

## Tests

- `"BUG-36 a push fails when the session fails"`: a `sessionRetry` policy
  that ends after 1 attempt, and a fake SFU that refuses `sessions/new`
  with 503. The push state becomes `Failed` with `SessionFailed`.
- `"BUG-36 pushStream and pullStream fail when the session fails"`.
- `"BUG-41 a failed push is not sent again after a reconnect"`: a
  per-track `invalid_params` makes the push `Failed`. Then the peer
  connection fails and a new session opens. No `tracks/new` for that track
  on the new session. The state stays `Failed`.
- The same for a pull.
- `"BUG-45 the attempt count starts again on a new session"`.
- `"BUG-45 a push waits for the session when its track arrives during
Connecting"`.
- `"BUG-46 PUSH-06 the data poll interval is 100 ms at most"`: the track
  starts to send data at a late time. `Published` comes no more than 100 ms
  after that (with `TestClock`).

## Not in this task

- Commands during `Negotiating` (`setSendEncodings`, `setPreferredRid`):
  T10.
- The interruption of the acquire step: T09.
- Session creation: T08a.
