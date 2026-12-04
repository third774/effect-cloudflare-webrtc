// A model test of `Store`, the `Readable` of the plain client API. The
// listeners can set the value or stop other subscriptions while they get a
// value, as application code does.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Store } from "../../client/Readable";

type Behavior =
  | { readonly _tag: "Record" }
  /** Sets the limit when the value is larger than the limit. */
  | { readonly _tag: "Clamp"; readonly limit: number }
  /** Stops the subscription with this index when it gets a value. */
  | { readonly _tag: "StopOther"; readonly other: number };

type Command =
  | { readonly _tag: "Subscribe"; readonly behavior: Behavior }
  | { readonly _tag: "Unsubscribe"; readonly index: number }
  | { readonly _tag: "Set"; readonly value: number };

const behavior: fc.Arbitrary<Behavior> = fc.oneof(
  fc.constant({ _tag: "Record" } as const),
  fc
    .integer({ min: 0, max: 5 })
    .map((limit) => ({ _tag: "Clamp", limit }) as const),
  fc.nat(5).map((other) => ({ _tag: "StopOther", other }) as const)
);

const command: fc.Arbitrary<Command> = fc.oneof(
  behavior.map((behavior) => ({ _tag: "Subscribe", behavior }) as const),
  fc.nat(5).map((index) => ({ _tag: "Unsubscribe", index }) as const),
  fc
    .integer({ min: 0, max: 9 })
    .map((value) => ({ _tag: "Set", value }) as const)
);

interface Subscription {
  readonly values: number[];
  active: boolean;
  /** Values that came after the subscription was stopped. */
  late: number;
  readonly stop: () => void;
}

function run(commands: ReadonlyArray<Command>) {
  let activations = 0;
  let deactivations = 0;
  const store = new Store(0, {
    onActive: () => {
      activations++;
      return () => {
        deactivations++;
      };
    }
  });
  const subscriptions: Subscription[] = [];
  const stop = (subscription: Subscription | undefined) => {
    if (subscription === undefined || !subscription.active) return;
    subscription.active = false;
    subscription.stop();
  };
  for (const command of commands) {
    switch (command._tag) {
      case "Subscribe": {
        const { behavior } = command;
        const values: number[] = [];
        const subscription: Subscription = {
          values,
          active: true,
          late: 0,
          stop: () => {}
        };
        const unsubscribe = store.subscribe((value) => {
          if (!subscription.active) subscription.late++;
          values.push(value);
          if (behavior._tag === "Clamp" && value > behavior.limit) {
            store.set(behavior.limit);
          }
          if (behavior._tag === "StopOther") {
            stop(subscriptions[behavior.other]);
          }
        });
        Object.assign(subscription, { stop: unsubscribe });
        subscriptions.push(subscription);
        break;
      }
      case "Unsubscribe":
        stop(subscriptions[command.index]);
        break;
      case "Set":
        store.set(command.value);
        break;
    }
  }
  return { store, subscriptions, activations, deactivations };
}

describe("Store (model)", () => {
  it("each active subscription has the current value as its last value", () => {
    fc.assert(
      fc.property(fc.array(command, { maxLength: 12 }), (commands) => {
        const { store, subscriptions } = run(commands);
        for (const subscription of subscriptions) {
          if (!subscription.active) continue;
          expect(subscription.values.at(-1)).toBe(store.get());
        }
      }),
      { numRuns: 2000 }
    );
  });

  it("a subscription gets no value after it is stopped", () => {
    fc.assert(
      fc.property(fc.array(command, { maxLength: 12 }), (commands) => {
        const { subscriptions } = run(commands);
        for (const subscription of subscriptions) {
          expect(subscription.late).toBe(0);
        }
      }),
      { numRuns: 2000 }
    );
  });

  it("onActive and its cleanup follow the number of subscriptions", () => {
    fc.assert(
      fc.property(fc.array(command, { maxLength: 12 }), (commands) => {
        const { subscriptions, activations, deactivations } = run(commands);
        const active = subscriptions.filter((s) => s.active).length;
        expect(activations - deactivations).toBe(active > 0 ? 1 : 0);
      }),
      { numRuns: 2000 }
    );
  });
});
