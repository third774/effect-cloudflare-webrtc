import { from } from "rxjs";
import { describe, expect, it } from "vitest";

import { isReadable, Store, writable } from "../../client/Readable";

describe("Readable", () => {
  it("Q-03 it has a current value, and a subscriber gets it immediately", () => {
    const value = writable(1);
    expect(value.get()).toBe(1);
    const seen: number[] = [];
    const unsubscribe = value.subscribe((next) => seen.push(next));
    value.set(2);
    value.set(2);
    value.set(3);
    unsubscribe();
    value.set(4);
    expect(seen).toEqual([1, 2, 3]);
    expect(value.get()).toBe(4);
  });

  it("two subscriptions of one function are separate", () => {
    const value = writable(0);
    const seen: number[] = [];
    const listener = (next: number) => seen.push(next);
    const first = value.subscribe(listener);
    const second = value.subscribe(listener);
    first();
    first();
    value.set(1);
    second();
    expect(seen).toEqual([0, 0, 1]);
  });

  it("the store is active only while it has a subscriber", () => {
    const events: string[] = [];
    const store = new Store(0, {
      onActive: () => {
        events.push("active");
        return () => events.push("idle");
      }
    });
    store.get();
    expect(events).toEqual([]);
    const first = store.subscribe(() => {});
    const second = store.subscribe(() => {});
    first();
    expect(events).toEqual(["active"]);
    second();
    store.subscribe(() => {})();
    expect(events).toEqual(["active", "idle", "active", "idle"]);
  });

  it("Q-19 rxjs.from(readable) gives the current value and each change", () => {
    const value = writable("a");
    const seen: string[] = [];
    const subscription = from(value).subscribe((next) => seen.push(next));
    value.set("b");
    subscription.unsubscribe();
    value.set("c");
    expect(seen).toEqual(["a", "b"]);
  });

  it("a MediaStreamTrack is not a Readable", () => {
    expect(isReadable(writable(1))).toBe(true);
    expect(isReadable({ kind: "audio" })).toBe(false);
    expect(isReadable(undefined)).toBe(false);
  });
});
