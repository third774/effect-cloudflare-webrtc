# T11 React hooks: setter errors, and clearing `preferredRid`

- **Bugs:** BUG-52, BUG-53, BUG-40 (the React part). Part 1: BUG-11,
  BUG-14, BUG-20.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T11-react-and-setter-errors`

## Files you own

- `src/react/index.ts`
- `src/client/PartyTracks.ts` (only the `setSendEncodings` and
  `setPreferredRid` methods of the handles)
- `src/tests/plain/react.test.ts`
- `src/tests/plain/PartyTracks.test.ts`

## Read first

- 02: `#### BUG-52`, `#### BUG-53`, `#### BUG-40`.
- 05: sections 3 and 6 (React). 06: Q-15 (logging).
- `src/client/logging.ts` (how the plain client logs).

## Item 1: BUG-52 setter errors are logged

The hooks end the setter calls with `.catch(() => {})` and the comment "The
error is in the log of the client." Nothing logs these errors.

Required:

- The plain `setSendEncodings` and `setPreferredRid` write a warning to the
  log of the client (the `logger` and `logLevel` options) when they fail,
  then reject with the error as today. Use `Effect.tapError` with
  `Effect.logWarning` inside the effect that `settle` runs, so that the log
  goes through the logger of the runtime.
- The comment in the hooks is then correct. Keep the `.catch(() => {})`.

## Item 2: BUG-40 (React) record the value only after it is sent

The hooks record the value as applied before the call.

Required:

- `usePushedTrack`: the effect for `sendEncodings` calls the setter for
  each new value. Set `appliedEncodings` to the value when the call starts
  (to prevent a second call for the same value), and set it back to the
  value before, if the call rejects and no newer value was started. Do not
  retry in a loop.
- `usePulledTrack`: the same for `preferredRid`.

The core applies a value that comes during `Negotiating` (T10 does that).
The hooks need no retry when the state becomes `Published` or `Live`.

## Item 3: BUG-53 `usePulledTrack` can clear `preferredRid`

Today the effect returns early when `preferredRid` is `undefined`. A change
from `"h"` to `undefined` sends nothing.

Required: a change from a value to `undefined` calls
`setPreferredRid("")`, which clears the preference (see the test in
`Pull.test.ts` that uses `""`). No call when the value was `undefined` from
the start.

## Tests

- `"BUG-52 a failed setSendEncodings is logged"`: a test logger
  (`logger` option), a setter that fails. One warning entry, and the promise
  rejects.
- `"BUG-52 a failed setPreferredRid is logged"`.
- `"BUG-40 usePushedTrack sends a new value after a failed call"`: the
  first value fails, the second value is sent.
- `"BUG-53 usePulledTrack clears preferredRid"`: `"h"` then `undefined`.
  One call with `""`.
