import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** A value that changes. It always has a current value. */
export interface Subscribable<A> {
  /** The current value. */
  readonly get: Effect.Effect<A>;
  /** The current value, then each change. */
  readonly changes: Stream.Stream<A>;
}

export const fromSubscriptionRef = <A>(
  ref: SubscriptionRef.SubscriptionRef<A>
): Subscribable<A> => ({
  get: SubscriptionRef.get(ref),
  changes: SubscriptionRef.changes(ref)
});

export const map = <A, B>(
  self: Subscribable<A>,
  f: (a: A) => B
): Subscribable<B> => ({
  get: Effect.map(self.get, f),
  changes: Stream.map(self.changes, f)
});
