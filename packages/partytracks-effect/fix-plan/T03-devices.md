# T03 Devices: a failed preferred device, and a device that mutes again and again

- **Bugs:** BUG-47, BUG-48. Part 1: BUG-24, BUG-30.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T03-devices`

## Files you own

- `src/effect/client/DevicePreferences.ts`
- `src/effect/client/internal/devicePriority.ts`
- `src/effect/client/ResilientTrack.ts`
- `src/effect/client/MediaDevice.ts`
- `src/tests/DevicePreferences.test.ts`
- `src/tests/ResilientTrack.test.ts`
- `src/tests/MediaDevice.test.ts`

## Read first

- 02: `#### BUG-47`, `#### BUG-48`, and Part 1 `#### BUG-24`, `#### BUG-30`.
- 01: sections 7 to 9 (device selection, resilient acquisition).
- 06: the row "A deprioritized device has no expiry, as today" (the
  decision: "A device that fails one time stays after the others until the
  user selects it.").
- 04: "Mic and camera" and "Building blocks".

## Item 1: BUG-47 a preferred device that fails goes after the others

Today `deprioritize` adds the device to `deprioritized` and keeps it in
`preferred`. `sortByPriority` examines `preferred` first (rank 0), so the
failed device stays first. After each change of the device list,
`resilientTrack` goes back to it and interrupts the working device.

Required:

- A device that is deprioritized is ranked after the other real devices
  (rank 2 today), also when it is the preferred device. It stays there
  until the user selects it again with `setPreferred` (which already
  removes it from `deprioritized`).
- Keep the stored `preferred` value. When the user selects the device
  again, it is first again. (Do it in `sortByPriority`: examine
  `deprioritized` before `preferred`. If you choose a different method,
  explain why.)
- Examine `onUnconstrainedDeviceSelection: preferences.setPreferred` in
  `MediaDevice.ts`. If a request with no device constraint selects a device
  that is deprioritized, this call removes the deprioritization although
  the user did not select it. If that is true, prevent it (for example do
  not report a selection of a deprioritized device), and add a test.

Tests:

- `"BUG-47 a preferred device that failed is ranked after the other
devices"` (unit test of `sortByPriority`, or of `DevicePreferences`).
- `"BUG-47 a device list change does not go back to a failed preferred
device"`: preferred device A gives an unhealthy track, B works. A change
  of the device list follows. `resilientTrack` stays on B and does not
  request A.
- `"BUG-47 selecting a failed device again makes it first"`.

## Item 2: BUG-48 limit the reacquisitions of one device

Today `while (outcome === "again") outcome = yield* attempt(device, list)`
has no limit. A device that gives a healthy track and then mutes again and
again is acquired forever. It never fails over, and `onDeviceFailure` is
never called.

Required:

- Count the `"again"` outcomes of one device in a row. When a track of the
  device stays in use for at least 10 seconds, set the count to 0.
- After 3 `"again"` outcomes in a row, treat the device as failed: call
  `options.onDeviceFailure(device)` (if it is set), and continue with the
  next device, the same as the outcome `"next"` (add the device to
  `tried`).
- Put the two numbers in named constants near the other constants of the
  file. Use `Clock` (not `Date.now`) so that `TestClock` controls the time.

Tests:

- `"BUG-48 a device that mutes again and again fails over"`: device A gives
  a track that mutes after 1 s, each time. After the 3rd reacquisition, the
  next track comes from device B, and `onDeviceFailure` was called with A.
- `"BUG-48 a device that mutes after a long time is acquired again"`:
  the track of A mutes after 20 s, each time. A is acquired again each
  time (no failover after 3).

## Not in this task

- Screen share. T04 does it.
