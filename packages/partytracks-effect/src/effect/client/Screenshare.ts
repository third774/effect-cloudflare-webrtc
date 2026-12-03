import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  initialTrackModel,
  isBroadcastingNow,
  makeBroadcastTrack
} from "./BroadcastTrack";
import { blackVideoTrack, inaudibleAudioTrack } from "./FallbackTracks";
import { MediaDevices } from "./MediaDevices";
import { identical } from "./internal/identical";

import type * as Scope from "effect/Scope";
import type { BroadcastTrack, SourceModel } from "./BroadcastTrack";
import type { MediaAccessError } from "./Errors";
import type { Subscribable } from "./Subscribable";

export interface ScreenshareTrackOptions {
  readonly constraints?: MediaTrackConstraints;
  /** The broadcast is started at the start. Default: false. */
  readonly broadcasting?: boolean;
}

export interface ScreenshareOptions {
  /** The source is enabled at the start. Default: false. */
  readonly activateSource?: boolean;
  /**
   * Keeps the screen share acquired while the broadcast is stopped.
   * Default: false.
   */
  readonly retainIdleTracks?: boolean;
  /** `false` asks for no audio. Default: true. */
  readonly audio?: boolean | ScreenshareTrackOptions;
  readonly video?: boolean | ScreenshareTrackOptions;
  /**
   * The tracks that are sent while there is no content. Default: an
   * inaudible audio track and a black video track.
   */
  readonly fallbackTracks?: {
    readonly audio?: Stream.Stream<MediaStreamTrack>;
    readonly video?: Stream.Stream<MediaStreamTrack>;
  };
}

/** One track of a screen share. The source flag is on the screen share. */
export type ScreenshareTrack = Omit<
  BroadcastTrack<MediaAccessError>,
  "isSourceEnabled" | "enableSource" | "disableSource" | "toggleIsSourceEnabled"
>;

export interface Screenshare {
  readonly audio: ScreenshareTrack;
  readonly video: ScreenshareTrack;
  /**
   * When false, the screen is not requested. It becomes false when the
   * screen share ends and when the user cancels the browser prompt.
   */
  readonly isSourceEnabled: Subscribable<boolean>;
  /** True when the audio or the video broadcasts. */
  readonly isBroadcasting: Subscribable<boolean>;
  readonly enableSource: Effect.Effect<void>;
  /** Also stops the broadcast of the two tracks. */
  readonly disableSource: Effect.Effect<void>;
  readonly toggleIsSourceEnabled: Effect.Effect<void>;
  /** Starts the broadcast of the two tracks. Also enables the source. */
  readonly startBroadcasting: Effect.Effect<void>;
  readonly stopBroadcasting: Effect.Effect<void>;
  /** Stops the two tracks if one of them is started. */
  readonly toggleBroadcasting: Effect.Effect<void>;
}

const trackOptions = (
  option: boolean | ScreenshareTrackOptions | undefined
): ScreenshareTrackOptions => (typeof option === "object" ? option : {});

const constraintsOf = (
  option: boolean | ScreenshareTrackOptions | undefined
): MediaTrackConstraints | undefined =>
  option === false ? undefined : (trackOptions(option).constraints ?? {});

const screenTrack = (
  track: BroadcastTrack<MediaAccessError>
): ScreenshareTrack => ({
  broadcastTrack: track.broadcastTrack,
  localMonitorTrack: track.localMonitorTrack,
  isBroadcasting: track.isBroadcasting,
  startBroadcasting: track.startBroadcasting,
  stopBroadcasting: track.stopBroadcasting,
  toggleBroadcasting: track.toggleBroadcasting,
  errors: track.errors,
  addTransform: track.addTransform
});

/**
 * A screen share: an audio and a video broadcast track from one browser
 * request. The browser prompt shows when the source is enabled and a track
 * needs its content.
 */
export const make = (
  options: ScreenshareOptions = {}
): Effect.Effect<Screenshare, never, Scope.Scope | MediaDevices> =>
  Effect.gen(function* () {
    const media = yield* MediaDevices;
    const fallbackAudio = options.fallbackTracks?.audio ?? inaudibleAudioTrack;
    const fallbackVideo = options.fallbackTracks?.video ?? blackVideoTrack;

    /**
     * One request for the two tracks. It ends when one of its tracks ends,
     * and when the user cancels the prompt.
     */
    const capture = yield* Stream.unwrap(
      Effect.gen(function* () {
        const stream = yield* media.getDisplayMedia({
          audio: constraintsOf(options.audio),
          video: constraintsOf(options.video)
        });
        // The listeners are added before the media stream is given, so
        // that no `ended` event is lost.
        const ended = yield* Deferred.make<void>();
        yield* Effect.forEach(stream.getTracks(), (track) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const listener = () => Deferred.doneUnsafe(ended, Effect.void);
              track.addEventListener("ended", listener);
              return listener;
            }),
            (listener) =>
              Effect.sync(() => track.removeEventListener("ended", listener))
          )
        );
        return Stream.concat(
          Stream.make(stream),
          Stream.drain(Stream.fromEffect(Deferred.await(ended)))
        );
      })
    ).pipe(
      Stream.catchIf(
        (error) => error.errorName === "NotAllowedError",
        () => Stream.empty
      ),
      Stream.share({ capacity: 4, replay: 1 })
    );

    const state = yield* SubscriptionRef.make<SourceModel>({
      enabled: options.activateSource ?? false,
      tracks: [
        initialTrackModel(trackOptions(options.audio)),
        initialTrackModel(trackOptions(options.video))
      ]
    });
    const audio = yield* makeBroadcastTrack(
      {
        // A screen share with no audio sends the inaudible track until the
        // capture ends.
        contentTrack: capture.pipe(
          Stream.switchMap((stream) => {
            const [track] = stream.getAudioTracks();
            return track === undefined
              ? fallbackAudio.pipe(
                  Stream.interruptWhen(Stream.runDrain(capture))
                )
              : Stream.make(track);
          })
        ),
        fallbackTrack: fallbackAudio,
        retainIdleTrack: options.retainIdleTracks
      },
      state,
      0
    );
    const video = yield* makeBroadcastTrack(
      {
        contentTrack: capture.pipe(
          Stream.flatMap((stream) =>
            Stream.fromIterable(stream.getVideoTracks().slice(0, 1))
          )
        ),
        fallbackTrack: fallbackVideo,
        retainIdleTrack: options.retainIdleTracks
      },
      state,
      1
    );

    const derived = <A>(f: (source: SourceModel) => A): Subscribable<A> => ({
      get: Effect.map(SubscriptionRef.get(state), f),
      changes: SubscriptionRef.changes(state).pipe(
        Stream.map(f),
        Stream.changesWith(identical)
      )
    });
    const setBroadcasting = (
      source: SourceModel,
      shouldBroadcast: boolean
    ) => ({
      enabled: shouldBroadcast ? true : source.enabled,
      tracks: source.tracks.map((track) => ({ ...track, shouldBroadcast }))
    });

    return {
      audio: screenTrack(audio),
      video: screenTrack(video),
      isSourceEnabled: audio.isSourceEnabled,
      isBroadcasting: derived((source) =>
        source.tracks.some((track) => isBroadcastingNow(source.enabled, track))
      ),
      enableSource: audio.enableSource,
      disableSource: audio.disableSource,
      toggleIsSourceEnabled: audio.toggleIsSourceEnabled,
      startBroadcasting: SubscriptionRef.update(state, (source) =>
        setBroadcasting(source, true)
      ),
      stopBroadcasting: SubscriptionRef.update(state, (source) =>
        setBroadcasting(source, false)
      ),
      toggleBroadcasting: SubscriptionRef.update(state, (source) =>
        setBroadcasting(
          source,
          !source.tracks.some((track) => track.shouldBroadcast)
        )
      )
    };
  });
