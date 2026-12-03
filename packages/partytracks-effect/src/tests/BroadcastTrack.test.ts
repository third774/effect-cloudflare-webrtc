import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as BroadcastTrack from "../effect/client/BroadcastTrack";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { advance, eventually } from "./helpers";

import type * as Cause from "effect/Cause";
import type { TrackTransform } from "../effect/client/BroadcastTrack";

/** A content source that the test controls. Each run makes a new track. */
class FakeSource {
  starts = 0;
  active = 0;
  readonly tracks: FakeMediaStreamTrack[] = [];
  private queue: Queue.Queue<MediaStreamTrack, string | Cause.Done> | undefined;

  constructor(readonly kind: "audio" | "video" = "audio") {}

  readonly stream: Stream.Stream<MediaStreamTrack, string> = Stream.callback(
    (queue) =>
      Effect.gen({ self: this }, function* () {
        this.starts++;
        this.active++;
        this.queue = queue;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            this.active--;
          })
        );
        yield* this.emit();
      })
  );

  /** The source gives a new track. */
  emit(): Effect.Effect<FakeMediaStreamTrack> {
    return Effect.gen({ self: this }, function* () {
      const track = new FakeMediaStreamTrack(
        this.kind,
        `content-${this.tracks.length}`
      );
      this.tracks.push(track);
      if (this.queue !== undefined) yield* Queue.offer(this.queue, track);
      return track;
    });
  }
  end(): Effect.Effect<void> {
    return this.queue === undefined
      ? Effect.void
      : Effect.asVoid(Queue.end(this.queue));
  }
  fail(error: string): Effect.Effect<void> {
    return this.queue === undefined
      ? Effect.void
      : Effect.asVoid(Queue.fail(this.queue, error));
  }
}

class FakeFallback {
  starts = 0;
  active = 0;
  readonly track = new FakeMediaStreamTrack("audio", "fallback");
  readonly stream: Stream.Stream<MediaStreamTrack> = Stream.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        this.starts++;
        this.active++;
      }),
      () =>
        Effect.sync(() => {
          this.active--;
        })
    ).pipe(Effect.as(Stream.concat(Stream.make(this.track), Stream.never)))
  );
}

const collect = <A>(stream: Stream.Stream<A>) =>
  Effect.gen(function* () {
    const seen: A[] = [];
    yield* stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => seen.push(value))),
      Effect.forkScoped
    );
    return seen;
  });

const labels = (tracks: ReadonlyArray<MediaStreamTrack>) =>
  tracks.map((track) => track.label);

const setup = (
  options: Partial<BroadcastTrack.BroadcastTrackOptions<string, never>> = {}
) =>
  Effect.gen(function* () {
    const source = new FakeSource();
    const fallback = new FakeFallback();
    const broadcast = yield* BroadcastTrack.make({
      contentTrack: source.stream,
      fallbackTrack: fallback.stream,
      ...options
    });
    return { source, fallback, broadcast };
  });

describe("BroadcastTrack", () => {
  it.effect(
    "BC-01 BC-02 BC-06 the broadcast track is the fallback until the broadcast starts, then the content",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup();
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => tracks.length === 1);
        expect(labels(tracks)).toEqual(["fallback"]);
        expect(yield* broadcast.isSourceEnabled.get).toBe(true);
        expect(yield* broadcast.isBroadcasting.get).toBe(false);
        expect(source.starts).toBe(0);

        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["fallback", "content-0"]);
        expect(yield* broadcast.isBroadcasting.get).toBe(true);

        yield* broadcast.stopBroadcasting;
        yield* eventually(() => tracks.length === 3);
        expect(labels(tracks)).toEqual(["fallback", "content-0", "fallback"]);
        expect(yield* broadcast.isBroadcasting.get).toBe(false);
        expect(yield* broadcast.isSourceEnabled.get).toBe(true);
      })
  );

  it.effect(
    "BC-06 isBroadcasting is false while the content source has no track",
    () =>
      Effect.gen(function* () {
        const source = new FakeFallback();
        const broadcast = yield* BroadcastTrack.make({
          contentTrack: Stream.never,
          fallbackTrack: source.stream,
          broadcasting: true
        });
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => tracks.length === 1);
        yield* advance(5);
        expect(labels(tracks)).toEqual(["fallback"]);
        expect(yield* broadcast.isBroadcasting.get).toBe(false);
      })
  );

  it.effect(
    "BC-04 the fallback track is made one time while the broadcast track has a consumer",
    () =>
      Effect.gen(function* () {
        const { fallback, broadcast } = yield* setup();
        yield* advance(5);
        expect(fallback.starts).toBe(0);
        const tracks = yield* collect(broadcast.broadcastTrack);
        for (let i = 0; i < 3; i++) {
          yield* broadcast.toggleBroadcasting;
          yield* advance(5);
        }
        expect(tracks).toHaveLength(4);
        expect(fallback.starts).toBe(1);
        expect(fallback.active).toBe(1);
      })
  );

  it.effect(
    "BC-04 the fallback track is released when the last consumer goes away",
    () =>
      Effect.gen(function* () {
        const { fallback, broadcast } = yield* setup();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const tracks = yield* collect(broadcast.broadcastTrack);
            yield* eventually(() => tracks.length === 1);
          })
        );
        yield* eventually(() => fallback.active === 0);
      })
  );

  it.effect(
    "BC-07 startBroadcasting enables the source, and disableSource stops the broadcast",
    () =>
      Effect.gen(function* () {
        const { broadcast } = yield* setup({ activateSource: false });
        const tracks = yield* collect(broadcast.broadcastTrack);
        expect(yield* broadcast.isSourceEnabled.get).toBe(false);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 2);
        expect(yield* broadcast.isSourceEnabled.get).toBe(true);
        yield* broadcast.disableSource;
        yield* eventually(() => tracks.length === 3);
        expect(yield* broadcast.isBroadcasting.get).toBe(false);
        // The broadcast does not start again with the source.
        yield* broadcast.enableSource;
        yield* advance(5);
        expect(labels(tracks)).toEqual(["fallback", "content-0", "fallback"]);
      })
  );

  it.effect(
    "BC-08 the monitor track is the content while the source is enabled, also with no broadcast",
    () =>
      Effect.gen(function* () {
        const { source, fallback, broadcast } = yield* setup();
        const monitor = yield* collect(broadcast.localMonitorTrack);
        yield* eventually(() => monitor.length === 1);
        expect(labels(monitor)).toEqual(["content-0"]);
        expect(fallback.starts).toBe(0);
        yield* broadcast.disableSource;
        yield* eventually(() => monitor.length === 2);
        expect(labels(monitor)).toEqual(["content-0", "fallback"]);
        expect(source.active).toBe(0);
        yield* broadcast.enableSource;
        yield* eventually(() => monitor.length === 3);
        expect(labels(monitor)).toEqual(["content-0", "fallback", "content-1"]);
        expect(fallback.active).toBe(0);
      })
  );

  it.effect(
    "BC-09 with retainIdleTrack, the content source stays acquired while the broadcast is stopped",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup({ retainIdleTrack: true });
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => source.active === 1);
        expect(labels(tracks)).toEqual(["fallback"]);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 2);
        yield* broadcast.stopBroadcasting;
        yield* eventually(() => tracks.length === 3);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 4);
        expect(labels(tracks)).toEqual([
          "fallback",
          "content-0",
          "fallback",
          "content-0"
        ]);
        expect(source.starts).toBe(1);
      })
  );

  it.effect(
    "BC-09 with no retainIdleTrack, the content source is released when the broadcast stops",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup();
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 2);
        yield* broadcast.stopBroadcasting;
        yield* eventually(() => source.active === 0);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 4);
        expect(source.starts).toBe(2);
      })
  );

  it.effect(
    "BC-10 when the content source ends, the source is disabled and the broadcast track is the fallback",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup({ broadcasting: true });
        const tracks = yield* collect(broadcast.broadcastTrack);
        const errors = yield* collect(broadcast.errors);
        yield* eventually(() => tracks.at(-1)?.label === "content-0");
        yield* source.end();
        yield* eventually(() => tracks.at(-1)?.label === "fallback");
        expect(yield* broadcast.isSourceEnabled.get).toBe(false);
        expect(yield* broadcast.isBroadcasting.get).toBe(false);
        expect(errors).toEqual([]);
      })
  );

  it.effect(
    "BC-11 when the content source fails, the source is disabled, the error is given, and the broadcast track does not fail",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup({ broadcasting: true });
        const tracks = yield* collect(broadcast.broadcastTrack);
        const errors = yield* collect(broadcast.errors);
        yield* eventually(() => tracks.at(-1)?.label === "content-0");
        yield* source.fail("NotAllowedError");
        yield* eventually(() => tracks.at(-1)?.label === "fallback");
        expect(errors).toEqual(["NotAllowedError"]);
        expect(yield* broadcast.isSourceEnabled.get).toBe(false);
        // The source can be started again.
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.at(-1)?.label === "content-1");
        expect(source.starts).toBe(2);
      })
  );

  it.effect(
    "BC-03 a new track of the content source goes to the broadcast track",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup({ broadcasting: true });
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => tracks.at(-1)?.label === "content-0");
        yield* source.emit();
        yield* eventually(() => tracks.at(-1)?.label === "content-1");
        expect(source.starts).toBe(1);
      })
  );

  const tagged =
    (name: string, log: string[]): TrackTransform =>
    (track) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          log.push(`start ${name}(${track.label})`);
          return new FakeMediaStreamTrack("audio", `${name}(${track.label})`);
        }),
        () => Effect.sync(() => log.push(`stop ${name}(${track.label})`))
      );

  it.effect(
    "BC-12 BC-13 BC-14 BUG-28 the transformations apply in sequence to the content track only",
    () =>
      Effect.gen(function* () {
        const log: string[] = [];
        const { broadcast } = yield* setup({
          broadcasting: true,
          transformations: [tagged("a", log), tagged("b", log)]
        });
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => tracks.length === 2);
        expect(labels(tracks)).toEqual(["fallback", "b(a(content-0))"]);
      })
  );

  it.effect(
    "BC-12 a transformation is added and removed, and the content source is not released",
    () =>
      Effect.gen(function* () {
        const log: string[] = [];
        const { source, broadcast } = yield* setup({ broadcasting: true });
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => tracks.at(-1)?.label === "content-0");
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* broadcast.addTransform(tagged("blur", log));
            yield* eventually(() => tracks.at(-1)?.label === "blur(content-0)");
          })
        );
        yield* eventually(() => tracks.at(-1)?.label === "content-0");
        expect(log).toEqual(["start blur(content-0)", "stop blur(content-0)"]);
        expect(source.starts).toBe(1);
      })
  );

  it.effect(
    "BUG-27 the transformations run one time for the broadcast track and the monitor track",
    () =>
      Effect.gen(function* () {
        const log: string[] = [];
        const { source, broadcast } = yield* setup({
          broadcasting: true,
          retainIdleTrack: true,
          transformations: [tagged("blur", log)]
        });
        const tracks = yield* collect(broadcast.broadcastTrack);
        const monitor = yield* collect(broadcast.localMonitorTrack);
        yield* eventually(() => tracks.length === 2 && monitor.length === 1);
        expect(log).toEqual(["start blur(content-0)"]);
        expect(monitor[0]).toBe(tracks[1]);
        expect(source.starts).toBe(1);
      })
  );

  it.effect(
    "Q-10 a transformation that fails disables the source and gives the error",
    () =>
      Effect.gen(function* () {
        const { broadcast } = yield* setup({
          broadcasting: true,
          transformations: [() => Effect.fail("no model")]
        });
        const errors = yield* collect(broadcast.errors);
        const tracks = yield* collect(broadcast.broadcastTrack);
        yield* eventually(() => errors.length === 1);
        expect(errors[0]).toMatchObject({
          _tag: "TransformFailed",
          cause: "no model"
        });
        expect(yield* broadcast.isSourceEnabled.get).toBe(false);
        expect(labels(tracks)).toEqual(["fallback"]);
      })
  );

  it.effect(
    "ACQ-12 the content source is acquired one time for all consumers, released with the last, and acquired again for a new consumer",
    () =>
      Effect.gen(function* () {
        const { source, broadcast } = yield* setup();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* collect(broadcast.localMonitorTrack);
            const second = yield* collect(broadcast.localMonitorTrack);
            yield* eventually(() => first.length === 1 && second.length === 1);
            expect(second[0]).toBe(first[0]);
            expect(source.starts).toBe(1);
          })
        );
        yield* eventually(() => source.active === 0);
        const third = yield* collect(broadcast.localMonitorTrack);
        yield* eventually(() => third.length === 1);
        expect(source.starts).toBe(2);
      })
  );

  it.effect(
    "a track is compared by identity, not by structure (a browser object is expensive to read)",
    () =>
      Effect.gen(function* () {
        // Reading a property of this track fails, as a structural comparison
        // of a real `MediaStreamTrack` does not end.
        const poison = (label: string) => {
          const track = new FakeMediaStreamTrack("audio", label);
          Object.defineProperty(track, "poison", {
            enumerable: true,
            get: () => {
              throw new Error("The track was compared by structure");
            }
          });
          return track;
        };
        const broadcast = yield* BroadcastTrack.make({
          contentTrack: Stream.concat(
            Stream.make(poison("content")),
            Stream.never
          ),
          fallbackTrack: Stream.concat(
            Stream.make(poison("fallback")),
            Stream.never
          )
        });
        const tracks = yield* collect(broadcast.broadcastTrack);
        const monitor = yield* collect(broadcast.localMonitorTrack);
        yield* broadcast.startBroadcasting;
        yield* eventually(() => tracks.length === 2 && monitor.length === 1);
        yield* broadcast.stopBroadcasting;
        yield* eventually(() => tracks.length === 3);
        expect(tracks.map((track) => track.label)).toEqual([
          "fallback",
          "content",
          "fallback"
        ]);
      })
  );

  it.effect("the toggles change the two flags", () =>
    Effect.gen(function* () {
      const { broadcast } = yield* setup();
      const tracks = yield* collect(broadcast.broadcastTrack);
      yield* broadcast.toggleBroadcasting;
      yield* eventually(() => tracks.length === 2);
      yield* broadcast.toggleIsSourceEnabled;
      yield* eventually(() => tracks.length === 3);
      expect(yield* broadcast.isSourceEnabled.get).toBe(false);
      yield* broadcast.toggleIsSourceEnabled;
      expect(yield* broadcast.isSourceEnabled.get).toBe(true);
      expect(labels(tracks)).toEqual(["fallback", "content-0", "fallback"]);
    })
  );
});
