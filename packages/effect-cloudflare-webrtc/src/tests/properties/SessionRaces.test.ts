import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import fc from "fast-check";
import { expect, it } from "vitest";
import { RealtimeClient } from "../../effect/client/RealtimeClient";
import { ControlledOperations } from "../fakes/ControlledOperations";
import {
  advance,
  eventually,
  makeTestEnvironment,
  waitForTag
} from "../helpers";

const camera = {
  location: "remote" as const,
  sessionId: "publisher",
  trackName: "camera"
};
const close = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);
const idle = 80;
function fixture() {
  const env = makeTestEnvironment({ sessionIdleTimeout: idle });
  const ops = new ControlledOperations();
  const holdNext = (suffix: string) => {
    let armed = true;
    env.sfu.beforeResponse = (request) => {
      if (!armed || !request.path.endsWith(suffix)) return Effect.void;
      armed = false;
      return Effect.promise(() => ops.hold(request.path));
    };
  };
  const run = <E>(body: Effect.Effect<void, E, RealtimeClient | Scope.Scope>) =>
    body.pipe(
      Effect.ensuring(Effect.sync(() => ops.releaseAll())),
      Effect.provide(env.layer),
      Effect.provide(TestClock.layer()),
      Effect.scoped,
      Effect.runPromise
    );
  const drained = Effect.gen(function* () {
    yield* advance(idle + 50);
    const rt = yield* RealtimeClient;
    expect((yield* rt.sessionState.get)._tag).toBe("Idle");
    expect(ops.pending).toEqual([]);
    for (const peer of env.peerConnections.created) {
      expect(peer.connectionState).toBe("closed");
      expect(peer.operations.filter((op) => op === "close")).toHaveLength(1);
    }
  });
  return { ...env, ops, holdNext, run, drained };
}

it("reacquires around idle expiry while the previous close reply is outstanding", async () => {
  const round = fc.record({
    offset: fc.constantFrom(-1, 0, 1),
    late: fc.boolean()
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(round, { minLength: 1, maxLength: 4 }),
      async (rounds) => {
        const f = fixture();
        await f.run(
          Effect.gen(function* () {
            const rt = yield* RealtimeClient;
            let scope = yield* Scope.make();
            let pull = yield* rt.pull(camera).pipe(Scope.provide(scope));
            yield* waitForTag(pull.state.get, "Live");
            for (const { offset, late } of rounds) {
              const previous = f.peerConnections.latest(),
                count = f.peerConnections.created.length;
              f.holdNext("/tracks/close");
              yield* close(scope);
              scope = yield* Scope.make();
              // Schedule the borrower on the same clock as the idle finalizer.
              const nextScope = scope;
              const borrower = yield* Effect.sleep(idle + offset).pipe(
                Effect.andThen(rt.pull(camera)),
                Scope.provide(nextScope),
                Effect.forkChild
              );
              const reply = yield* eventually(() => f.ops.pending[0], idle - 2);
              if (!late) reply.resolve();
              yield* advance(idle + 3);
              pull = yield* Fiber.join(borrower);
              reply.resolve();
              const live = yield* waitForTag(pull.state.get, "Live", 500);
              yield* advance(idle + 10);
              const current = f.peerConnections.latest();
              if (offset < 0) expect(current).toBe(previous);
              if (offset > 0) expect(current).not.toBe(previous);
              expect(f.peerConnections.created).toHaveLength(
                count + Number(current !== previous)
              );
              expect(current.getTransceivers()).toContain(live.transceiver);
              expect(current.connectionState).toBe("connected");
              expect((yield* pull.state.get)._tag).toBe("Live");
              expect(
                f.peerConnections.created.filter(
                  (pc) => pc.connectionState !== "closed"
                )
              ).toEqual([current]);
            }
            yield* close(scope);
            yield* f.drained;
          })
        );
      }
    ),
    {
      numRuns: 48,
      examples: [
        [
          [
            { offset: -1, late: true },
            { offset: 0, late: true },
            { offset: 1, late: true }
          ]
        ]
      ]
    }
  );
}, 120000);

const rid = fc.constantFrom("h", "l", "q", "");
it("keeps the latest shared simulcast preference across delayed updates, closure and reconnect", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        initial: rid,
        first: rid,
        last: rid,
        reconnect: fc.boolean(),
        closeWriter: fc.boolean(),
        duringPull: fc.boolean()
      }),
      async ({ initial, first, last, reconnect, closeWriter, duringPull }) => {
        const f = fixture();
        await f.run(
          Effect.gen(function* () {
            const rt = yield* RealtimeClient;
            const a = yield* Scope.make(),
              b = yield* Scope.make();
            if (duringPull) f.holdNext("/tracks/new");
            const writer = yield* rt
              .pull(camera, { preferredRid: initial })
              .pipe(Scope.provide(a));
            if (duringPull) yield* eventually(() => f.ops.pending[0]);
            else yield* waitForTag(writer.state.get, "Live");
            const survivor = yield* rt
              .pull(camera, { preferredRid: "q" })
              .pipe(Scope.provide(b));
            if (!duringPull) {
              yield* waitForTag(survivor.state.get, "Live");
              f.holdNext("/tracks/update");
            }
            const one = yield* Effect.forkChild(writer.setPreferredRid(first));
            const reply = yield* eventually(() => f.ops.pending[0]);
            yield* advance(5);
            const two = yield* Effect.forkChild(survivor.setPreferredRid(last));
            yield* advance(5);
            if (closeWriter) yield* close(a);
            if (reconnect) {
              f.peerConnections.latest().setConnectionState("failed");
              yield* eventually(
                () => f.peerConnections.created.length === 2,
                600
              );
              yield* advance(60);
              // The replacement must request the latest RID before the old reply arrives.
              const replacement = yield* waitForTag(
                rt.sessionState.get,
                "Open"
              );
              yield* waitForTag(survivor.state.get, "Live");
              if (!closeWriter) yield* waitForTag(writer.state.get, "Live");
              expect([
                ...(f.sfu.sessions
                  .get(replacement.sessionId)
                  ?.preferredRids.values() ?? [])
              ]).toEqual([last]);
            }
            reply.resolve();
            yield* advance(250);
            yield* Fiber.join(one);
            yield* Fiber.join(two);
            const live = yield* waitForTag(survivor.state.get, "Live");
            const state = yield* waitForTag(rt.sessionState.get, "Open");
            const session = f.sfu.sessions.get(state.sessionId);
            expect(f.peerConnections.created).toHaveLength(reconnect ? 2 : 1);
            expect(f.peerConnections.latest().getTransceivers()).toContain(
              live.transceiver
            );
            expect([...(session?.preferredRids ?? [])]).toEqual([
              [live.transceiver.mid, last]
            ]);
            if (!closeWriter) {
              expect(
                (yield* waitForTag(writer.state.get, "Live")).transceiver
              ).toBe(live.transceiver);
              yield* close(a);
            }
            yield* close(b);
            yield* advance(25);
            expect(session?.preferredRids.size).toBe(0);
            // A new subscription after the last release has its own initial preference.
            const fresh = yield* Scope.make();
            const again = yield* rt
              .pull(camera, { preferredRid: initial })
              .pipe(Scope.provide(fresh));
            const next = yield* waitForTag(again.state.get, "Live");
            const opened = yield* waitForTag(rt.sessionState.get, "Open");
            expect(opened.sessionId).toBe(state.sessionId);
            expect(
              f.sfu.sessions
                .get(opened.sessionId)
                ?.preferredRids.get(next.transceiver.mid ?? "")
            ).toBe(initial);
            yield* close(fresh);
            yield* f.drained;
          })
        );
      }
    ),
    {
      numRuns: 64,
      examples: [
        // Regression: the survivor joined after the first borrower changed the
        // shared preference, but tracks/new was already in flight with "h".
        [
          {
            initial: "h",
            first: "l",
            last: "l",
            reconnect: false,
            closeWriter: true,
            duringPull: true
          }
        ],
        [
          {
            initial: "h",
            first: "q",
            last: "",
            reconnect: true,
            closeWriter: false,
            duringPull: false
          }
        ]
      ]
    }
  );
}, 120000);
