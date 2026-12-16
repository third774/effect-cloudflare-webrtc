import * as Effect from "effect/Effect";
import { fakeStream } from "../fakes/broadcast";
import * as Fiber from "effect/Fiber";
import { MediaDevices } from "../../effect/client/MediaDevices";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import fc from "fast-check";
import { expect, it } from "vitest";
import { DevicePreferences } from "../../effect/client/DevicePreferences";
import {
  CameraSource,
  MicrophoneSource
} from "../../effect/client/DeviceSource";
import { RealtimeClient } from "../../effect/client/RealtimeClient";
import { ControlledOperations } from "../fakes/ControlledOperations";
import { FakeMediaBackend, makeDevice } from "../fakes/FakeMedia";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  resources,
  waitForTag
} from "../helpers";

const close = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);
const run = <R>(
  controls: ControlledOperations,
  layer: Layer.Layer<R>,
  body: Effect.Effect<void, never, R | Scope.Scope>
) =>
  body.pipe(
    Effect.ensuring(Effect.sync(() => controls.releaseAll())),
    Effect.provide(layer),
    Effect.provide(TestClock.layer()),
    Effect.scoped,
    Effect.runPromise
  );

it("publishes the latest caller-owned track after a delayed replacement or reconnect", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        reconnect: fc.boolean(),
        reject: fc.boolean(),
        endOld: fc.boolean(),
        changes: fc.array(fc.boolean(), { minLength: 1, maxLength: 6 })
      }),
      async ({ reconnect, reject, endOld, changes }) => {
        const env = makeTestEnvironment(),
          ops = new ControlledOperations();
        await run(
          ops,
          env.layer,
          Effect.gen(function* () {
            const rt = yield* RealtimeClient;
            const scope = yield* Scope.make();
            const source = yield* Queue.unbounded<MediaStreamTrack>();
            const push = yield* rt
              .push(fakeStream(Stream.fromQueue(source)))
              .pipe(Scope.provide(scope));
            const original = new FakeMediaStreamTrack("video", "original"),
              pending = new FakeMediaStreamTrack("video", "pending");
            yield* Queue.offer(source, original);
            const published = yield* waitForTag(
              push.state.get,
              "Published",
              500
            );
            const peer = env.peerConnections.latest();
            const sender = peer.transceiver(
              published.transceiver.mid ?? ""
            ).sender;
            sender.beforeReplace = () => ops.hold("replaceTrack");
            yield* Queue.offer(source, pending);
            const blocked = yield* eventually(() => ops.pending[0]);
            delete sender.beforeReplace;
            const owned = [original, pending];
            let latest = original;
            for (const reuse of changes) {
              latest = reuse
                ? original
                : new FakeMediaStreamTrack("video", "new");
              owned.push(latest);
              yield* Queue.offer(source, latest);
              yield* advance(2);
            }
            if (endOld) pending.end();
            if (reconnect) {
              peer.setConnectionState("failed");
              yield* eventually(
                () => env.peerConnections.created.length === 2,
                600
              );
              yield* advance(100);
              expect(
                (yield* waitForTag(push.state.get, "Published", 500))
                  .transceiver.sender.track
              ).toBe(latest);
            }
            if (reject) blocked.reject(new Error("replacement failed"));
            else blocked.resolve();
            yield* advance(100);
            const current = yield* waitForTag(push.state.get, "Published", 500);
            expect(current.transceiver.sender.track).toBe(latest);
            expect(env.peerConnections.latest().getTransceivers()).toContain(
              current.transceiver
            );
            expect(env.peerConnections.created).toHaveLength(reconnect ? 2 : 1);
            yield* close(scope);
            yield* advance(100);
            const session = env.sfu.sessions.get(current.metadata.sessionId);
            if (!session) throw new Error("Missing publishing session");
            expect(
              [...session.pushed.keys()].filter(
                (mid) => !session.closed.includes(mid)
              )
            ).toEqual([]);
            for (const track of owned)
              expect(track.readyState).toBe(
                track === pending && endOld ? "ended" : "live"
              );
          })
        );
      }
    ),
    { numRuns: 40 }
  );
}, 120000);

it("discards superseded captures and permission errors, including after scope closure", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        video: fc.boolean(),
        newFirst: fc.boolean(),
        denyOld: fc.boolean(),
        closeEarly: fc.boolean()
      }),
      async ({ video, newFirst, denyOld, closeEarly }) => {
        const media = new FakeMediaBackend(),
          ops = new ControlledOperations();
        const kind = video ? "videoinput" : "audioinput";
        const a = makeDevice(kind, "A"),
          b = makeDevice(kind, "B");
        media.devices = [a, b];
        media.beforeCapture = (device) => ops.hold(device.label);
        await run(
          ops,
          Layer.merge(media.layer, DevicePreferences.layerMemory),
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            const fallback = new FakeMediaStreamTrack(
              video ? "video" : "audio",
              "fallback"
            );
            const options = {
              broadcasting: true,
              fallbackTrack: Stream.concat(Stream.make(fallback), Stream.never)
            };
            const device = yield* (
              video
                ? CameraSource.make(options)
                : MicrophoneSource.make(options)
            ).pipe(Scope.provide(scope));
            const seen: string[] = [],
              errors: unknown[] = [];
            yield* device.broadcastTrack.pipe(
              Stream.runForEach((t) =>
                Effect.sync(() => {
                  seen.push(t.label);
                })
              ),
              Effect.forkIn(scope)
            );
            yield* device.errors.pipe(
              Stream.runForEach((e) =>
                Effect.sync(() => {
                  errors.push(e);
                })
              ),
              Effect.forkIn(scope)
            );
            yield* Effect.forkIn(device.acquire, scope);
            const old = yield* eventually(() =>
              ops.pending.find((op) => op.name === "A")
            );
            yield* device.setPreferredDevice(b);
            const next = yield* eventually(() =>
              ops.pending.find((op) => op.name === "B")
            );
            const finishOld = () =>
              denyOld
                ? old.reject(new DOMException("denied", "NotAllowedError"))
                : old.resolve();
            if (newFirst) next.resolve();
            else finishOld();
            yield* advance(20);
            if (closeEarly) yield* close(scope);
            if (newFirst) finishOld();
            else next.resolve();
            yield* advance(50);
            expect(media.tracks).toHaveLength(denyOld ? 1 : 2);
            expect(seen).not.toContain("A");
            expect(errors).toEqual([]);
            if (!closeEarly) {
              expect(yield* device.activeDevice.get).toEqual(b);
              expect(seen.at(-1)).toBe("B");
              expect(media.liveTracks().map((t) => t.label)).toEqual(["B"]);
              yield* close(scope);
            }
            expect(resources({ media, controls: ops })).toEqual({
              operations: [],
              captures: [],
              peers: [],
              allocations: []
            });
          })
        );
      }
    ),
    {
      numRuns: 40,
      // Regression: the second device must become available even when the
      // browser has not settled the first permission request.
      examples: [
        [{ video: false, newFirst: true, denyOld: false, closeEarly: false }],
        [{ video: true, newFirst: true, denyOld: true, closeEarly: false }]
      ]
    }
  );
}, 120000);

it("coalesces competing disconnect signals and ignores late work from retired peers", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          iceFirst: fc.boolean(),
          recover: fc.boolean(),
          elapsed: fc.constantFrom(39, 40, 41),
          reject: fc.boolean()
        }),
        { minLength: 1, maxLength: 2 }
      ),
      async (rounds) => {
        const env = makeTestEnvironment({
            iceDisconnectedTimeout: "40 millis"
          }),
          ops = new ControlledOperations();
        await run(
          ops,
          env.layer,
          Effect.gen(function* () {
            const rt = yield* RealtimeClient;
            const scope = yield* Scope.make();
            const pull = (trackName: string) =>
              rt
                .pull({
                  location: "remote" as const,
                  sessionId: "publisher",
                  trackName
                })
                .pipe(Scope.provide(scope));
            const anchor = yield* pull("anchor");
            const consumers = [anchor];
            yield* waitForTag(anchor.state.get, "Live");
            for (const [index, round] of rounds.entries()) {
              const old = env.peerConnections.latest();
              old.beforeOperation = (name) => ops.hold(name);
              consumers.push(yield* pull("extra-" + index));
              const blocked = yield* eventually(() => ops.pending[0]);
              old.setIceConnectionState("disconnected");
              yield* advance(round.elapsed);
              if (round.recover && round.elapsed < 40) {
                old.setIceConnectionState("connected");
                yield* advance(45);
                expect(old.connectionState).toBe("connected");
                old.setIceConnectionState("disconnected");
                yield* advance(1);
              }
              if (old.connectionState !== "closed") {
                if (round.iceFirst) old.setIceConnectionState("failed");
                old.setConnectionState("failed");
                if (!round.iceFirst) old.setIceConnectionState("failed");
              }
              yield* eventually(() => old.connectionState === "closed");
              yield* eventually(
                () => env.peerConnections.created.length === index + 2,
                900
              );
              const current = env.peerConnections.latest();
              for (const consumer of consumers)
                yield* waitForTag(consumer.state.get, "Live", 500);
              if (round.reject)
                blocked.reject(new Error("late signaling error"));
              else blocked.resolve();
              old.dispatchEvent(new Event("iceconnectionstatechange"));
              old.dispatchEvent(new Event("connectionstatechange"));
              yield* advance(100);
              expect(env.peerConnections.created).toHaveLength(index + 2);
              expect(current.connectionState).toBe("connected");
              expect(
                old.operations.filter((op) => op === "close")
              ).toHaveLength(1);
              for (const consumer of consumers) {
                const live = yield* waitForTag(consumer.state.get, "Live");
                expect(current.getTransceivers()).toContain(live.transceiver);
              }
            }
            yield* close(scope);
            yield* advance(200);
            yield* TestClock.adjust("6 seconds");
            yield* advance(10);
            expect((yield* rt.sessionState.get)._tag).toBe("Idle");
            expect(resources({ env, controls: ops })).toMatchObject({
              peers: [],
              operations: []
            });
          })
        );
      }
    ),
    { numRuns: 32 }
  );
}, 120000);

it("releases every late browser track without stopping another capture", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(
        fc.record({
          display: fc.boolean(),
          interrupt: fc.boolean(),
          deny: fc.boolean(),
          order: fc.nat(20)
        }),
        { minLength: 2, maxLength: 5 }
      ),
      async (audio, requests) => {
        const media = new FakeMediaBackend(),
          controls = new ControlledOperations();
        media.setDevices([makeDevice("videoinput", "camera")]);
        media.display = { audio };
        media.captureDelay = (name) => controls.hold(name);
        await run(
          controls,
          media.layer,
          Effect.gen(function* () {
            const devices = yield* MediaDevices;
            const calls = [];
            for (const request of requests) {
              const scope = yield* Scope.make();
              const acquire = request.display
                ? devices.getDisplayMedia({ video: true, audio })
                : devices.getUserMedia({ video: true });
              const fiber = yield* acquire.pipe(
                Scope.provide(scope),
                Effect.forkScoped
              );
              const op = yield* eventually(
                () => controls.pending[calls.length]
              );
              calls.push({ request, scope, fiber, op });
            }
            const owned: string[] = [];
            let created = 0;
            for (const { request, scope, fiber, op } of calls.sort(
              (a, b) => a.request.order - b.request.order
            )) {
              if (request.interrupt) {
                yield* Fiber.interrupt(fiber);
                yield* close(scope);
              }
              if (request.deny)
                op.reject(new DOMException("Denied", "NotAllowedError"));
              else {
                op.resolve();
                created += request.display && audio ? 2 : 1;
              }
              const exit = yield* Fiber.await(fiber);
              expect(Exit.isSuccess(exit)).toBe(
                !request.interrupt && !request.deny
              );
              if (Exit.isSuccess(exit))
                owned.push(...exit.value.getTracks().map((t) => t.id));
              yield* advance(3);
              expect(media.tracks).toHaveLength(created);
              expect(resources({ media, controls }).captures).toEqual(owned);
            }
            for (const { scope } of calls) yield* close(scope);
            expect(resources({ media, controls })).toEqual({
              operations: [],
              captures: [],
              peers: [],
              allocations: []
            });
          })
        );
      }
    ),
    {
      numRuns: 40,
      examples: [
        [
          true,
          [
            { display: true, interrupt: true, deny: false, order: 2 },
            { display: false, interrupt: false, deny: false, order: 1 }
          ]
        ]
      ]
    }
  );
}, 120000);
