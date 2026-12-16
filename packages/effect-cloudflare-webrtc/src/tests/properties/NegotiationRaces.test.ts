import { fakeStream } from "../fakes/broadcast";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import fc from "fast-check";
import { expect, it } from "vitest";
import { RealtimeClient } from "../../effect/client/RealtimeClient";
import { ControlledOperations } from "../fakes/ControlledOperations";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  resources,
  waitForTag
} from "../helpers";

const remote = (trackName: string) => ({
  location: "remote" as const,
  sessionId: "publisher",
  trackName
});
const close = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);

function fixture() {
  const env = makeTestEnvironment();
  const controls = new ControlledOperations();
  const run = <A>(
    body: Effect.Effect<A, never, RealtimeClient | Scope.Scope>
  ) =>
    body.pipe(
      Effect.ensuring(Effect.sync(() => controls.releaseAll())),
      Effect.provide(env.layer),
      Effect.provide(TestClock.layer()),
      Effect.scoped,
      Effect.runPromise
    );
  const active = Effect.gen(function* () {
    const realtime = yield* RealtimeClient;
    const state = yield* waitForTag(realtime.sessionState.get, "Open", 800);
    return env.sfu.openTracks(state.sessionId);
  });
  const clean = Effect.gen(function* () {
    yield* advance(250);
    expect(yield* active).toEqual({ pulls: [], pushes: [] });
    yield* TestClock.adjust("6 seconds");
    yield* advance(10);
    const realtime = yield* RealtimeClient;
    expect((yield* realtime.sessionState.get)._tag).toBe("Idle");
  });
  return { ...env, controls, run, active, clean };
}

it("can finish two calls of the same kind independently in reverse order", async () => {
  const controls = new ControlledOperations();
  const first = controls.hold("answer"),
    second = controls.hold("answer");
  const [a, b] = controls.pending;
  b?.resolve();
  expect(controls.pending).toEqual([a]);
  a?.reject(new Error("late failure"));
  await expect(first).rejects.toThrow("late failure");
  await second;
  expect(controls.pending).toEqual([]);
});

const action = fc.record({
  kind: fc.constantFrom("join", "leave", "switch", "release"),
  index: fc.nat(5),
  target: fc.constantFrom("camera", "screen", "mic")
});

it("shares live pulls across close, reacquire and changing targets", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.array(action, { maxLength: 10 }),
      async (atSfu, reacquire, actions) => {
        const f = fixture();
        let pause = true;
        if (atSfu)
          f.sfu.beforeResponse = (req) =>
            pause && req.path.endsWith("/tracks/new")
              ? Effect.promise(() => f.controls.hold(req.path))
              : Effect.void;
        else
          f.peerConnections.configure = (pc) => {
            pc.beforeOperation = (name) =>
              pause ? f.controls.hold(name) : undefined;
          };
        await f.run(
          Effect.gen(function* () {
            const realtime = yield* RealtimeClient;
            const join = (target: string) =>
              Effect.gen(function* () {
                const scope = yield* Scope.make();
                const queue =
                  yield* Queue.unbounded<ReturnType<typeof remote>>();
                const pull = yield* realtime
                  .pull(Stream.fromQueue(queue))
                  .pipe(Scope.provide(scope));
                yield* Queue.offer(queue, remote(target));
                return { scope, queue, pull, target };
              });
            const a = yield* join("camera"),
              b = yield* join("camera");
            const consumers = [a, b];
            yield* eventually(() => f.controls.pending[0]);
            // Always exercise either last-release/reacquire or an ABA change while blocked.
            const prefix = reacquire
              ? ["leave", "leave", "join"]
              : ["switch", "switch"];
            for (const step of [
              ...prefix.map((kind, i) => ({
                kind,
                index: 0,
                target: i === 0 ? "screen" : "camera"
              })),
              ...actions
            ]) {
              const index = step.index % Math.max(1, consumers.length);
              const item = consumers[index];
              if (step.kind === "join")
                consumers.push(yield* join(step.target));
              else if (step.kind === "leave" && item) {
                consumers.splice(index, 1);
                yield* close(item.scope);
              } else if (step.kind === "switch" && item) {
                item.target = step.target;
                yield* Queue.offer(item.queue, remote(item.target));
              } else if (
                step.kind === "release" &&
                f.controls.pending.length > 0
              )
                f.controls.pending[
                  step.index % f.controls.pending.length
                ]?.resolve();
              yield* advance(5);
            }
            if (!consumers.length) consumers.push(yield* join("camera"));
            pause = false;
            f.controls.releaseAll();
            yield* advance(350);
            const { pulls } = yield* f.active;
            expect(pulls.map(([, t]) => t.trackName).sort()).toEqual(
              [...new Set(consumers.map((c) => c.target))].sort()
            );
            for (const c of consumers) {
              const live = yield* waitForTag(c.pull.state.get, "Live");
              expect(live.metadata).toEqual(remote(c.target));
              const mid = pulls.find(([, t]) => t.trackName === c.target)?.[0];
              expect(live.transceiver.mid).toBe(mid);
              expect(live.track).toBe(
                f.peerConnections
                  .latest()
                  .transceiver(live.transceiver.mid ?? "").receiver.track
              );
            }
            for (const c of consumers) yield* close(c.scope);
            yield* f.clean;
          })
        );
      }
    ),
    { numRuns: 60 }
  );
}, 120000);

it("recovers queued work after a signaling failure before or after SFU allocation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(
        "createOffer",
        "setLocalDescription",
        "setRemoteDescription",
        "createAnswer"
      ),
      fc.boolean(),
      fc.integer({ min: 5, max: 50 }),
      async (step, cancel, delay) => {
        const f = fixture();
        let armed = true;
        f.peerConnections.configure = (pc) => {
          pc.beforeOperation = (name) => {
            if (!armed || name !== step || pc.connectionState !== "connected")
              return;
            armed = false;
            return f.controls.hold(name);
          };
        };
        await f.run(
          Effect.gen(function* () {
            const realtime = yield* RealtimeClient;
            const first = yield* Scope.make(),
              second = yield* Scope.make();
            const push = () =>
              realtime.push(
                fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
                {
                  trackName: "mic"
                }
              );
            const pull = () => realtime.pull(remote("camera"));
            const pullFirst = step === "createAnswer";
            const publish = push().pipe(
              Scope.provide(pullFirst ? second : first)
            );
            const subscribe = pull().pipe(
              Scope.provide(pullFirst ? first : second)
            );
            const initial = pullFirst ? yield* subscribe : yield* publish;
            const blocked = yield* eventually(() => f.controls.pending[0]);
            const before = f.sfu.requestsTo("/tracks/new").length;
            expect(before).toBe(
              step === "createAnswer" || step === "setRemoteDescription" ? 1 : 0
            );
            const queued = pullFirst ? yield* publish : yield* subscribe;
            yield* advance(delay);
            expect(f.sfu.requestsTo("/tracks/new")).toHaveLength(before);
            if (cancel) yield* close(first);
            blocked.reject(new Error("injected " + step));
            yield* advance(800);
            expect((yield* queued.state.get)._tag).toBe(
              pullFirst ? "Published" : "Live"
            );
            if (!cancel)
              expect((yield* initial.state.get)._tag).toBe(
                pullFirst ? "Live" : "Published"
              );
            const active = yield* f.active;
            expect(active.pulls.map(([, t]) => t.trackName)).toEqual(
              cancel && pullFirst ? [] : ["camera"]
            );
            expect(active.pushes.map(([, name]) => name)).toEqual(
              cancel && !pullFirst ? [] : ["mic"]
            );
            expect(f.peerConnections.latest().signalingState).toBe("stable");
            if (!cancel) yield* close(first);
            yield* close(second);
            yield* f.clean;
          })
        );
      }
    ),
    { numRuns: 40 }
  );
}, 120000);

// Each peer serializes signaling, but different generations can overlap.
// Keep both SFU replies outstanding so either can arrive first.
it("never publishes an abandoned shared track across session replacement", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (newFirst, switchTarget, ice) => {
        const f = fixture();
        let pause = true;
        f.sfu.beforeResponse = (req) =>
          pause && req.path.endsWith("/tracks/new")
            ? Effect.promise(() => f.controls.hold(req.path))
            : Effect.void;
        await f.run(
          Effect.gen(function* () {
            const realtime = yield* RealtimeClient;
            const scope = yield* Scope.make();
            const targets = yield* Queue.unbounded<ReturnType<typeof remote>>();
            const a = yield* realtime
              .pull(Stream.fromQueue(targets))
              .pipe(Scope.provide(scope));
            const b = yield* realtime
              .pull(remote("camera"))
              .pipe(Scope.provide(scope));
            const seen = [
              new Set<MediaStreamTrack>(),
              new Set<MediaStreamTrack>()
            ] as const;
            for (const [consumer, tracks] of [
              [a, seen[0]],
              [b, seen[1]]
            ] as const) {
              yield* consumer.track.pipe(
                Stream.runForEach((track) =>
                  Effect.sync(() => {
                    tracks.add(track);
                  })
                ),
                Effect.forkScoped
              );
            }
            yield* Queue.offer(targets, remote("camera"));
            const old = yield* eventually(() => f.controls.pending[0]);
            const peer = f.peerConnections.latest();
            if (ice) peer.setIceConnectionState("failed");
            else peer.setConnectionState("failed");
            yield* eventually(() => peer.connectionState === "closed");
            if (switchTarget) yield* Queue.offer(targets, remote("screen"));
            const next = yield* eventually(
              () => f.controls.pending.find((op) => op.id !== old.id),
              700
            );
            pause = false;
            const [first, last] = newFirst ? [next, old] : [old, next];
            first.resolve();
            yield* advance(100);
            if (!newFirst) expect(seen.map((s) => s.size)).toEqual([0, 0]);
            else expect(seen.map((s) => s.size)).toEqual([1, 1]);
            last.resolve();
            yield* advance(150);
            const left = yield* waitForTag(a.state.get, "Live");
            const right = yield* waitForTag(b.state.get, "Live");
            expect(left.metadata).toEqual(
              remote(switchTarget ? "screen" : "camera")
            );
            expect(right.metadata).toEqual(remote("camera"));
            expect(left.transceiver === right.transceiver).toBe(!switchTarget);
            expect([...seen[0]]).toEqual([left.track]);
            expect([...seen[1]]).toEqual([right.track]);
            for (const live of [left, right])
              expect(f.peerConnections.latest().getTransceivers()).toContain(
                live.transceiver
              );
            expect((yield* f.active).pulls).toHaveLength(switchTarget ? 2 : 1);
            yield* close(scope);
            yield* f.clean;
          })
        );
      }
    ),
    { numRuns: 16 }
  );
}, 120000);

it("recovers pushes and pulls when the request or its acknowledgement is lost", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: 1, max: 40 }),
      async (applied, replace, push, delay) => {
        const f = fixture();
        let armed = true;
        f.sfu.transport = async (req, apply) => {
          if (!armed || !req.path.endsWith("/tracks/new")) return apply();
          armed = false;
          await f.controls.hold("dispatch");
          if (applied) apply();
          await f.controls.hold("delivery");
          return "network-error";
        };
        await f.run(
          Effect.gen(function* () {
            const rt = yield* RealtimeClient;
            const scope = yield* Scope.make();
            const consumer = push
              ? yield* rt
                  .push(
                    fakeStream(Stream.make(new FakeMediaStreamTrack("video"))),
                    {
                      trackName: "camera"
                    }
                  )
                  .pipe(Scope.provide(scope))
              : yield* rt.pull(remote("camera")).pipe(Scope.provide(scope));
            const dispatch = yield* eventually(() => f.controls.pending[0]);
            const old = yield* waitForTag(rt.sessionState.get, "Open");
            const original = f.peerConnections.latest();
            if (replace) original.setConnectionState("failed");
            yield* advance(delay);
            dispatch.resolve();
            const delivery = yield* eventually(() => f.controls.pending[0]);
            expect(
              f.sfu.openTracks(old.sessionId)[push ? "pushes" : "pulls"]
            ).toHaveLength(applied ? 1 : 0);
            delivery.resolve();
            yield* advance(800);
            expect((yield* consumer.state.get)._tag).toBe(
              push ? "Published" : "Live"
            );
            const active = yield* f.active;
            expect(active.pulls.map(([, t]) => t.trackName)).toEqual(
              push ? [] : ["camera"]
            );
            expect(active.pushes.map(([, name]) => name)).toEqual(
              push ? ["camera"] : []
            );
            if (applied) expect(original.connectionState).toBe("closed");
            yield* close(scope);
            yield* f.clean;
            // Record unconfirmed allocations separately. The fake has no server expiry.
            expect(resources({ env: f, controls: f.controls })).toEqual({
              operations: [],
              captures: [],
              peers: [],
              allocations: applied
                ? [{ sessionId: old.sessionId, mid: "0" }]
                : []
            });
          })
        );
      }
    ),
    {
      numRuns: 32,
      examples: [
        [true, false, true, 1],
        [true, true, false, 40],
        [false, false, false, 1]
      ]
    }
  );
}, 120000);
