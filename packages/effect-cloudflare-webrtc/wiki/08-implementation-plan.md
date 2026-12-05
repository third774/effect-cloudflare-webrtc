# 08 Implementation plan

**Status: all 18 phases are done (259 unit tests, browser tests, and live
tests on a real SFU with the two APIs). Checkpoints B and C are ready for
you. The replacement of `partytracks` is not started: it needs your
approval.**

This plan builds `effect-cloudflare-webrtc` in 18 phases with three checkpoints. It
uses the decisions of [06](./06-open-questions.md) and the rules of
[04](./04-api-effect.md).

## 1. Method

1. **The Effect API first, the plain API after it.** The plain API contains
   no logic ([05](./05-api-plain.md), rule 1). Each behavior is implemented
   and tested one time, in the Effect core.
2. **The largest risk first.** Session, negotiation, push, and pull have the
   most detail and the most known bugs. They come before the device code.
3. **A real SFU early.** Unit tests use fakes. Three things were not tested
   on a live SFU (spikes S-4, S-5, and the error table of Q-08). Checkpoint A
   runs push and pull on a real SFU as soon as they exist.
4. **Each phase is complete by itself.** It ends with passing tests, a
   passing `npm run check`, and an update of this wiki. A phase is a good
   size for one review.
5. **Each behavior has a test.** The name of each test starts with the
   behavior ID of [01](./01-current-behavior.md) or the bug ID of
   [02](./02-known-issues.md), for example
   `PUSH-10 publishes again after a reconnect` or
   `BUG-12 a failed pull request retries`.
6. **The RxJS package is not changed** until the last phase.

## 2. Test strategy

| Level    | Tool                                               | What it covers                                                                       |
| -------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Unit     | Vitest, fake layers, `TestClock`                   | All logic: session, negotiation, push, pull, devices, broadcast track.               |
| Contract | Vitest                                             | The plain API and the React hooks call the core correctly. No logic is tested again. |
| Browser  | Playwright (Chromium, WebKit, Firefox), fake media | Code that needs a real browser: fallback tracks, audio sink, user gestures.          |
| Live SFU | Playwright and a fixture, a real SFU app           | Push and pull between two pages. Reconnect. The error table of Q-08.                 |
| Manual   | A list in this wiki                                | Safari on macOS and iOS. Real cameras and microphones. Device changes.               |

Fakes that the tests need:

- **Fake `HttpClient`**: a script of requests and responses, and a record of
  what was sent.
- **Fake `PeerConnections`**: a peer connection with a signaling state
  machine, transceivers with `mid` values, `track` events, connection state
  changes, and `outbound-rtp` stats. This is the largest fake. It gets its
  own phase.
- **Fake `MediaDevices`**: a device list that the test can change,
  `getUserMedia` and `getDisplayMedia` results (tracks or errors), and tracks
  that the test can mute and end.
- **Memory `DevicePreferences`**: already part of the design.

`@effect/vitest` needs Vitest 5. This repository uses Vitest 4.1.5. See P-1.

## 3. Phases

Size: S is about one work session, M is two or three, L is more.

### Part 1: core

| Phase | Name          | Size | Contents                                                                                                                                                                                                                                                                                                              | Behaviors and bugs                                                             |
| ----- | ------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 0     | Package       | S    | `package.json` (`effect` as a peer dependency), `tsconfig.json`, tsdown build with the entry points of Q-01, Vitest, a lint rule that forbids imports from the `effect` barrel, a test helper for effects and `TestClock`, a bundle size script. Add a status column to the tables of [01](./01-current-behavior.md). | Q-01, Q-06, Q-23                                                               |
| 1     | Foundation    | S    | Error classes, `TrackMetadata` schema, SFU request and response schemas, `Subscribable`, configuration with defaults, the scheduler helper, log annotations.                                                                                                                                                          | Q-18, Q-21, Q-22                                                               |
| 2     | `RealtimeApi` | M    | The six requests on `HttpClient`. Decoding. The action for each error (Q-08). History as a ring buffer and a stream. Session token header. Redirect response. `credentials`. Trace option.                                                                                                                            | API-01 to API-07, BUG-01 to BUG-05, Q-12, Q-25                                 |
| 3     | Fake WebRTC   | M    | The `PeerConnections` service, its browser layer, and the fake peer connection for tests.                                                                                                                                                                                                                             | None directly. All later phases use it.                                        |
| 4     | Session       | M    | Lazy start, reference count, idle time, state union, the three reconnect triggers, backoff that resets only after `connected`, `transceivers` events.                                                                                                                                                                 | SESS-01 to SESS-15, BUG-06 to BUG-09, Q-05                                     |
| 5     | Negotiation   | L    | One queue for each session. Batching with `RequestResolver`. The push, pull, and close exchanges. Wait for a stable signaling state. An unknown outcome replaces the session. Close is owned by the session.                                                                                                          | NEG-01 to NEG-06, CLOSE-01 to CLOSE-05, BUG-16 to BUG-18, BUG-21, BUG-22, Q-24 |
| 6     | Push          | M    | The handle and its state. Transceiver added inside the negotiation task. Wait for sent data with a time limit. `replaceTrack`. `setSendEncodings`. Publish again after a reconnect. `pushStream`.                                                                                                                     | PUSH-01 to PUSH-15, BUG-10, BUG-11, BUG-13 to BUG-15, Q-07, Q-09               |
| 7     | Pull          | M    | The handle and its state. Metadata changes. Shared pulls with a reference count. `setPreferredRid`. Pull again after a reconnect. `pullStream`.                                                                                                                                                                       | PULL-01 to PULL-12, BUG-12, BUG-19, BUG-20                                     |

**Checkpoint A: a real SFU.** A small page pushes a canvas track and pulls it
on a second page. It is run in the three browser engines. It answers:

- Do push, pull, and close work against the real API?
- Does a reconnect work (the test closes the network of one page)?
- Which responses does the SFU give for the errors of the Q-08 table?
- Spike S-5: is an offer with exactly the listed transceivers accepted?

This checkpoint needs an SFU app (P-2).

### Part 2: media sources

| Phase | Name                      | Size | Contents                                                                                                                                    | Behaviors and bugs                   |
| ----- | ------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 8     | `MediaDevices`            | M    | The service, its browser layer, and the fake. The device list stream. The permission state.                                                 | DEV-01 to DEV-04, BUG-23             |
| 9     | `DevicePreferences`       | S    | Preferred and deprioritized devices. `localStorage` layer with tab synchronization. Memory layer. The priority sort.                        | PREF-01 to PREF-10, BUG-24 to BUG-26 |
| 10    | Resilient track           | M    | The device loop. Health check. Visibility and `mute` checks. No interruption when the best device is active. Shared with a reference count. | ACQ-01 to ACQ-13, BUG-30, Q-13, Q-14 |
| 11    | Fallback tracks           | S    | The inaudible audio track and the black video track. Browser tests, because the code is only browser API calls.                             | FB-01 to FB-06                       |
| 12    | Broadcast track           | M    | The two flags. Content or fallback. Monitor track. `keepSourceAlive`. Source errors. Transformations that run one time.                     | BC-01 to BC-14, BUG-27, Q-10         |
| 13    | Mic, camera, screen share | M    | `MicrophoneSource.make`, `CameraSource.make`, `ScreenShareSource.make`.                                                                     | MC-01, MC-02, SS-01 to SS-08, BUG-28 |
| 14    | Audio sink                | S    | `AudioSink.make`. A new track replaces the old track. `isPlaying`.                                                                          | SINK-01 to SINK-06, BUG-29           |

**Checkpoint B: the Effect API is complete.** A copy of
`fixtures/partytracks` uses the Effect API with a real mic, camera, and screen
share. You use it by hand, also in Safari. This is the first point where the
Safari assumption of spike S-1 is examined with real use.

### Part 3: plain API, server, release

| Phase | Name                   | Size | Contents                                                                                                                                                                                                                             | Behaviors and bugs                       |
| ----- | ---------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| 15    | Plain client           | M    | The internal runtime. `Readable` with `Symbol.observable`. `writable`. `createRealtimeClient`, `push`, `pull`, handles. `createMicrophoneSource`, `createCameraSource`, `createScreenShareSource`, `createAudioSink`. `setLogLevel`. | LOG-01, LOG-02, Q-03, Q-15, Q-19         |
| 16    | React hooks            | S    | `useReadable`, `usePushedTrack`, `usePulledTrack`. A test for React Strict Mode.                                                                                                                                                     | REACT-01 to REACT-03, Q-04               |
| 17    | Server                 | M    | `routeRealtimeRequest` with a header allowlist, body forwarding, the session token in the response body, the signing secret option, the lock on by default.                                                                          | SRV-01 to SRV-06, BUG-31 to BUG-33, Q-16 |
| 18    | Fixtures and documents | M    | `fixtures/partytracks` and `fixtures/video-echo` on the plain API. The live SFU tests of checkpoint A on the plain API. README. Migration guide. Bundle size report.                                                                 | All                                      |

**Checkpoint C: your approval.** You use the fixtures and read the README.
After your approval, the last step replaces the package:

1. Move `packages/effect-cloudflare-webrtc` to `packages/partytracks`. The wiki and
   the spikes move with it or are removed, as you decide.
2. Remove `rxjs` and the old source code.
3. Add a changeset. The API changes are breaking.
4. Update the root build script and the fixtures.

### Order and dependencies

```mermaid
flowchart LR
  P0[0 Package] --> P1[1 Foundation]
  P1 --> P2[2 RealtimeApi]
  P1 --> P3[3 Fake WebRTC]
  P2 --> P4[4 Session]
  P3 --> P4
  P4 --> P5[5 Negotiation]
  P5 --> P6[6 Push]
  P5 --> P7[7 Pull]
  P6 --> A((A))
  P7 --> A
  P1 --> P8[8 MediaDevices]
  P8 --> P9[9 Preferences]
  P8 --> P10[10 Resilient track]
  P9 --> P10
  P1 --> P11[11 Fallback tracks]
  P10 --> P12[12 Broadcast track]
  P11 --> P12
  P12 --> P13[13 MicrophoneSource, camera, screen share]
  P8 --> P14[14 Audio sink]
  A --> B((B))
  P13 --> B
  P14 --> B
  B --> P15[15 Plain client]
  P15 --> P16[16 React hooks]
  P2 --> P17[17 Server]
  P15 --> P18[18 Fixtures and documents]
  P16 --> P18
  P17 --> P18
  P18 --> C((C))
```

Part 2 does not depend on phases 2 to 7. If a checkpoint waits for you, the
work can continue in the other part.

The session token (Q-16a) touches phase 2 (client) and phase 17 (server).
Until phase 17, the client accepts a `sessions/new` response with no token,
so that it works with the server of today when the lock is off.

## 4. Definition of done for a phase

1. Each behavior and bug of the phase has a test with its ID in the name, and
   the tests pass.
2. `npm run check` passes for the repository (format, lint, types, tests).
3. No type assertion, no `any`, and no non-null assertion in the source code.
4. The status column of [01](./01-current-behavior.md) is updated.
5. A difference between the code and [04](./04-api-effect.md) or
   [05](./05-api-plain.md) is corrected in the code or in the wiki. A change
   of a decision is recorded in [06](./06-open-questions.md) and is your
   decision.
6. A short report says what was built, what was not, and what was found.

## 5. Risks of the plan

| Risk                                                                                         | Where it shows | Action                                                                  |
| -------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------- |
| The fake peer connection behaves differently from a real one. Tests pass, the browser fails. | Checkpoint A   | Keep the fake small. Correct it from what checkpoint A shows.           |
| The SFU behaves differently from the documentation (Q-08 table, spike S-5).                  | Checkpoint A   | Change the table. Record the difference in [07](./07-spike-results.md). |
| Safari refuses a call that needs a user gesture (spike S-1).                                 | Checkpoint B   | The plain API calls the browser API directly in the click handler.      |
| Timers in a hidden tab delay the work (RISK-8).                                              | Checkpoint B   | Measure with the fixture in a background tab.                           |
| A design sketch of [04](./04-api-effect.md) does not compile or does not fit Effect 4.       | Phases 1 to 7  | Change the sketch. Ask you only when the public shape changes.          |
| The real bundle is much larger than the 57.5 kB of spike S-3.                                | Each phase     | The size script of phase 0 reports the size at the end of each phase.   |

## 6. Decisions for the plan

Decided on 2026-12-02.

| ID  | Decision                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-1 | Use `@effect/vitest` with Vitest 5 in this package only. This works: the package has its own Vitest 5, and the other packages stay on Vitest 4.1.5. `check:repo` ignores this one version difference. |
| P-2 | The SFU app for the live tests is made with the `cf` CLI. Its ID and token are in `live/.env`, which git ignores.                                                                                     |
| P-3 | `effect-cloudflare-webrtc` is `private` and is ignored by changesets until the replacement.                                                                                                           |
| P-4 | You make the commits. I make none.                                                                                                                                                                    |

## 7. Progress

| Phase                        | Status        | Notes                                                                                                                                          |
| ---------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Package                    | Done          | Root changes: build and test scripts, `check:repo`, a lint override for this package, changeset ignore.                                        |
| 1 Foundation                 | Done          |                                                                                                                                                |
| 2 RealtimeApi                | Done          |                                                                                                                                                |
| 3 Fake WebRTC                | Done          | `src/tests/fakes`. The fake SDP is JSON.                                                                                                       |
| 4 Session                    | Done          |                                                                                                                                                |
| 5 Negotiation                | Done          |                                                                                                                                                |
| 6 Push                       | Done          |                                                                                                                                                |
| 7 Pull                       | Done          |                                                                                                                                                |
| Checkpoint A                 | Done          | `npm run live` in the package. All steps pass in Chromium, WebKit, and Firefox. Results and findings: [07](./07-spike-results.md).             |
| 8 MediaDevices               | Done          | `MediaDevices.ts`. The fake is `src/tests/fakes/FakeMedia.ts`.                                                                                 |
| 9 DevicePreferences          | Done          | `DevicePreferences.ts`, `internal/devicePriority.ts`.                                                                                          |
| 10 Resilient track           | Done          | `ResilientTrack.ts`. The stream is not shared. The broadcast track shares the acquisition (ACQ-12).                                            |
| 11 Fallback tracks           | Done          | `FallbackTracks.ts`. Browser tests: `npm run check:browser`.                                                                                   |
| 12 Broadcast track           | Done          | `TrackSource.ts`.                                                                                                                              |
| 13 Mic, camera, screen share | Done          | `DeviceSource.ts`, `ScreenShareSource.ts`.                                                                                                     |
| 14 Audio sink                | Done          | `AudioSink.ts`.                                                                                                                                |
| Checkpoint B                 | Ready for you | `fixtures/partytracks-effect`. See the list below.                                                                                             |
| 15 Plain client              | Done          | `src/client`. Tests: `src/tests/plain`.                                                                                                        |
| 16 React hooks               | Done          | `src/react`. React Strict Mode causes one negotiation.                                                                                         |
| 17 Server                    | Done          | `src/server`. No dependency.                                                                                                                   |
| 18 Fixtures and documents    | Done          | `fixtures/partytracks-next`, `fixtures/video-echo-next`, the README with the migration table, live tests with the two APIs and the new server. |
| Checkpoint C                 | Ready for you | See the list below.                                                                                                                            |

Bundle size of `./effect/client` (esbuild, minified, with `effect`):

| After        | Minified | Gzip    |
| ------------ | -------- | ------- |
| Phase 7      | 187.6 kB | 63.2 kB |
| Phase 14     | 217.9 kB | 71.5 kB |
| Checkpoint A | 218.0 kB | 71.6 kB |

After phase 18, for each entry point:

| Entry point       | Minified | Gzip    |
| ----------------- | -------- | ------- |
| `./client`        | 227.2 kB | 74.9 kB |
| `./react`         | 2.3 kB   | 1.0 kB  |
| `./server`        | 3.2 kB   | 1.6 kB  |
| `./effect/client` | 218.1 kB | 71.6 kB |

`./react` does not include `./client` or `react`. The current `partytracks`
client is 16.4 kB gzip for a representative application (spike S-3).

### Checkpoint C: what to do

1. Do checkpoint B (above) with `fixtures/partytracks-next`, which uses the
   plain API. It has the same page as `fixtures/partytracks`.
2. Use `fixtures/video-echo-next` (React hooks).
3. Read the [README](../../../README.md) of the repository: the usage and the
   migration table.
4. Read "Changes in part 3" in [06](./06-open-questions.md).

Each fixture has a `.env` with the test SFU app (git ignores it).

After your approval, the replacement is the four steps of section 3.

### Tests with a real SFU, part 3

`npm run live` now runs each step two times in each browser engine: with
the Effect API and with the plain API. The server is the new server route
with the session lock on. All steps pass in Chromium, WebKit, and Firefox
(2026-12-02). One more step: a request with no session token gets 401.

`fixtures/partytracks-next` in Chromium with fake devices: camera and
screen share (video and audio) are pushed and pulled, and the screen share
prompt opens from the click.

**A limit of the test environment.** In headless Chromium with a fake audio
device, `getUserMedia` for audio sometimes does not settle while an
`AudioContext` with a `MediaStreamDestination` exists. A page with no
code of this package shows the same. For this reason the microphone of
`fixtures/video-echo-next` stayed on the fallback track in my run. Examine
the microphone with a real browser.

### Checkpoint B: what to do

The fixture needs an SFU app ID and token in `fixtures/partytracks-effect/.env`
(the same variables as `fixtures/partytracks`).

```sh
npm run build -w partytracks-effect
cd fixtures/partytracks-effect
npm start
```

The page pushes the microphone, the camera, and the screen share, and pulls
them again on the same session. The console shows each state change.
`window.partytracks` has the last state of the session, of each push, and of
each pull.

Without an SFU app, I ran the page in Chromium with fake devices. The device
lists, the permission states, the microphone, the camera, and the screen
share prompt work. The session fails, as it must with no app.

Examine these with real devices, also in Safari on macOS and iOS:

1. Mute and unmute of the microphone. The remote audio continues with no gap
   of more than a moment.
2. Camera on and off. The camera light goes off when the camera is off.
3. Select a different microphone and camera. Reload: the selection stays.
4. Disconnect the active device (for example a headset). A different device
   takes over. Connect it again: it becomes active again.
5. Screen share: start, stop with the button, stop with the browser control,
   cancel the browser prompt, start again. **In Safari, the prompt must show
   after the click** (the assumption of spike S-1).
6. First visit with no permission: the browser prompt shows, and the device
   that you select there becomes the preferred device.
7. Put the page in the background for one minute, and return.
8. The pulled audio plays. If the browser blocks it, `audio is playing:
false` is in the console.

### Browser tests

`npm run check:browser` runs each `browser/*.page.ts` file in Chromium,
WebKit, and Firefox. It is not part of `npm run check`, because it needs the
Playwright browsers. Result on 2026-12-02: all tests pass in Chromium and
WebKit. The Firefox of Playwright cannot start an `AudioContext` on this
computer (also with no code of this package), so FB-02, FB-03, and FB-04 are
skipped there.

How to run:

```sh
cd packages/effect-cloudflare-webrtc
npm run check:test   # unit tests
npm run size         # bundle size
npm run check:browser  # browser tests of the fallback tracks
npm run live         # checkpoint A, three browsers
```
