import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scheduler from "effect/Scheduler";
import * as Stream from "effect/Stream";

import { microtaskScheduler } from "../effect/client/internal/scheduler";
import { loggerLayer } from "./logging";

import type * as ManagedRuntime from "effect/ManagedRuntime";
import type { LogEntry, LogLevel } from "./logging";
import type { Readable } from "./Readable";

/** The logger and the scheduler of an internal runtime. */
export const runtimeServices = (logging: {
  readonly logLevel?: LogLevel | undefined;
  readonly logger?: ((entry: LogEntry) => void) | undefined;
}): Layer.Layer<never> =>
  Layer.merge(
    loggerLayer(logging),
    // Microtasks keep the browser call near the user gesture that caused it.
    Layer.succeed(Scheduler.Scheduler, microtaskScheduler)
  );

/** Runs the effect. The promise rejects with the error of the effect. */
export const settle = <R, A, E>(
  runtime: ManagedRuntime.ManagedRuntime<R, never>,
  effect: Effect.Effect<A, E, R>
): Promise<A> =>
  runtime.runPromiseExit(effect).then((exit) => {
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  });

/** Calls the function with each value. Returns a function that stops it. */
export const forward = <R, A, E>(
  runtime: ManagedRuntime.ManagedRuntime<R, never>,
  stream: Stream.Stream<A, E, R>,
  f: (value: A) => void
): (() => void) => {
  const fiber = runtime.runFork(
    Stream.runForEach(stream, (value) => Effect.sync(() => f(value)))
  );
  return () => {
    runtime.runFork(Fiber.interrupt(fiber));
  };
};

/** The defined values of the `Readable`, while the stream has a consumer. */
export const streamOf = <A>(
  readable: Readable<A | undefined>
): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        readable.subscribe((value) => {
          if (value !== undefined) Queue.offerUnsafe(queue, value);
        })
      ),
      (unsubscribe) => Effect.sync(unsubscribe)
    )
  );
