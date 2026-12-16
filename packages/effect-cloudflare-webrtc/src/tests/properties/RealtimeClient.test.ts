// A model test of `RealtimeClient` on the fake SFU: random sequences of pushes,
// pulls, closes and waits. The SFU must have one open track for each open
// push and for each remote track that is pulled (two pulls of a track share
// it), also when a close comes before the negotiation ends.
import { fakeStream } from "../fakes/broadcast";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { RealtimeClient } from "../../effect/client/RealtimeClient";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { advance, eventually, makeTestEnvironment } from "../helpers";

import type { FakeSfu } from "../fakes/FakeSfu";

type Command =
  | {
      readonly _tag: "Gate";
      readonly target: "rtc" | "sfu";
      readonly hold: boolean;
    }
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

const openTracks = (sfu: FakeSfu, sessionId?: string) =>
  [...sfu.sessions]
    .filter(([id]) => sessionId === undefined || id === sessionId)
    .map(([, session]) => session)
    .flatMap((session) => [
      ...[...session.pushed]
        .filter(([mid]) => !session.closed.includes(mid))
        .map(([, name]) => "push:" + name),
      ...[...session.pulled]
        .filter(([mid]) => !session.closed.includes(mid))
        .map(([, track]) => "pull:" + track.sessionId + ":" + track.trackName)
    ])
    .sort();
interface Item {
  readonly scope: Scope.Closeable;
  readonly identity: string;
  open: boolean;
}

/** The tracks that the SFU must have open for these items. */
const expectedTracks = (items: ReadonlyArray<Item>) => {
  const open = items.filter((item) => item.open);
  return [...new Set(open.map((item) => item.identity))].sort();
};

const run = (commands: ReadonlyArray<Command>) => {
  const env = makeTestEnvironment();
  const gates = { rtc: Latch.makeUnsafe(true), sfu: Latch.makeUnsafe(true) };
  const blocked = new Set<string>();
  const wait = (target: keyof typeof gates) =>
    Effect.suspend(() => {
      if (!gates[target].isOpen()) blocked.add(target);
      return gates[target].await;
    });
  env.peerConnections.configure = (pc) => {
    pc.beforeOperation = () => Effect.runPromise(wait("rtc"));
  };
  // Hold the reply after the SFU has allocated tracks, so cancellation must clean them up.
  env.sfu.beforeResponse = (request) =>
    request.path.endsWith("/tracks/new") ? wait("sfu") : Effect.void;
  return Effect.gen(function* () {
    const realtime = yield* RealtimeClient;
    const items: Item[] = [];
    for (const [step, command] of commands.entries()) {
      switch (command._tag) {
        case "Gate": {
          const gate = gates[command.target];
          yield* command.hold ? gate.close : gate.open;
          break;
        }
        case "Push": {
          const scope = yield* Scope.make();
          yield* realtime
            .push(fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))), {
              trackName: `track-${step}`
            })
            .pipe(Scope.provide(scope));
          items.push({
            scope,
            identity: `push:track-${step}`,
            open: true
          });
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
          items.push({
            scope,
            identity: "pull:publisher:" + command.trackName,
            open: true
          });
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
    yield* gates.rtc.open;
    yield* gates.sfu.open;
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
    const session = yield* realtime.sessionState.get;
    return { blocked, whileOpen, afterClose, session: session._tag };
  }).pipe(
    Effect.provide(env.layer),
    Effect.provide(TestClock.layer()),
    Effect.scoped,
    Effect.runPromise
  );
};

describe("RealtimeClient (model)", () => {
  it("preserves track identities when signaling or SFU responses cross scope closure", async () => {
    const gate = fc.record({
      _tag: fc.constant("Gate" as const),
      target: fc.constantFrom("rtc" as const, "sfu" as const),
      hold: fc.boolean()
    });
    await fc.assert(
      fc.asyncProperty(
        gate,
        fc.boolean(),
        fc.array(fc.oneof(command, gate), { maxLength: 10 }),
        async (first, push, rest) => {
          const result = await run([
            { ...first, hold: true },
            push ? { _tag: "Push" } : { _tag: "Pull", trackName: "camera" },
            { _tag: "Wait", millis: 50 },
            ...rest,
            { _tag: "Close", index: 0 }
          ]);
          expect(result.blocked.has(first.target)).toBe(true);
          expect(result.whileOpen.sfu).toEqual(result.whileOpen.expected);
          expect(result.afterClose).toEqual([]);
          expect(result.session).toBe("Idle");
        }
      ),
      { numRuns: 100 }
    );
  }, 120_000);

  it("the SFU has one open track for each open push and each pulled track, and none after the last close", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command, { minLength: 1, maxLength: 10 }),
        async (commands) => {
          const result = await run(commands);
          expect(result.whileOpen.sfu).toEqual(result.whileOpen.expected);
          expect(result.afterClose).toEqual([]);
          expect(result.session).toBe("Idle");
        }
      ),
      { numRuns: 100 }
    );
  }, 120_000);
});

// The fake SFU retains abandoned sessions indefinitely. Only the replacement
// owns live subscriptions. A late completion must leave both sessions alone.
it("isolates outstanding operations across peer and ICE failures", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        failure: fc.constantFrom("peer", "ice"),
        boundary: fc.constantFrom("rtc", "sfu"),
        push: fc.boolean(),
        closePending: fc.boolean(),
        release: fc.constantFrom("during-backoff", "after-recovery"),
        delay: fc.integer({ min: 0, max: 180 })
      }),
      async ({ failure, boundary, push, closePending, release, delay }) => {
        const env = makeTestEnvironment();
        const gate = Latch.makeUnsafe(false);
        let entered = false,
          finished = false;
        const hold = () => {
          entered = true;
          return Effect.runPromise(gate.await).then(() => {
            finished = true;
          });
        };
        await Effect.gen(function* () {
          const realtime = yield* RealtimeClient;
          const anchor = yield* Scope.make();
          const pending = yield* Scope.make();
          yield* realtime
            .pull({
              location: "remote",
              sessionId: "publisher",
              trackName: "anchor"
            })
            .pipe(Scope.provide(anchor));
          yield* advance(80);
          const old = env.peerConnections.latest();
          expect(old.connectionState).toBe("connected");
          if (boundary === "rtc") old.beforeOperation = hold;
          else
            env.sfu.beforeResponse = (request) =>
              request.path === "/sessions/session-0/tracks/new"
                ? Effect.promise(hold)
                : Effect.void;
          if (push)
            yield* realtime
              .push(
                fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
                {
                  trackName: "pending"
                }
              )
              .pipe(Scope.provide(pending));
          else
            yield* realtime
              .pull({
                location: "remote",
                sessionId: "publisher",
                trackName: "pending"
              })
              .pipe(Scope.provide(pending));
          yield* eventually(() => entered);
          if (failure === "peer") old.setConnectionState("failed");
          else old.setIceConnectionState("failed");
          yield* eventually(() => old.connectionState === "closed");
          if (closePending) yield* Scope.close(pending, Exit.void);
          const abandoned = openTracks(env.sfu, "session-0");
          const operations = [...old.operations];
          if (release === "during-backoff") {
            yield* advance(delay);
            yield* gate.open;
          }
          yield* advance(400);
          const expected = ["pull:publisher:anchor"];
          if (!closePending)
            expected.push(push ? "push:pending" : "pull:publisher:pending");
          const recovered = () =>
            Effect.gen(function* () {
              expect(yield* realtime.sessionState.get).toMatchObject({
                _tag: "Open",
                sessionId: "session-1"
              });
              expect(env.peerConnections.created).toHaveLength(2);
              expect(env.peerConnections.latest().signalingState).toBe(
                "stable"
              );
              expect(openTracks(env.sfu, "session-1")).toEqual(expected.sort());
            });
          yield* recovered();
          if (release === "after-recovery") yield* advance(delay);
          yield* gate.open;
          yield* eventually(() => finished);
          yield* advance(100);
          yield* recovered();
          expect(old.operations).toEqual(operations);
          expect(openTracks(env.sfu, "session-0")).toEqual(abandoned);
          if (!closePending) yield* Scope.close(pending, Exit.void);
          yield* Scope.close(anchor, Exit.void);
          yield* advance(300);
          expect(openTracks(env.sfu, "session-1")).toEqual([]);
          yield* TestClock.adjust("6 seconds");
          yield* advance(10);
          expect((yield* realtime.sessionState.get)._tag).toBe("Idle");
        }).pipe(
          Effect.ensuring(Effect.asVoid(gate.open)),
          Effect.provide(env.layer),
          Effect.provide(TestClock.layer()),
          Effect.scoped,
          Effect.runPromise
        );
      }
    ),
    { numRuns: 64 }
  );
}, 120_000);
