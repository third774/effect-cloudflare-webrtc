import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** A value that changes. It always has a current value. */
export interface Subscribable<A> {
  /** The current value. */
  readonly get: Effect.Effect<A>;
  /** The current value, then each change. A slow consumer gets the newest value. */
  readonly changes: Stream.Stream<A>;
}

/**
 * The current value, then the changes. A slow consumer gets the newest value
 * when it is ready, and not the values that it did not keep up with.
 */
export const latestChanges = <A>(
  ref: SubscriptionRef.SubscriptionRef<A>
): Stream.Stream<A> =>
  SubscriptionRef.changes(ref).pipe(
    Stream.buffer({ capacity: 1, strategy: "sliding" })
  );

export const fromSubscriptionRef = <A>(
  ref: SubscriptionRef.SubscriptionRef<A>
): Subscribable<A> => ({
  get: SubscriptionRef.get(ref),
  changes: latestChanges(ref)
});

export const map = <A, B>(
  self: Subscribable<A>,
  f: (a: A) => B
): Subscribable<B> => ({
  get: Effect.map(self.get, f),
  changes: Stream.map(self.changes, f)
});
