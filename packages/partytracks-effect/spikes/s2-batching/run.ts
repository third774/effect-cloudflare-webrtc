// Spike S-2: how to batch negotiation requests (NEG-02, NEG-03).
//
// Today `BulkRequestDispatcher` puts all calls of one event loop turn into
// one request, with a maximum of 32 entries. This spike compares two Effect
// implementations for 40 requests that arrive in different patterns.
//
//   A. `Request` + `RequestResolver` (with `batchN(32)`)
//   B. A hand-made `Queue` with one worker fiber
//
// Run: npx esbuild s2-batching/run.ts --bundle --platform=node --format=esm | node --input-type=module
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Queue,
  Request,
  RequestResolver,
  Scheduler
} from "effect";

const MAX_BATCH = 32;
const COUNT = 40;

interface BatchLog {
  sizes: number[];
}

// --- A. RequestResolver ------------------------------------------------------

class PullTrack extends Request.TaggedClass("PullTrack")<
  { readonly trackName: string },
  string
> {}

const makeResolverApi = (log: BatchLog, delay?: number) => {
  let resolver = RequestResolver.make<PullTrack>((entries) =>
    Effect.sync(() => {
      log.sizes.push(entries.length);
      for (const entry of entries) {
        entry.completeUnsafe(Exit.succeed(`mid-${entry.request.trackName}`));
      }
    })
  ).pipe(RequestResolver.batchN(MAX_BATCH));
  if (delay !== undefined) {
    resolver = resolver.pipe(RequestResolver.setDelay(delay));
  }
  return (trackName: string) =>
    Effect.request(new PullTrack({ trackName }), resolver);
};

// --- B. Queue + worker -------------------------------------------------------

interface QueueEntry {
  readonly trackName: string;
  readonly result: Deferred.Deferred<string>;
  cancelled: boolean;
}

const makeQueueApi = (log: BatchLog, window: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<QueueEntry>();
    yield* Effect.gen(function* () {
      // Wait for the first entry, let the batch window pass, then take all
      // entries that arrived, to a maximum of one batch.
      // (`Queue.takeBetween` with a minimum of 0 always returns an empty
      // array in effect@4.1.7, so the first entry is awaited with `peek`.)
      yield* Queue.peek(queue);
      yield* window;
      const taken = yield* Queue.takeBetween(queue, 1, MAX_BATCH);
      const batch = taken.filter((entry) => !entry.cancelled);
      if (batch.length === 0) return;
      log.sizes.push(batch.length);
      for (const entry of batch) {
        yield* Deferred.succeed(entry.result, `mid-${entry.trackName}`);
      }
    }).pipe(Effect.forever, Effect.forkDetach);

    return (trackName: string) =>
      Effect.gen(function* () {
        const entry: QueueEntry = {
          trackName,
          result: yield* Deferred.make<string>(),
          cancelled: false
        };
        yield* Queue.offer(queue, entry);
        return yield* Deferred.await(entry.result).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              entry.cancelled = true;
            })
          )
        );
      });
  });

// --- Arrival patterns --------------------------------------------------------

type Api = (trackName: string) => Effect.Effect<string>;
type Runtime = ManagedRuntime.ManagedRuntime<never, never>;

const patterns: Record<
  string,
  (runtime: Runtime, api: Api) => Promise<unknown>
> = {
  // 40 `runFork` calls in one synchronous loop. This is what 40 React
  // effects in one commit do with the plain API.
  "40 runFork calls in one turn": (runtime, api) =>
    Promise.all(
      Array.from({ length: COUNT }, (_, i) => runtime.runPromise(api(`t${i}`)))
    ),
  // One fiber that starts 40 child fibers. This is what an Effect
  // application does with `Effect.forEach(..., {concurrency: "unbounded"})`.
  "40 fibers from one parent fiber": (runtime, api) =>
    runtime.runPromise(
      Effect.forEach(
        Array.from({ length: COUNT }, (_, i) => `t${i}`),
        api,
        { concurrency: "unbounded" }
      )
    ),
  // Each call in its own microtask.
  "40 calls, one microtask apart": async (runtime, api) => {
    const all: Promise<string>[] = [];
    for (let i = 0; i < COUNT; i++) {
      all.push(runtime.runPromise(api(`t${i}`)));
      await Promise.resolve();
    }
    return Promise.all(all);
  },
  // Each call in its own macrotask. Today these are 40 requests.
  "40 calls, one macrotask apart": async (runtime, api) => {
    const all: Promise<string>[] = [];
    for (let i = 0; i < COUNT; i++) {
      all.push(runtime.runPromise(api(`t${i}`)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return Promise.all(all);
  }
};

// --- Schedulers --------------------------------------------------------------

const schedulers: Record<string, Scheduler.Scheduler> = {
  // What Effect uses in a browser: `setTimeout(f, 0)`.
  "timer scheduler (browser default)": new Scheduler.MixedScheduler(
    "async",
    (f) => {
      const timer = setTimeout(f, 0);
      return () => clearTimeout(timer);
    }
  ),
  "microtask scheduler": new Scheduler.MixedScheduler("sync")
};

const summary = (sizes: number[]) => {
  const shown =
    sizes.length > 4
      ? `${sizes.slice(0, 3).join(", ")}, ... (${sizes.length} in total)`
      : sizes.join(", ");
  return `${sizes.length} batch${sizes.length === 1 ? "" : "es"} [${shown}]`;
};

for (const [schedulerName, scheduler] of Object.entries(schedulers)) {
  console.log(`\n## ${schedulerName}`);
  const runtime = ManagedRuntime.make(
    Layer.succeed(Scheduler.Scheduler, scheduler)
  );
  const rows: Record<string, Record<string, string>> = {};
  for (const [patternName, pattern] of Object.entries(patterns)) {
    const row: Record<string, string> = {};

    const resolverLog: BatchLog = { sizes: [] };
    await pattern(runtime, makeResolverApi(resolverLog));
    row["A. RequestResolver"] = summary(resolverLog.sizes);

    const delayLog: BatchLog = { sizes: [] };
    await pattern(runtime, makeResolverApi(delayLog, 1));
    row["A. RequestResolver, 1 ms delay"] = summary(delayLog.sizes);

    const yieldLog: BatchLog = { sizes: [] };
    await pattern(
      runtime,
      await runtime.runPromise(makeQueueApi(yieldLog, Effect.yieldNow))
    );
    row["B. Queue, window = yieldNow"] = summary(yieldLog.sizes);

    const sleepLog: BatchLog = { sizes: [] };
    await pattern(
      runtime,
      await runtime.runPromise(makeQueueApi(sleepLog, Effect.sleep(0)))
    );
    row["B. Queue, window = sleep(0)"] = summary(sleepLog.sizes);

    rows[patternName] = row;
  }
  for (const [patternName, row] of Object.entries(rows)) {
    console.log(`\n${patternName}`);
    for (const [name, value] of Object.entries(row)) {
      console.log(`  ${name.padEnd(32)} ${value}`);
    }
  }

  // Interruption: 10 requests, 5 are interrupted before the batch is sent.
  // Today the interrupted entries are still sent (and then closed).
  console.log("\n10 calls in one turn, 5 interrupted before the batch is sent");
  for (const [name, makeApi] of [
    [
      "A. RequestResolver",
      (log: BatchLog) => Promise.resolve(makeResolverApi(log))
    ],
    [
      "B. Queue, window = sleep(0)",
      (log: BatchLog) => runtime.runPromise(makeQueueApi(log, Effect.sleep(0)))
    ]
  ] as const) {
    const log: BatchLog = { sizes: [] };
    const api = await makeApi(log);
    const fibers = Array.from({ length: 10 }, (_, i) =>
      runtime.runFork(api(`t${i}`))
    );
    for (const fiber of fibers.slice(0, 5)) {
      runtime.runFork(Fiber.interrupt(fiber));
    }
    await runtime.runPromise(
      Effect.forEach(fibers, (fiber) => Fiber.await(fiber))
    );
    console.log(`  ${name.padEnd(32)} ${summary(log.sizes)}`);
  }
  await runtime.dispose();
}
