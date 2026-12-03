# T10 Commands during negotiation, and the shared simulcast layer

- **Bugs:** BUG-40 (the core part), BUG-43. Part 1: BUG-14, BUG-20.
- **Depends on:** T07, T09 (merged). Wave 3.
- **Branch:** `fix/T10-setters-and-shared-rid`

## Files you own

- `src/effect/client/PartyTracks.ts`
- `src/effect/client/internal/Session.ts` (the pull `RcMap`, `pullInputs`,
  `ActiveSession.pull`)
- `src/tests/Push.test.ts`, `src/tests/Pull.test.ts`
- `src/tests/plain/react.setters.test.ts` (new file)

## Read first

- 02: `#### BUG-40`, `#### BUG-43`, Part 1 `#### BUG-14`, `#### BUG-19`,
  `#### BUG-20`.
- 04: push (`setSendEncodings`) and pull (`setPreferredRid`, "the last
  `setPreferredRid` call of any pull sets the layer").
- `src/effect/client/Subscribable.ts`: the latest-wins helper that T07
  added.

## Item 1: BUG-40 `setSendEncodings` and `setPreferredRid` during `Negotiating`

Today a push attempt reads `encodings` when it starts. `setSendEncodings`
stores the value and returns with success when there is no published
transceiver, and nothing applies the value later in that attempt. Pull has
the same defect with `preferredRid`.

Required:

- After the negotiation of a push gives the transceiver, the push compares
  the newest stored encodings with the encodings that it sent. If they are
  different, it applies the newest with `setParameters` before
  `WaitingForData`. A failure writes a warning (with the `trackName`) and
  the push continues.
- The same for a pull: after the pull gives the track, if the newest stored
  RID is different from the RID that was sent, send `tracks/update` before
  `Live`. A failure writes a warning, and the pull is `Live`.
- A setter call that comes while the value is applied must not be lost, and
  an older value must never be applied after a newer one. Use one
  `Semaphore` per handle around "store and apply", or an equivalent.
- The setters keep their signatures. When there is no transceiver or no
  live pull, they store the value and succeed (as today). Change the JSDoc
  so that it says when the value is applied.

## Item 2: BUG-43 the RID of a shared pull

Today each pull handle has its own `preferredRid` `Ref`. On a new session,
the first handle that gets the `RcMap` entry supplies the RID, and the RIDs
of the other handles are not sent.

Required:

- The preferred RID belongs to the track (key: `sessionId` and `trackName`
  of the metadata) for one `PartyTracks` instance. The last
  `setPreferredRid` call of any handle of that track sets it. A pull with a
  `preferredRid` option sets it when it starts (if it is the first handle,
  or decide and document a rule).
- After a reconnect, the new pull request has the shared value.
- When the last handle of a track closes, the shared value is removed.
- `pullInputs` in `Session.ts` keeps no entry after `RcMap.get` returns (a
  later `pull` of a key that exists today leaves an entry). Remove the side
  map if a cleaner method exists (for example the input in the key object,
  with an equality that uses only the track).

## Item 3: latest wins for the internal streams

Change the internal `SubscriptionRef.changes(...)` uses in
`PartyTracks.ts` (`openSession`, `tracks`, `targets`) to the latest-wins
helper of T07, where an intermediate value has no use. Confirm with the
tests that nothing needs each value.

## Tests

- `"BUG-40 setSendEncodings during Negotiating is applied"`: push with
  `[{ rid: "a" }]`, call `setSendEncodings([{ rid: "b" }])` in
  `Negotiating`. At `Published`, the sender has `[{ rid: "b" }]`.
- `"BUG-40 setPreferredRid during Negotiating is applied"`: one
  `tracks/update` with `"l"` follows.
- `"BUG-40 usePushedTrack and usePulledTrack apply a change during
negotiation"` in `src/tests/plain/react.setters.test.ts`.
- `"BUG-43 the shared RID is used after a reconnect"`: pull A `"h"`, pull B
  of the same track calls `setPreferredRid("l")`. Reconnect. The new
  request has `"l"`.
- `"BUG-43 pullInputs keeps no entry"` (or a test of the replacement).
