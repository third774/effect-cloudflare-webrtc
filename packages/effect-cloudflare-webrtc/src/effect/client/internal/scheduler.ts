import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";

// The default scheduler of Effect uses `setTimeout(f, 0)` in a browser.
// Browsers slow down timers in a hidden page, and a timer task puts distance
// between a user gesture and the browser call that needs it. Microtasks have
// neither problem. See Q-22 in wiki/06-open-questions.md.
export const microtaskScheduler = new Scheduler.MixedScheduler("sync");

/** Runs the effect, and the fibers that it forks, on microtasks. */
export const withMicrotaskScheduler = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Scheduler.Scheduler, microtaskScheduler);
