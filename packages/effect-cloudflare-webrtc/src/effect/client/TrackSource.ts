import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { TransformFailed } from "./Errors";
import { broadcastOutput, type Broadcast } from "../../internal/Broadcast";
import { identical } from "./internal/identical";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { Subscribable } from "./Subscribable";

/**
 * Makes a new track from the content track, for example a background blur.
 * The finalizers of its scope run when the track is replaced or released.
 */
export type TrackTransform = (
  track: MediaStreamTrack
) => Effect.Effect<MediaStreamTrack, unknown, Scope.Scope>;

export type BroadcastTrack<E = never, R = never> = Broadcast<
  Stream.Stream<MediaStreamTrack, E, R>
>;

export interface TrackSource<E = never> {
  /**
   * The track to push. It is the content track while the source is enabled
   * and the broadcast is started. In all other conditions it is the fallback
   * track. It does not fail. All consumers share one content source.
   */
  readonly broadcastTrack: BroadcastTrack;
  /**
   * The content track while the source is enabled, also when the broadcast
   * is stopped. The fallback track while the source is disabled.
   */
  readonly localMonitorTrack: Stream.Stream<MediaStreamTrack>;
  /** When false, the content source is not acquired. */
  readonly isEnabled: Subscribable<boolean>;
  /** True while the content track is in the broadcast track. */
  readonly isBroadcasting: Subscribable<boolean>;
  readonly enable: Effect.Effect<void>;
  /** Also stops the broadcast. */
  readonly disable: Effect.Effect<void>;
  readonly toggleEnabled: Effect.Effect<void>;
  /** Also enables the source. */
  readonly startBroadcasting: Effect.Effect<void>;
  readonly stopBroadcasting: Effect.Effect<void>;
  readonly toggleBroadcasting: Effect.Effect<void>;
  /**
   * Each error of the content source and of the transforms. An error
   * also disables the source. No old error is given again.
   */
  readonly errors: Stream.Stream<E | TransformFailed>;
  /**
   * Adds a transformation while the scope is open. The content source is
   * not released when the transforms change.
   */
  readonly addTransform: (
    transform: TrackTransform
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export interface TrackSourceOptions<E, R> {
  readonly explicit?: {
    readonly ready: Effect.Effect<void>;
    readonly failed: (error: E | TransformFailed) => Effect.Effect<void>;
    /** Disable capture when a stop or monitor removal leaves no local demand. */
    readonly onIdle?: Effect.Effect<void>;
    /** Prepare capture for a new preview after an automatic release. */
    readonly resumePreview?: Effect.Effect<boolean>;
  };
  /** The source of the content. It is run only while it is necessary. */
  readonly contentTrack: Stream.Stream<MediaStreamTrack, E, R>;
  /** The track that is sent while there is no content. */
  readonly fallbackTrack: Stream.Stream<MediaStreamTrack>;
  /** The broadcast is started at the start. Default: false. */
  readonly broadcasting?: boolean;
  /**
   * Keeps the content source acquired while the source is enabled and the
   * broadcast track has a consumer, also with the broadcast stopped. This
   * makes the start of a broadcast immediate. Default: false.
   */
  readonly keepSourceAlive?: boolean;
  /** The source is enabled at the start. Default: true. */
  readonly enabled?: boolean;
  readonly transforms?: ReadonlyArray<TrackTransform>;
}

/** The state of one broadcast track. */
export interface TrackModel {
  readonly shouldBroadcast: boolean;
  readonly broadcastConsumers: number;
  readonly monitorConsumers: number;
  readonly transforms: ReadonlyArray<TrackTransform>;
  readonly content: Option.Option<MediaStreamTrack>;
  readonly fallback: Option.Option<MediaStreamTrack>;
}

/**
 * The state of a source and of its broadcast tracks. A screen share has one
 * source and two tracks.
 */
export interface SourceModel {
  readonly enabled: boolean;
  readonly tracks: ReadonlyArray<TrackModel>;
}

type Model = TrackModel;

export const initialTrackModel = (options: {
  readonly broadcasting?: boolean;
  readonly transforms?: ReadonlyArray<TrackTransform>;
}): TrackModel => ({
  shouldBroadcast: options.broadcasting ?? false,
  broadcastConsumers: 0,
  monitorConsumers: 0,
  transforms: options.transforms ?? [],
  content: Option.none(),
  fallback: Option.none()
});

const disabled = (source: SourceModel): SourceModel => ({
  enabled: false,
  tracks: source.tracks.map((track) => ({ ...track, shouldBroadcast: false }))
});

const hasContent = (isEnabled: boolean, current: TrackModel) =>
  isEnabled && current.shouldBroadcast && Option.isSome(current.content);

/** The content track is in the broadcast track, and it has a consumer. */
export const isBroadcastingNow = (isEnabled: boolean, current: TrackModel) =>
  hasContent(isEnabled, current) && current.broadcastConsumers > 0;

/**
 * `TrackSource.make` on a state that more than one broadcast track can
 * share. The screen share uses this for its two tracks.
 */
export const makeTrackSource = <E, R>(
  options: Omit<
    TrackSourceOptions<E, R>,
    "broadcasting" | "enabled" | "transforms"
  >,
  state: SubscriptionRef.SubscriptionRef<SourceModel>,
  index: number
): Effect.Effect<TrackSource<E>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const retain = options.keepSourceAlive ?? false;
    const errors = yield* PubSub.unbounded<E | TransformFailed>();
    const trackOf = (source: SourceModel) =>
      source.tracks[index] ?? initialTrackModel({});
    const updateSource = (
      f: (enabled: boolean, model: Model) => readonly [boolean, Model]
    ) =>
      SubscriptionRef.update(state, (current) => {
        const [enabled, track] = f(current.enabled, trackOf(current));
        return {
          enabled,
          tracks: current.tracks.map((item, i) => (i === index ? track : item))
        };
      });
    const update = (f: (model: Model) => Model) =>
      updateSource((enabled, current) => [enabled, f(current)]);

    const derive = <A>(f: (enabled: boolean, model: Model) => A) =>
      SubscriptionRef.changes(state).pipe(
        Stream.map((current) => f(current.enabled, trackOf(current))),
        Stream.changesWith(identical)
      );
    const subscribable = <A>(
      f: (enabled: boolean, model: Model) => A
    ): Subscribable<A> => ({
      get: Effect.map(SubscriptionRef.get(state), (current) =>
        f(current.enabled, trackOf(current))
      ),
      changes: derive(f)
    });

    const enable = updateSource((_, current) => [true, current]);
    // Check demand in the same state update as the stop or unsubscribe.
    // An explicit acquire can still open the device before the first preview.
    const updateDemand = (change: (model: Model) => Model) => {
      const onIdle = options.explicit?.onIdle;
      if (!onIdle) return update(change);
      return SubscriptionRef.updateEffect(state, (source) => {
        const track = change(trackOf(source));
        const tracks = source.tracks.map((item, i) =>
          i === index ? track : item
        );
        if (
          source.enabled &&
          !track.shouldBroadcast &&
          track.monitorConsumers === 0
        ) {
          return Effect.as(onIdle, { enabled: false, tracks });
        }
        return Effect.succeed({ enabled: source.enabled, tracks });
      });
    };
    const stopBroadcasting = updateDemand((current) => ({
      ...current,
      shouldBroadcast: false
    }));
    // The broadcast of each track of the source stops with the source.
    const disable = SubscriptionRef.update(
      state,
      options.explicit
        ? (current) => ({ ...current, enabled: false })
        : disabled
    );
    const startBroadcasting = updateSource((enabled, current) => [
      options.explicit ? enabled : true,
      { ...current, shouldBroadcast: true }
    ]);

    const contentWanted = (isEnabled: boolean, current: Model) =>
      isEnabled &&
      (options.explicit !== undefined ||
        current.monitorConsumers > 0 ||
        (current.broadcastConsumers > 0 &&
          (current.shouldBroadcast || retain)));
    const fallbackWanted = (isEnabled: boolean, current: Model) =>
      current.broadcastConsumers > 0 ||
      (current.monitorConsumers > 0 && !isEnabled);

    const sourceFailed = (error: E | TransformFailed) =>
      // Disabling the source interrupts the fiber that runs this effect.
      PubSub.publish(errors, error).pipe(
        Effect.andThen(disable),
        Effect.andThen(options.explicit?.failed(error) ?? Effect.void),
        Effect.uninterruptible
      );

    /** Runs the content source, and applies the transforms to it. */
    const runContent = Effect.gen(function* () {
      const raw = yield* SubscriptionRef.make(Option.none<MediaStreamTrack>());
      yield* Stream.zipLatest(
        SubscriptionRef.changes(raw).pipe(
          Stream.filter(Option.isSome),
          Stream.map((track) => track.value)
        ),
        derive((_, current) => current.transforms)
      ).pipe(
        Stream.switchMap(([track, transforms]) =>
          Stream.fromEffect(
            Effect.gen(function* () {
              let transformed = track;
              for (const transform of transforms) {
                transformed = yield* transform(transformed).pipe(
                  Effect.mapError((cause) => new TransformFailed({ cause }))
                );
              }
              yield* update((current) => ({
                ...current,
                content: Option.some(transformed)
              }));
              yield* options.explicit?.ready ?? Effect.void;
              return yield* Effect.never;
            }).pipe(Effect.scoped, Effect.catch(sourceFailed))
          )
        ),
        Stream.runDrain,
        Effect.forkScoped
      );
      yield* options.contentTrack.pipe(
        Stream.runForEach((track) =>
          SubscriptionRef.set(raw, Option.some(track))
        )
      );
    }).pipe(
      Effect.scoped,
      // The source ended, for example the user stopped the screen share.
      Effect.andThen(disable),
      Effect.catch(sourceFailed),
      Effect.ensuring(
        update((current) => ({ ...current, content: Option.none() }))
      )
    );

    const runFallback = options.fallbackTrack.pipe(
      Stream.runForEach((track) =>
        update((current) => ({ ...current, fallback: Option.some(track) }))
      ),
      Effect.ensuring(
        update((current) => ({ ...current, fallback: Option.none() }))
      )
    );

    const runWhile = <R2>(
      wanted: (enabled: boolean, model: Model) => boolean,
      effect: Effect.Effect<void, never, R2>
    ) =>
      derive(wanted).pipe(
        Stream.switchMap((isWanted) =>
          isWanted ? Stream.fromEffect(effect) : Stream.empty
        ),
        Stream.runDrain,
        withMicrotaskScheduler,
        Effect.forkScoped
      );
    yield* runWhile(contentWanted, runContent);
    yield* runWhile(fallbackWanted, runFallback);

    const subscribeMonitor = SubscriptionRef.updateEffect(state, (source) => {
      const current = trackOf(source);
      const tracks = source.tracks.map((item, i) =>
        i === index
          ? { ...item, monitorConsumers: item.monitorConsumers + 1 }
          : item
      );
      const resume = options.explicit?.resumePreview;
      if (!source.enabled && current.monitorConsumers === 0 && resume) {
        return Effect.map(resume, (enabled) => ({ enabled, tracks }));
      }
      return Effect.succeed({ enabled: source.enabled, tracks });
    });

    const output = (
      consumers: "broadcastConsumers" | "monitorConsumers",
      select: (
        enabled: boolean,
        model: Model
      ) => Option.Option<MediaStreamTrack>
    ): Stream.Stream<MediaStreamTrack> =>
      Stream.unwrap(
        Effect.acquireRelease(
          consumers === "monitorConsumers"
            ? subscribeMonitor
            : update((current) => ({
                ...current,
                broadcastConsumers: current.broadcastConsumers + 1
              })),
          () =>
            consumers === "monitorConsumers"
              ? updateDemand((current) => ({
                  ...current,
                  monitorConsumers: current.monitorConsumers - 1
                }))
              : update((current) => ({
                  ...current,
                  broadcastConsumers: current.broadcastConsumers - 1
                }))
        ).pipe(
          Effect.as(
            derive(select).pipe(
              Stream.filter(Option.isSome),
              Stream.map((track) => track.value),
              Stream.changesWith(identical)
            )
          )
        )
      );

    return {
      broadcastTrack: broadcastOutput(
        output("broadcastConsumers", (isEnabled, current) =>
          hasContent(isEnabled, current) ? current.content : current.fallback
        )
      ),
      localMonitorTrack: output("monitorConsumers", (isEnabled, current) =>
        isEnabled ? current.content : current.fallback
      ),
      isEnabled: subscribable((isEnabled) => isEnabled),
      isBroadcasting: subscribable(isBroadcastingNow),
      enable,
      disable,
      toggleEnabled: SubscriptionRef.update(state, (current) =>
        current.enabled ? disabled(current) : { ...current, enabled: true }
      ),
      startBroadcasting,
      stopBroadcasting,
      toggleBroadcasting: updateSource((isEnabled, current) =>
        current.shouldBroadcast
          ? [isEnabled, { ...current, shouldBroadcast: false }]
          : [
              options.explicit ? isEnabled : true,
              { ...current, shouldBroadcast: true }
            ]
      ),
      errors: Stream.fromPubSub(errors),
      addTransform: (transform) =>
        Effect.acquireRelease(
          update((current) => ({
            ...current,
            transforms: [...current.transforms, transform]
          })),
          () =>
            update((current) => ({
              ...current,
              transforms: current.transforms.filter(
                (item) => item !== transform
              )
            }))
        )
    };
  });

/**
 * A track for `RealtimeClient.push` that changes between a content track and a
 * fallback track. The change uses `replaceTrack`, so there is no new
 * negotiation and other parties do not pull again.
 */
const make = <E = never, R = never>(
  options: TrackSourceOptions<E, R>
): Effect.Effect<TrackSource<E>, never, R | Scope.Scope> =>
  Effect.flatMap(
    SubscriptionRef.make<SourceModel>({
      enabled: options.enabled ?? true,
      tracks: [initialTrackModel(options)]
    }),
    (state) => makeTrackSource(options, state, 0)
  );

export const TrackSource = { make };
