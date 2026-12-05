import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  initialTrackModel,
  isBroadcastingNow,
  makeTrackSource
} from "./TrackSource";
import { blackVideoTrack, inaudibleAudioTrack } from "./FallbackTracks";
import { MediaDevices } from "./MediaDevices";
import { identical } from "./internal/identical";

import type * as Scope from "effect/Scope";
import type { TrackSource, SourceModel } from "./TrackSource";
import type { MediaAccessError } from "./Errors";
import type { Subscribable } from "./Subscribable";

export interface ScreenShareTrackOptions {
  readonly constraints?: MediaTrackConstraints;
  /** The broadcast is started at the start. Default: false. */
  readonly broadcasting?: boolean;
}

export interface ScreenShareSourceOptions {
  /** The source is enabled at the start. Default: false. */
  readonly enabled?: boolean;
  /**
   * Keeps the screen share acquired while the broadcast is stopped.
   * Default: false.
   */
  readonly keepSourceAlive?: boolean;
  /** `false` asks for no audio. Default: true. */
  readonly audio?: boolean | ScreenShareTrackOptions;
  readonly video?: boolean | ScreenShareTrackOptions;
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
export type ScreenShareTrack = Omit<
  TrackSource<MediaAccessError>,
  "isEnabled" | "enable" | "disable" | "toggleEnabled"
>;

export interface ScreenShareSource {
  readonly audio: ScreenShareTrack;
  readonly video: ScreenShareTrack;
  /**
   * When false, the screen is not requested. It becomes false when the
   * screen share ends and when the user cancels the browser prompt.
   */
  readonly isEnabled: Subscribable<boolean>;
  /** True when the audio or the video broadcasts. */
  readonly isBroadcasting: Subscribable<boolean>;
  readonly enable: Effect.Effect<void>;
  /** Also stops the broadcast of the two tracks. */
  readonly disable: Effect.Effect<void>;
  readonly toggleEnabled: Effect.Effect<void>;
  /** Starts the broadcast of the two tracks. Also enables the source. */
  readonly startBroadcasting: Effect.Effect<void>;
  readonly stopBroadcasting: Effect.Effect<void>;
  /** Stops the two tracks if one of them is started. */
  readonly toggleBroadcasting: Effect.Effect<void>;
}

const trackOptions = (
  option: boolean | ScreenShareTrackOptions | undefined
): ScreenShareTrackOptions => (typeof option === "object" ? option : {});

const constraintsOf = (
  option: boolean | ScreenShareTrackOptions | undefined
): MediaTrackConstraints | undefined =>
  option === false ? undefined : (trackOptions(option).constraints ?? {});

const screenTrack = (
  track: TrackSource<MediaAccessError>
): ScreenShareTrack => ({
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
const make = (
  options: ScreenShareSourceOptions = {}
): Effect.Effect<ScreenShareSource, never, Scope.Scope | MediaDevices> =>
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
      enabled: options.enabled ?? false,
      tracks: [
        initialTrackModel(trackOptions(options.audio)),
        initialTrackModel(trackOptions(options.video))
      ]
    });
    const audio = yield* makeTrackSource(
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
        keepSourceAlive: options.keepSourceAlive
      },
      state,
      0
    );
    const video = yield* makeTrackSource(
      {
        contentTrack: capture.pipe(
          Stream.flatMap((stream) =>
            Stream.fromIterable(stream.getVideoTracks().slice(0, 1))
          )
        ),
        fallbackTrack: fallbackVideo,
        keepSourceAlive: options.keepSourceAlive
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
      isEnabled: audio.isEnabled,
      isBroadcasting: derived((source) =>
        source.tracks.some((track) => isBroadcastingNow(source.enabled, track))
      ),
      enable: audio.enable,
      disable: audio.disable,
      toggleEnabled: audio.toggleEnabled,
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

export const ScreenShareSource = { make };
