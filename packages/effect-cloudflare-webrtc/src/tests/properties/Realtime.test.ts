// A model test of `Realtime` on the fake SFU: random sequences of pushes,
// pulls, closes and waits. The SFU must have one open track for each open
// push and for each remote track that is pulled (two pulls of a track share
// it), also when a close comes before the negotiation ends.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Realtime } from "../../effect/client/Realtime";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { advance, makeTestEnvironment } from "../helpers";

import type { FakeSfu } from "../fakes/FakeSfu";

type Command =
  | { readonly _tag: "Push" }
  | { readonly _tag: "Pull"; readonly trackName: string }
  | { readonly _tag: "Close"; readonly index: number }
  | { readonly _tag: "Wait"; readonly millis: number };

const command: fc.Arbitrary<Command> = fc.oneof(
  fc.constant({ _tag: "Push" } as const),
  fc
    .constantFrom("camera", "mic", "screen")
    .map((trackName) => ({ _tag: "Pull", trackName }) as const),
  fc.nat(7).map((index) => ({ _tag: "Close", index }) as const),
  fc
    .integer({ min: 0, max: 40 })
    .map((millis) => ({ _tag: "Wait", millis }) as const)
);

/** The tracks that the SFU has open, in each session. */
const openTracks = (sfu: FakeSfu) =>
  [...sfu.sessions.values()].reduce(
    (count, session) =>
      count +
      [...session.pushed.keys(), ...session.pulled.keys()].filter(
        (mid) => !session.closed.includes(mid)
      ).length,
    0
  );

interface Item {
  readonly scope: Scope.Closeable;
  /** The remote track name of a pull. */
  readonly pulled: string | undefined;
  open: boolean;
}

/** The tracks that the SFU must have open for these items. */
const expectedTracks = (items: ReadonlyArray<Item>) => {
  const open = items.filter((item) => item.open);
  const pushes = open.filter((item) => item.pulled === undefined).length;
  const pulls = new Set(open.flatMap((item) => item.pulled ?? [])).size;
  return pushes + pulls;
};

const run = (commands: ReadonlyArray<Command>) => {
  const env = makeTestEnvironment();
  return Effect.gen(function* () {
    const realtime = yield* Realtime;
    const items: Item[] = [];
    for (const [step, command] of commands.entries()) {
      switch (command._tag) {
        case "Push": {
          const scope = yield* Scope.make();
          yield* realtime
            .push(Stream.make(new FakeMediaStreamTrack("audio")), {
              trackName: `track-${step}`
            })
            .pipe(Scope.provide(scope));
          items.push({ scope, pulled: undefined, open: true });
          break;
        }
        case "Pull": {
          const scope = yield* Scope.make();
          yield* realtime
            .pull({
              sessionId: "publisher",
              trackName: command.trackName,
              location: "remote"
            })
            .pipe(Scope.provide(scope));
          items.push({ scope, pulled: command.trackName, open: true });
          break;
        }
        case "Close": {
          const item = items[command.index % Math.max(1, items.length)];
          if (item === undefined || !item.open) break;
          item.open = false;
          yield* Scope.close(item.scope, Exit.void);
          break;
        }
        case "Wait":
          yield* advance(command.millis);
          break;
      }
    }
    yield* advance(300);
    const whileOpen = {
      sfu: openTracks(env.sfu),
      expected: expectedTracks(items)
    };
    for (const item of items) {
      if (item.open) yield* Scope.close(item.scope, Exit.void);
    }
    yield* advance(300);
    const afterClose = openTracks(env.sfu);
    // The idle time of the session is 5 s.
    yield* TestClock.adjust("6 seconds");
    yield* advance(10);
    const session = yield* realtime.session.get;
    return { whileOpen, afterClose, session: session._tag };
  }).pipe(
    Effect.provide(env.layer),
    Effect.provide(TestClock.layer()),
    Effect.scoped,
    Effect.runPromise
  );
};

describe("Realtime (model)", () => {
  it("the SFU has one open track for each open push and each pulled track, and none after the last close", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command, { minLength: 1, maxLength: 10 }),
        async (commands) => {
          const result = await run(commands);
          expect(result.whileOpen.sfu).toBe(result.whileOpen.expected);
          expect(result.afterClose).toBe(0);
          expect(result.session).toBe("Idle");
        }
      ),
      { numRuns: 100 }
    );
  }, 120_000);
});
