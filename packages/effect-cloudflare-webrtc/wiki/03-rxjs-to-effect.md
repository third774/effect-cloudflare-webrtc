# 03 RxJS to Effect

This page shows which Effect module replaces each RxJS pattern in
`partytracks`, what becomes better, and where the risks are.

All module and function names were found in `effect@4.1.7`. They were not
compiled in a real implementation. Each mapping must be confirmed in a spike
(see the end of this page).

## 1. Is `Stream` the equivalent of `Observable`?

Partly. The two are different in important ways.

| Property      | RxJS `Observable`                                | Effect `Stream`                                                            |
| ------------- | ------------------------------------------------ | -------------------------------------------------------------------------- |
| Direction     | Push. The producer calls the subscriber.         | Pull. The consumer asks for the next elements. Buffers connect the two.    |
| Timing        | Synchronous by default. Re-entrancy is possible. | Runs in fibers. No re-entrancy.                                            |
| Errors        | Not typed.                                       | Typed (`Stream<A, E, R>`).                                                 |
| Resources     | Teardown functions, added by hand.               | `Scope` and finalizers. Release order is guaranteed, also on interruption. |
| Sharing       | `shareReplay`, `share` with options.             | `Stream.share` (needs a `Scope`), `SubscriptionRef`, `RcRef`, `RcMap`.     |
| Current value | `BehaviorSubject`.                               | `SubscriptionRef`.                                                         |
| Dependencies  | Closures.                                        | Services (`Context`) and `Layer`.                                          |
| Time in tests | `TestScheduler`.                                 | `TestClock`.                                                               |

**Conclusion.** `Stream` is the correct type for the _inputs and outputs_ of
the Effect API. But most of the "observables" in `partytracks` are not event
streams. They are **state that changes with time and that owns a resource**:
the current session, the current track, the current metadata. In Effect, the
natural model for that is:

- a `Scope` for the lifetime
- a `SubscriptionRef` for the current state
- a fiber that keeps the state correct
- `Stream` as the view of the changes

This is the main design decision. See [04 Effect API](./04-api-effect.md).

## 2. Pattern mapping

| RxJS pattern in `partytracks`                          | Where                         | Effect replacement                                                                        |
| ------------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------- |
| `new Observable(subscriber => teardown)`               | all sources                   | `Effect.acquireRelease` in a `Scope`, or `Stream.callback`                                |
| `BehaviorSubject`                                      | broadcast flags, device ID    | `SubscriptionRef`                                                                         |
| `ReplaySubject` (no limit)                             | `transceiver$`                | `PubSub` (live events only)                                                               |
| `shareReplay({refCount: true, bufferSize: 1})`         | session, push, pull, devices  | `Stream.share({replay: 1})`, or `RcRef` + `SubscriptionRef`                               |
| `share({resetOnComplete, resetOnError})`               | resilient track, screen share | `RcRef` (a new acquisition after release)                                                 |
| `switchMap`                                            | all pipelines                 | `Stream.switchMap`, or a fiber that is interrupted and started again (`FiberHandle`)      |
| `combineLatest`                                        | push, pull, priority          | `Stream.zipLatestAll`, or a read of more than one `SubscriptionRef`                       |
| `withLatestFrom`                                       | push, pull                    | A read of a `SubscriptionRef`. It always has a value, so BUG-10 cannot occur.             |
| `distinctUntilChanged`                                 | devices, metadata             | `Stream.changes`, `Stream.changesWith`                                                    |
| `concat(...attempts, throwError)`                      | resilient track               | A loop in `Effect.gen` that tries each device                                             |
| `fromEvent`                                            | DOM events                    | `Stream.fromEventListener`, or a listener in `Effect.acquireRelease`                      |
| `retry` with a delay function                          | session, push, pull           | `Effect.retry` / `Stream.retry` with a `Schedule` (`Schedule.exponential`, a cap, jitter) |
| `fromFetch` (custom copy)                              | session                       | `HttpClient` from Effect (Q-17). Interruption aborts the request.                         |
| `FIFOScheduler` (promise chain)                        | negotiation                   | `Semaphore` with one permit, or one worker fiber with a `Queue`                           |
| `BulkRequestDispatcher` (`setTimeout(0)`)              | push, pull, close             | `Request` + `RequestResolver` (`batchN(32)`), or a `Queue` that a worker drains           |
| `setTimeout` timers (7 s, 5 s)                         | ICE, signaling, transceiver   | `Effect.timeout`, `Effect.sleep`. `TestClock` controls them in tests.                     |
| `tap({error})` plus re-entrant `disableSource` (BC-11) | broadcast track               | An explicit `catch` that changes the state and reports the error                          |
| `logger` with a global level                           | all                           | `Effect.log*` with annotations and spans                                                  |
| `History` (`EventTarget`)                              | API log                       | A ring buffer in a `Ref` and a `PubSub` of typed events                                   |

## 3. What becomes better

1. **Cleanup is structural.** Today, each teardown is added by hand, and some
   paths were missed (BUG-18, BUG-21, BUG-29). With `Scope`, a resource that
   is acquired is always released, also when a fiber is interrupted between
   two `await` points (ACQ-13 becomes automatic).
2. **Errors have types and a place to go.** Today, push and pull errors
   disappear (BUG-11, BUG-12, BUG-14, BUG-20, BUG-22). Each operation gets a
   typed error. The retry policy is a `Schedule` that the caller can replace.
3. **State is explicit.** A tagged union says "reconnecting" or "retrying".
   A stale value cannot be emitted as a current value (BUG-15).
4. **No dependence on synchronous re-entrancy.** BC-11 works today only
   because a subject is changed while its error notification is in progress.
5. **Tests with time.** The 7 s ICE timer, the 5 s timeouts, and the backoff
   can be tested with `TestClock` and fake services. Today there are tests
   only for `FIFOScheduler` and `BulkRequestDispatcher`.
6. **Browser APIs are services.** `RTCPeerConnection`, `mediaDevices`,
   `permissions`, `localStorage`, and `fetch` go behind services. Tests supply
   fakes with a `Layer`. No browser is necessary for most tests.

## 4. Risks

### RISK-1 User activation

`getDisplayMedia()`, `AudioContext.resume()`, and `HTMLMediaElement.play()`
must run while a user gesture is active. Browsers have different rules. Safari
is the most strict.

Today the path from a click to `getDisplayMedia()` is fully synchronous
(`BehaviorSubject.next` to `switchMap` to `subscribe`). With fibers, there can
be a scheduler step between the click and the call.

Result of spike S-1: the browsers accept the call. A state change that goes
through a `Stream` is not synchronous (the default scheduler uses a timer),
but user activation lasts for a time after the click. Chromium, WebKit, and
Firefox were tested with Playwright. Safari on macOS and on iOS must be
tested by hand. See [07](./07-spike-results.md) and Q-22.

Mitigation, if Safari needs it: a microtask scheduler (Q-22), or the plain
API calls the browser API directly in the click handler and gives the
promise to the core.

### RISK-2 Buffers and stale values

A `Stream` consumer that is slow can receive an old track from a buffer. For
state, the rule is: **latest wins**. Each state stream must use replay of 1
and a sliding buffer of 1. A queue of old `MediaStreamTrack` values must not
be possible. `SubscriptionRef` gives replay of 1, but it does not limit the
queue of each subscriber: in Effect 4, `SubscriptionRef.changes` is an
unbounded `PubSub` with replay 1. Thus each state stream adds
`Stream.buffer({ capacity: 1, strategy: "sliding" })`. The helper
`latestChanges` in `Subscribable.ts` does this (BUG-38).

### RISK-3 Finalizers that need the network

Closing a track needs a negotiation (CLOSE-04). A finalizer cannot be
interrupted. If the close runs inside the finalizer of the push, a slow
network blocks the closing of the scope.

Proposed rule: the finalizer of a push or pull only **gives the close request
to the session**. The session owns a close queue and does the negotiation in
its own scope. When the session itself closes, the queue is dropped, because
the peer connection is closed (CLOSE-05).

### RISK-4 Batching semantics

`BulkRequestDispatcher` batches "all calls in this event loop turn". Effect
fibers do not run in one synchronous turn. `RequestResolver` batches requests
that are made in the same scheduler step, and can add a delay
(`RequestResolver.setDelay`). The batch window must be selected with a
measurement: 40 `pull` calls from one React render must give two requests
(NEG-03), not 40. Result of spike S-2: `RequestResolver` with `batchN(32)`
and `setDelay` gives two requests.

### RISK-5 Bundle size

`rxjs` operators tree-shake well. The Effect runtime has a minimum size that
is larger. The plain API users pay this cost without direct benefit. The size
of a minimal client must be measured and compared with `partytracks@0.0.56`.
Result of spike S-3: 57.5 kB gzip against 16.4 kB (Q-23).

### RISK-6 One copy of `effect`

Services are found by identity. If the application and `effect-cloudflare-webrtc` load two
copies of `effect`, the Effect API does not work. `effect` must be a
`peerDependency` (decided, Q-06).

### RISK-7 API stability of Effect 4 modules

Use core modules: `Effect`, `Stream`, `Scope`, `Layer`, `Context`,
`Schedule`, `SubscriptionRef`, `Ref`, `Queue`, `PubSub`, `Semaphore`,
`RcRef`, `RcMap`, `Duration`, `Data`. Decided: `Schema` (Q-18) and `HttpClient` from `effect/http` (Q-17)
are also used. `effect/reactivity` (`Atom`) is not used (Q-03).

The target is `effect@^4` (Q-06). The module paths are those of
`effect@4.1.7`.

### RISK-8 Timers in a hidden page

Found in spike S-1. The default scheduler of Effect uses `setTimeout(f, 0)`
in a browser. Browsers slow down timers in a page that is hidden. A fiber of
`effect-cloudflare-webrtc` in a background tab could wake up late. This was not measured.
Decided: `effect-cloudflare-webrtc` uses a microtask scheduler (Q-22).

### RISK-9 Import style

Found in spike S-3. With esbuild, an import from the `effect` barrel makes
the bundle about three times larger than a deep import
(`effect/Effect`). Each source file of `effect-cloudflare-webrtc` must use deep imports.

## 5. Spikes

The spikes ran on 2026-12-02. The results are in
[07 Spike results](./07-spike-results.md).

| ID  | Question                                                                                                               | Status                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| S-1 | Does a click to `getDisplayMedia()` / `AudioContext.resume()` through the Effect core work in Safari, Chrome, Firefox? | Works in three engines. Safari on macOS and iOS: not tested, assumed to work. |
| S-2 | `RequestResolver` or a hand-made queue for batching? What is the batch window?                                         | Done. `RequestResolver` with `batchN(32)` and `setDelay`.                     |
| S-3 | Bundle size of a minimal push and pull client.                                                                         | Done. 57.5 kB gzip against 16.4 kB today. Accepted (Q-23).                    |
| S-4 | Does the SFU accept an ICE restart, so that a reconnect does not need a new session?                                   | Documentation only: not described. Not tested on a live SFU.                  |
| S-5 | What does the SFU do with an offer that has media sections that the request does not list?                             | Not tested. A design change removes the question.                             |
| S-6 | Does the fetch `HttpClient` pass `redirect: "manual"` and `credentials`, and report a response status of `0`?          | Done. Yes. The trace headers stay on by default (Q-25).                       |
