# T07 State streams drop old values ("latest wins")

- **Bugs:** BUG-38.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T07-latest-wins`

## Files you own

- `src/effect/client/Subscribable.ts`
- `src/effect/client/PartyTracks.ts`, **only** these parts: the object that
  `push` returns (`state`, `metadata`), the object that `pull` returns
  (`state`, `track`), and the `session` field of `PartyTracks.of(...)`. Do
  not change `setSendEncodings`, `setPreferredRid`, or any other part. T08b
  changes the other parts of this file now.
- `src/tests/Subscribable.test.ts` (new file)

## Read first

- 02: `#### BUG-38`.
- 04: section 1 (design rules: "Latest wins: a slow consumer does not get
  old values").
- 03: RISK-2.
- `node_modules/effect/src/SubscriptionRef.ts` (`changes`) and
  `node_modules/effect/src/Stream.ts` (`buffer`, and its `strategy`
  option, or `bufferSliding` if it exists).

## The problem

`fromSubscriptionRef` gives `SubscriptionRef.changes` with no change. In
Effect 4.2.0 each subscriber has its own queue with no limit. A slow
consumer gets each old value, and the queue keeps old `MediaStreamTrack` and
transceiver objects in memory. After a reconnect, a slow consumer of
`pushed.metadata` can get the `Published` value of the closed session.

## Required behavior

- `Subscribable.changes` gives the current value first, then the changes.
  A consumer that is slow gets the newest value when it is ready. It never
  gets a value after a newer value was available to it. A fast consumer
  still gets each value.
- Export a helper from `Subscribable.ts` that gives this stream for a
  `SubscriptionRef` (for example `latestChanges(ref)`). `fromSubscriptionRef`
  uses it. Later tasks use it for the internal streams of `PartyTracks.ts`.
- `pushed.metadata` and `pulled.track` are made from the latest-wins state
  stream. A slow consumer of `metadata` does not get the `Published`
  metadata of a session that was replaced, if a newer state is available.
- `map(...)` keeps the property.

Suggested approach: `SubscriptionRef.changes(ref).pipe(Stream.buffer({
capacity: 1, strategy: "sliding" }))`, if Effect 4.2.0 has this option.
Read the source first. Confirm that the first value is not lost.

## Check the other users

`fromSubscriptionRef` is also used by `BroadcastTrack`, `MediaDevice`,
`MediaDevices`, `Screenshare`, and `AudioSink`. Run all tests. If a module
needs each intermediate value (for example it counts changes), do not
change that module: report it.

## Tests (in `src/tests/Subscribable.test.ts`)

- `"BUG-38 a slow consumer gets the newest value"`: a `SubscriptionRef`
  with 0. A consumer that waits 100 ms for each value (with `TestClock`).
  Set 1 to 5 quickly. The consumer gets `[0, 5]` (or `[0, 1, 5]`, if the
  first value is taken before the changes; say which, and why).
- `"BUG-38 a fast consumer gets each value"`.
- `"BUG-38 pushed.metadata does not give the metadata of a replaced
session to a slow consumer"`: use the fake SFU, as in `Push.test.ts`.

## Not in this task

- The internal uses of `SubscriptionRef.changes` in `PartyTracks.ts` and
  `Session.ts` (`openSession`, `tracks`, `targets`). T10 changes them to
  the new helper.
- Wiki 03 RISK-2: write the corrected text in your report.
