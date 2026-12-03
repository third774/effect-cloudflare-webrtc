// Spike S-1: does a browser API that needs a user gesture still work when
// the path from the click to the call goes through the Effect runtime?
//
// Each variant has one button. The click handler changes a state. A consumer
// of the state calls `probe()`, which records how far the call is from the
// click and what the real browser APIs do.
import {
  Effect,
  Layer,
  ManagedRuntime,
  Scheduler,
  Scope,
  Stream,
  SubscriptionRef
} from "effect";
import {
  BehaviorSubject,
  combineLatest,
  of,
  shareReplay,
  switchMap
} from "rxjs";

interface ProbeResult {
  variant: string;
  /** The call was made on the call stack of the click handler. */
  inHandlerStack: boolean;
  /** A macrotask ran between the click handler and the call. */
  macrotaskPassed: boolean;
  /** `navigator.userActivation.isActive` at the call, if the browser has it. */
  userActivationActive: boolean | "unsupported";
  msSinceClick: number;
  /** State of a new AudioContext after `resume()`. */
  audioContextState: string;
  /** "ok", or the name of the error of `getDisplayMedia()`. */
  displayMedia: string;
  displayMediaMessage: string;
}

declare global {
  interface Window {
    results: ProbeResult[];
    ready: boolean;
  }
}

window.results = [];

let inHandlerStack = false;
let macrotaskPassed = false;
let clickTime = 0;

function markClick() {
  inHandlerStack = true;
  macrotaskPassed = false;
  clickTime = performance.now();
  // A MessageChannel task runs before a 0 ms timer in most browsers, so it
  // is the earliest sign that the task of the click has ended.
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    macrotaskPassed = true;
    channel.port1.close();
  };
  channel.port2.postMessage(null);
}

function endClick() {
  inHandlerStack = false;
}

async function probe(variant: string): Promise<void> {
  const snapshot = {
    variant,
    inHandlerStack,
    macrotaskPassed,
    userActivationActive:
      "userActivation" in navigator
        ? navigator.userActivation.isActive
        : ("unsupported" as const),
    msSinceClick: Math.round((performance.now() - clickTime) * 100) / 100
  };

  // The two calls are made synchronously here, before the first await.
  const audioContext = new AudioContext();
  const resumed = audioContext.resume().catch(() => undefined);
  const display = navigator.mediaDevices
    .getDisplayMedia({ video: true })
    .then((stream) => {
      for (const track of stream.getTracks()) track.stop();
      return { name: "ok", message: "" };
    })
    .catch((error: unknown) =>
      error instanceof Error
        ? { name: error.name, message: error.message }
        : { name: "unknown", message: String(error) }
    );

  // Do not wait forever: an AudioContext that is not allowed stays suspended.
  await Promise.race([resumed, new Promise((r) => setTimeout(r, 300))]);
  const audioContextState = audioContext.state;
  const displayResult = await Promise.race([
    display,
    new Promise<{ name: string; message: string }>((r) =>
      setTimeout(() => r({ name: "pending", message: "prompt is open" }), 1500)
    )
  ]);
  void audioContext.close();

  const result: ProbeResult = {
    ...snapshot,
    audioContextState,
    displayMedia: displayResult.name,
    displayMediaMessage: displayResult.message
  };
  window.results.push(result);
  // For a manual test in a real browser: show the result on the page.
  const line = document.createElement("pre");
  line.textContent = JSON.stringify(result);
  document.body.appendChild(line);
}

function button(id: string, onClick: () => void) {
  const element = document.createElement("button");
  element.id = id;
  element.textContent = id;
  element.addEventListener("click", () => {
    markClick();
    onClick();
    endClick();
  });
  element.style.display = "block";
  element.style.margin = "4px";
  document.body.appendChild(element);
}

const probeEffect = (variant: string) =>
  Effect.sync(() => {
    void probe(variant);
  });

/** A stream that calls the probe when it starts, as a content source does. */
const contentStream = (variant: string) =>
  Stream.fromEffect(probeEffect(variant)).pipe(Stream.concat(Stream.never));

const runtime = ManagedRuntime.make(Layer.empty);

// --- Control: no gesture at all -------------------------------------------
// Shows that the browser really refuses the call without a gesture. Without
// this, a pass in the other variants proves nothing.
button("control-timeout", () => {
  setTimeout(() => void probe("control-timeout"), 6000);
});

// --- Control: direct call in the handler ----------------------------------
button("control-direct", () => {
  void probe("control-direct");
});

// --- RxJS, as partytracks does today ---------------------------------------
{
  const enabled$ = new BehaviorSubject(false);
  const shouldBroadcast$ = new BehaviorSubject(false);
  const content$ = new BehaviorSubject(0).pipe(
    switchMap(() => {
      void probe("rxjs");
      return of("track");
    }),
    shareReplay({ refCount: true, bufferSize: 1 })
  );
  combineLatest([enabled$, shouldBroadcast$])
    .pipe(
      switchMap(([enabled, broadcast]) =>
        enabled && broadcast ? content$ : of("fallback")
      )
    )
    .subscribe();
  button("rxjs", () => {
    enabled$.next(true);
    shouldBroadcast$.next(true);
  });
}

// --- Effect: runFork of the call --------------------------------------------
button("effect-runFork", () => {
  runtime.runFork(probeEffect("effect-runFork"));
});

// --- Effect: runFork after a yield ------------------------------------------
// Shows what one scheduler step costs.
button("effect-yieldNow", () => {
  runtime.runFork(
    Effect.yieldNow.pipe(Effect.andThen(probeEffect("effect-yieldNow")))
  );
});

// --- Effect: state -> Stream -> call ----------------------------------------
// `run` is how the click handler gives the state change to the runtime.
type Run = (effect: Effect.Effect<void>) => void;

// SubscriptionRef -> Stream.switchMap. The planned shape of the broadcast
// track.
const setupSwitchMap = (variant: string, run: Run) =>
  Effect.gen(function* () {
    const enabled = yield* SubscriptionRef.make(false);
    yield* SubscriptionRef.changes(enabled).pipe(
      Stream.switchMap((isEnabled) =>
        isEnabled ? contentStream(variant) : Stream.never
      ),
      Stream.runDrain,
      Effect.forkDetach
    );
    button(variant, () => run(SubscriptionRef.set(enabled, true)));
  });

// Two refs, zipLatest, a shared content stream, and a second consumer. The
// same number of hops as today: flags -> broadcast track -> push.
const setupDeep = (variant: string, run: Run) =>
  Effect.gen(function* () {
    const enabled = yield* SubscriptionRef.make(false);
    const shouldBroadcast = yield* SubscriptionRef.make(false);
    const content = yield* contentStream(variant).pipe(
      Stream.share({ capacity: 1, strategy: "sliding", replay: 1 })
    );
    const broadcastTrack = Stream.zipLatest(
      SubscriptionRef.changes(enabled),
      SubscriptionRef.changes(shouldBroadcast)
    ).pipe(
      Stream.switchMap(([isEnabled, broadcast]) =>
        isEnabled && broadcast ? content : Stream.succeed<void>(undefined)
      )
    );
    // The "push": a second fiber that consumes the broadcast track.
    yield* broadcastTrack.pipe(
      Stream.mapEffect((track) => Effect.succeed(track)),
      Stream.runDrain,
      Effect.forkDetach
    );
    button(variant, () =>
      run(
        Effect.gen(function* () {
          yield* SubscriptionRef.set(enabled, true);
          yield* SubscriptionRef.set(shouldBroadcast, true);
        })
      )
    );
  });

// The default scheduler of Effect uses `setTimeout(f, 0)` in a browser.
// This runtime uses microtasks.
const microtaskRuntime = ManagedRuntime.make(
  Layer.succeed(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"))
);

const setupAll = (
  target: ManagedRuntime.ManagedRuntime<never, never>,
  suffix: string
) =>
  target.runPromise(
    Effect.gen(function* () {
      // This scope stays open for the life of the page.
      const scope = yield* Scope.make();
      const fork: Run = (effect) => void target.runFork(effect);
      const sync: Run = (effect) => target.runSync(effect);
      yield* setupSwitchMap(`effect-switchMap-runFork${suffix}`, fork);
      yield* setupSwitchMap(`effect-switchMap-runSync${suffix}`, sync);
      yield* setupDeep(`effect-deep-runFork${suffix}`, fork).pipe(
        Scope.provide(scope)
      );
      yield* setupDeep(`effect-deep-runSync${suffix}`, sync).pipe(
        Scope.provide(scope)
      );
      // Let the consumer fibers start and wait for a value.
      yield* Effect.sleep("50 millis");
    })
  );

// --- Effect: the click handler awaits a promise first -----------------------
// An application can call `startBroadcasting()` after its own `await`.
button("effect-after-await", () => {
  void Promise.resolve().then(() =>
    runtime.runFork(probeEffect("effect-after-await"))
  );
});

void Promise.all([
  setupAll(runtime, ""),
  setupAll(microtaskRuntime, "-microtask")
]).then(() => {
  window.ready = true;
});
