# 07 Spike results

The spikes of [03 RxJS to Effect](./03-rxjs-to-effect.md), run on 2026-12-02
with `effect@4.1.7`. The code is in [`../spikes`](../spikes/README.md).

| Spike | Question                                      | Result                                                                                     |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| S-1   | User activation through the Effect runtime    | Works in three browser engines. Real Safari and iOS are not tested. One new risk (RISK-8). |
| S-2   | How to batch                                  | `RequestResolver` with `batchN(32)` and an explicit delay.                                 |
| S-3   | Bundle size                                   | About 3.5 times the size of today. Deep imports are mandatory.                             |
| S-4   | ICE restart on the SFU                        | Not documented. The documentation says: replace the connection. Not tested on a live SFU.  |
| S-5   | Offer with media sections that are not listed | Not tested (no SFU app). A design change makes the question unnecessary.                   |
| S-6   | Fetch `HttpClient` in a browser               | Works. One default must be changed: trace headers.                                         |

The decisions that came from the results (Q-06, Q-08, Q-22 to Q-25) are
recorded in [06](./06-open-questions.md).

## S-1 User activation

**Question.** `getDisplayMedia()` and `AudioContext.resume()` need a user
gesture. Do they still work when the path from the click to the call goes
through Effect fibers and streams?

**Method.** One page with one button for each variant. Playwright makes a
real (trusted) click in Chromium 159, WebKit 27.2, and Firefox 159. A new page
is loaded for each variant. The page records where the call is made and what
the browser APIs do.

**Results.** Each variant with a gesture got `ok` from `getDisplayMedia()` and
a `running` `AudioContext`, in the three engines.

| Variant                                            | On the stack of the click handler | A macrotask passed before the call | Delay in Chromium |
| -------------------------------------------------- | --------------------------------- | ---------------------------------- | ----------------- |
| Direct call (control)                              | Yes                               | No                                 | 0.3 ms            |
| RxJS, as today                                     | Yes                               | No                                 | 0.3 ms            |
| `runtime.runFork(effect)`                          | Yes                               | No                                 | 0.2 ms            |
| `SubscriptionRef` to `Stream.switchMap`            | No                                | Yes                                | 12 to 16 ms       |
| Two refs, `zipLatest`, shared stream, second fiber | No                                | Yes                                | 14 to 16 ms       |
| The same two, with a microtask scheduler           | No                                | No                                 | 0.6 to 1.2 ms     |
| Call 6 s after the click (control)                 | No                                | Yes                                | 6000 ms           |

The control without a gesture was refused by WebKit and Firefox
(`InvalidStateError`), and WebKit left the `AudioContext` suspended. Thus the
test can tell the difference. In Chromium, the flags that the test uses to
select a screen automatically also accept a call without a gesture. For
Chromium, `navigator.userActivation.isActive` is the evidence.

**What this means.**

1. An `Effect` that is started with `runFork` runs synchronously until its
   first asynchronous step. A call at the start of such an effect is on the
   stack of the click handler.
2. A state change that goes through a `Stream` is not synchronous. The
   default scheduler of Effect uses `setTimeout(f, 0)` in a browser, because
   browsers have no `setImmediate` (`Scheduler.js`, `setTimer`). Each fiber
   that wakes up waits for a timer task.
3. The browsers accept the call anyway, because user activation lasts for a
   time after the click. It does not depend on the call stack.
4. `runtime.runSync` in the click handler does not make the stream path
   synchronous.
5. A runtime with `new Scheduler.MixedScheduler("sync")` uses microtasks. The
   call then stays in the task of the click.

**Limits of this result.**

- Playwright WebKit is the WebKit engine, but it is not Safari. Safari on
  macOS and Safari on iOS were not tested. Decided on 2026-12-02: assume
  that they work, and find a workaround if they do not. The manual test is
  `node s1-user-activation/run.mjs --serve`.
- `HTMLMediaElement.play()` was not tested.

**New risk, RISK-8.** Browsers slow down timers in a page that is hidden.
Because the default scheduler uses `setTimeout`, a `effect-cloudflare-webrtc` fiber in a
background tab could wake up late. This is from the Effect source code and
from general browser behavior. It was not measured. A page that plays audio
or has a WebRTC connection can be exempt, and that also was not measured.
Decided: a microtask scheduler
(Q-22).

## S-2 Batching

**Question.** Today all calls of one event loop turn go into one request
(NEG-02), with a maximum of 32 (NEG-03). Which Effect construct gives the same
result?

**Method.** 40 requests in four arrival patterns, with two schedulers (a timer
scheduler that copies the browser default, and a microtask scheduler).
Implementation A is `Request` + `RequestResolver.batchN(32)`. Implementation B
is a `Queue` with one worker fiber.

**Results.**

| Arrival pattern                 | Scheduler | A. `RequestResolver` | A, with `setDelay(1)` | B. `Queue` + worker |
| ------------------------------- | --------- | -------------------- | --------------------- | ------------------- |
| 40 `runFork` calls in one turn  | timer     | 32 + 8               | 32 + 8                | 32 + 8              |
| 40 fibers from one parent fiber | timer     | 32 + 8               | 32 + 8                | 32 + 8              |
| 40 calls, one microtask apart   | timer     | 32 + 8               | 32 + 8                | 32 + 8              |
| 40 calls, one macrotask apart   | timer     | 40 of 1              | 40 of 1               | 20 of 2             |
| 40 `runFork` calls in one turn  | microtask | 32 + 8               | 32 + 8                | 32 + 8              |
| 40 calls, one microtask apart   | microtask | 40 of 1              | 32 + 8                | 20 of 2             |
| 40 calls, one macrotask apart   | microtask | 40 of 1              | 40 of 1               | 40 of 1             |

Other results:

- 10 requests of which 5 are interrupted before the batch is sent: the two
  implementations send one batch of 5. Today the interrupted entries are sent
  and then closed.
- Two requests with equal content are not merged. Each gets its own entry.
- When the resolver fails, each request of the batch fails (NEG-04).
- `Queue.takeBetween(queue, 0, n)` always returns an empty array in
  `effect@4.1.7`. Do not use a minimum of 0.

**Recommendation.** Use `Request` + `RequestResolver` with `batchN(32)` and
`setDelay` with a small real delay. It is less code than the queue, it drops
interrupted entries, and with the delay the batch window does not depend on
the scheduler. "One macrotask apart" gives separate requests, the same as
today.

The SFU limit is 64 tracks in one request
([limits](https://developers.cloudflare.com/realtime/sfu/platform/limits/)).
32 stays the default.

## S-3 Bundle size

**Question.** How large is a client that uses Effect, compared with
`partytracks@0.0.56`?

**Method.** esbuild, minified, browser target. The Effect program is not the
real implementation. It is a small program that uses the modules of the
design (`Effect`, `Stream`, `Layer`, `Context`, `ManagedRuntime`,
`SubscriptionRef`, `Schedule`, `Semaphore`, `RcRef`, `Request`,
`RequestResolver`, `Deferred`, `Data`), then adds `Schema`, then adds
`HttpClient`. The real client will be larger than this program.

**Results.**

| Bundle                                         | Minified | gzip    | brotli  |
| ---------------------------------------------- | -------- | ------- | ------- |
| `partytracks@0.0.56`, `PartyTracks` class only | 39.1 kB  | 12.5 kB | 11.2 kB |
| `partytracks@0.0.56`, full client              | 50.9 kB  | 16.4 kB | 14.7 kB |
| Effect: core modules                           | 87.6 kB  | 30.1 kB | 27.4 kB |
| Effect: core + `Schema`                        | 135.0 kB | 46.1 kB | 41.3 kB |
| Effect: core + `Schema` + `HttpClient`         | 169.4 kB | 57.5 kB | 51.3 kB |

- `Schema` adds about 16 kB gzip. `HttpClient` adds about 11 kB gzip.
- The Effect client with all three is about 3.5 times the full client of
  today (57.5 kB against 16.4 kB gzip), before the real device and broadcast
  code is added.
- An application that already uses Effect pays only for the modules that it
  does not use itself.

**The import style matters.** With esbuild, an import from the `effect`
barrel (`import { Effect } from "effect"`) includes the full module
namespace. Deep imports (`import * as Effect from "effect/Effect"`) do not.
Rolldown removes the unused code with the two styles.

| Program         | Import style | esbuild (min / gzip) | Rolldown (min / gzip) |
| --------------- | ------------ | -------------------- | --------------------- |
| `Effect` only   | barrel       | 89.5 / 31.4 kB       | 22.0 / 7.8 kB         |
| `Effect` only   | deep         | 24.8 / 8.9 kB        | 22.0 / 7.8 kB         |
| `Stream`        | barrel       | 169.6 / 55.9 kB      | 55.5 / 18.8 kB        |
| `Stream`        | deep         | 57.3 / 19.8 kB       | 55.5 / 18.8 kB        |
| `Schema` decode | barrel       | 307.6 / 99.6 kB      | 75.0 / 24.6 kB        |
| `Schema` decode | deep         | 72.8 / 24.8 kB       | 75.0 / 24.6 kB        |

The first run of this spike used barrel imports and gave 161.6 kB gzip for
the full program.

**Rule for the implementation.** Each source file of `effect-cloudflare-webrtc` uses deep
imports. The package is published without bundling `effect`, so the bundler
of the application sees these imports.

A barrel import also hides mistakes: `Schedule.either` does not exist in
`effect@4.1.7`, and esbuild gave a warning for it only with the deep import.

## S-4 ICE restart

**Question.** Can a connection problem be repaired with an ICE restart on the
same SFU session, so that no track is pushed or pulled again?

**Method.** Documentation only. There was no SFU app for a live test.

**Results.** The Realtime SFU documentation (pages dated 2026-11-13) does not
describe an ICE restart. It describes only the replacement of the connection:

- "Replace failed or closed connections immediately, or reconnect with a new
  session"
  ([limits](https://developers.cloudflare.com/realtime/sfu/platform/limits/)).
- "Republish and rebuild subscriptions using the new session identifiers"
  ([negotiation](https://developers.cloudflare.com/realtime/sfu/concepts/negotiation/#retry-and-reconnect)).
- `session_error` with HTTP `410`: "create a new session and reconnect"
  ([error codes](https://developers.cloudflare.com/realtime/sfu/observability/error-codes/)).

One fact supports the 7 s wait of SESS-09: after a session loses WebRTC
connectivity, there is a "30-second session/track reuse window", and "reuse
requires a viable connection". A connection that recovers by itself in that
time can continue.

**Conclusion.** Keep the full rebuild (Q-11). An ICE restart is not a
documented feature. Only the Realtime team or a live test can say more.

## S-5 Offer with media sections that are not listed

**Question.** A transceiver can be added to the peer connection while a
different batch is in the queue. The next offer then has a media section that
the track list of the request does not name. What does the SFU do?

**Result.** Not tested, and not necessary: the design change below removes
the case. Checkpoint A shows that the design works on a real SFU.

**Design change that removes the question.** Do not add the transceiver when
the push starts. Add it inside the negotiation task, immediately before
`createOffer`, for the entries of that batch only. Then each offer contains
exactly the transceivers that the request lists. This also follows the
documentation: "Queue the subscription work before creating SDP or issuing
its API request."

## S-6 Fetch `HttpClient`

**Question.** Does the fetch `HttpClient` of Effect pass `redirect: "manual"`
and `credentials`, and does it report a response status of `0` (API-04,
API-05)?

**Method.** One page in Chromium, WebKit, and Firefox, with a local server.

**Results.** The same in the three engines.

| Check                                                    | Result                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `FetchHttpClient.RequestInit` with `redirect: "manual"`  | The response has `status: 0` and an empty body.                                       |
| The same, with `HttpClient.filterStatusOk`               | A `StatusCode` error that contains status `0`. It can be mapped to `ApiAuthRedirect`. |
| `FetchHttpClient.RequestInit` with `credentials: "omit"` | The cookie is not sent. Thus `credentials` reaches `fetch`.                           |
| Interruption of the fiber                                | The request is aborted. The server sees the connection close.                         |
| Headers of a JSON `POST`                                 | `content-type: application/json`, `accept`, and also `traceparent` and `b3`.          |

**Finding.** `HttpClient` adds the trace headers `traceparent` and `b3` to
each request by default. For `effect-cloudflare-webrtc` this has two effects:

- With a cross-origin `prefix`, they are custom headers. The browser sends a
  CORS preflight, and the server must permit them.
- The proxy route forwards them to the Realtime API (BUG-31 forwards all
  headers).

`HttpClient.TracerPropagationEnabled` exists to stop this. Decided: the
headers stay on by default, and an option turns them off (Q-25).

Today the client sends its JSON body with no `content-type` header.
`HttpClient` sends `application/json`. This is correct (the SFU documentation
asks for it), but it also causes a CORS preflight with a cross-origin
`prefix`.

## Checkpoint A: a real SFU (2026-12-02)

`npm run live` in the package. Two pages in each browser engine: one pushes a
canvas track, the other pulls it. The SFU app is
`partytracks-effect-checkpoint-a` in the account "kkipp cf". The server is
the proxy of the current `partytracks` package with the session lock off.

**Result: all steps pass in Chromium, WebKit, and Firefox.**

| Step                                                          | Result                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push gives metadata                                           | About 1.1 s from the start of the page.                                                                                                                                                                       |
| Pull receives media on a second page                          | About 1.1 to 1.6 s.                                                                                                                                                                                           |
| Pull of a track name that does not exist                      | Status 200. The track entry has `errorCode: "not_found_track_error"`, `mid: ""`. The pull has the state `Retrying`. This agrees with the Q-08 table.                                                          |
| `setPreferredRid` on a track with no simulcast                | Status 200. The track entry has `errorCode: "update_track_error"` ("The track is not configured for simulcast, no updates applicable."). The effect fails with `TrackError`. This agrees with the Q-08 table. |
| The peer connection of the publisher is closed                | A new session, and new metadata, in about 1.2 to 1.7 s. The subscriber pulls the new track.                                                                                                                   |
| The peer connection of the subscriber is closed               | A new session, and the track is pulled again.                                                                                                                                                                 |
| Close of the tracks                                           | Status 200. See the first finding below.                                                                                                                                                                      |
| A new push on the same session after its last track is closed | Works.                                                                                                                                                                                                        |

What the checkpoint did not examine: a real network interruption (the test
closes the peer connection), ICE restart (S-4), the other rows of the Q-08
table, and a batch of more than a small number of tracks.

**S-5.** An offer that contains exactly the transceivers of the request is
accepted. This is the only case that the code makes.

### Findings

Each finding is corrected, and each has a unit test.

1. **The last track of a session cannot be closed with a negotiation.**
   After `transceiver.stop()` of the only transceiver, the browser rejects
   the offer: "max-bundle configured but session description has no BUNDLE
   group". The current RxJS package has the same defect (the error is not
   reported there). Two corrections did not work:
   - A close with `force: true` and no offer, with the transceiver stopped:
     the SFU accepts it, but a later push on the session sends no data. The
     transport of the session ends with its last media section.
   - A negotiated close with the last transceiver `inactive` and not
     stopped: the answer of the SFU has different RTP extension IDs for
     that media section, and Chromium rejects it ("RTP extension ID
     reassignment not supported").

   The correction that works in the three engines: the last transceiver is
   not stopped. Its direction becomes `inactive`, its track is removed, and
   the track is closed with `force: true` and no offer. A later push or pull
   on the session works. Not more than one such transceiver exists in a
   session, because it lets the next close negotiate.

2. **`Stream.changes` on a browser object does not end** (found with the
   fixture). See [06](./06-open-questions.md).
3. **A push that sends no data must not be closed.** With the time limit of
   10 s, a muted microphone that is pushed before the first user gesture was
   closed and pushed again each 10 s, because the audio context of the
   fallback track cannot start before a gesture (FB-02). The time limit is
   removed. The push has the new state `WaitingForData`.
4. **The first frame of the black video track is sent after about 5 s** in
   Chromium (one frame each second, 1280x720). The push is published after
   that. This is the same in the current package. Not changed.

### The fixture on the real SFU

`fixtures/partytracks-effect` in Chromium with fake devices: microphone,
camera, and screen share are pushed and pulled again on the same session,
and the remote video elements show the video. Before the first click, the
two audio pushes have the state `WaitingForData`, as expected.

## Facts from the SFU documentation

Found during S-4 and S-5. They change the design.

| Fact                                                                                                                                          | Effect on the design                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A lost response leaves the outcome unknown. For `tracks/new` with SDP and for `/renegotiate`: "replace the connection". A repeat is not safe. | Today each failure repeats the request (NEG-06). Decided: replace the session (Q-24). |
| A failed negotiated close: "close the PeerConnection and discard the session".                                                                | BUG-22. Decided: replace the session (Q-24).                                          |
| Each error code has a documented next action.                                                                                                 | Answers Q-08. See the table in [06](./06-open-questions.md).                          |
| HTTP `200` can contain failed items. "Check every item and retain successful allocations." "Retry failed items individually."                 | Confirms the per-track error handling (BUG-11).                                       |
| A media track with no incoming packets for 30 s is garbage-collected.                                                                         | Confirms that the fallback tracks must send data (BC-05, FB-01). A limit for BUG-13.  |
| Mutations of one session must be serialized. A mutation ends only after its full SDP exchange. An overlap can give HTTP `406`.                | Confirms NEG-01. The queue belongs to the session, not to the client.                 |
| "Deduplicate repeated publication locators."                                                                                                  | Confirms the fix of BUG-19.                                                           |
| Up to 64 tracks in one request. 50 requests each second for each session.                                                                     | 32 stays the default batch size.                                                      |
| Operations that need a transport wait up to 5 s for connectivity (`session_error`, HTTP `425`).                                               | `425` means "wait and try again on the same session".                                 |
| `tracks/new`: all entries `local` or all entries `remote`.                                                                                    | Push and pull keep separate batches, as today.                                        |
