import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { SinkError } from "./Errors";
import { MediaDevices, sameDeviceList } from "./MediaDevices";
import { fromSubscriptionRef } from "./Subscribable";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { Subscribable } from "./Subscribable";

/** The part of `HTMLAudioElement` that the audio sink uses. */
export interface AudioSinkElement {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  srcObject: MediaProvider | null;
  play(): Promise<void>;
  /** Safari does not have this method. */
  setSinkId?(sinkId: string): Promise<void>;
}

export interface AudioSinkOptions {
  /** An `<audio>` element. */
  readonly audioElement: AudioSinkElement;
  /** The audio output device at the start. */
  readonly sinkId?: string;
}

export interface AudioSink {
  /**
   * Plays each track of the stream while the scope is open. A new track
   * replaces the track before it.
   */
  readonly attach: <E, R>(
    track: Stream.Stream<MediaStreamTrack, E, R>
  ) => Effect.Effect<void, never, R | Scope.Scope>;
  /** False in a browser that cannot select the audio output device. */
  readonly isSinkIdSupported: boolean;
  /** Selects the audio output device. */
  readonly setSinkId: (sinkId: string) => Effect.Effect<void, SinkError>;
  /** The audio output devices. */
  readonly availableDevices: Subscribable<ReadonlyArray<MediaDeviceInfo>>;
  /**
   * False when the element does not play, for example because the browser
   * blocked it. The application can then call `play()` of the element from
   * a user gesture.
   */
  readonly isPlaying: Subscribable<boolean>;
}

/**
 * Plays all attached audio tracks in one `<audio>` element. Closing the
 * scope removes all tracks from the element.
 */
const make = (
  options: AudioSinkOptions
): Effect.Effect<AudioSink, never, Scope.Scope | MediaDevices> =>
  Effect.gen(function* () {
    const media = yield* MediaDevices;
    const element = options.audioElement;
    const mediaStream = yield* media.createMediaStream([]);
    let released = false;
    const isPlaying = yield* SubscriptionRef.make(false);
    const devices = yield* SubscriptionRef.make<ReadonlyArray<MediaDeviceInfo>>(
      []
    );

    const selectSink = (sinkId: string) =>
      Effect.suspend(() =>
        element.setSinkId === undefined
          ? Effect.fail(new SinkError({ reason: "not-supported" }))
          : Effect.tryPromise({
              try: () => element.setSinkId?.(sinkId) ?? Promise.resolve(),
              catch: (cause) => new SinkError({ reason: "rejected", cause })
            })
      );

    const background = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(withMicrotaskScheduler, Effect.forkScoped);

    yield* background(
      media.devices.pipe(
        Stream.map((list) =>
          list.filter((device) => device.kind === "audiooutput")
        ),
        Stream.changesWith(sameDeviceList),
        Stream.runForEach((list) => SubscriptionRef.set(devices, list))
      )
    );
    // The listeners are added before the element gets the media stream, so
    // that no event is lost.
    const listen = (type: string, handler: Effect.Effect<void>) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = () => {
            Effect.runFork(handler);
          };
          element.addEventListener(type, listener);
          return listener;
        }),
        (listener) =>
          Effect.sync(() => element.removeEventListener(type, listener))
      );
    // Some browsers do not continue to play after the tracks of the media
    // stream change. The element gets the media stream again, and `play` is
    // called when the element is ready.
    yield* listen(
      "canplay",
      Effect.tryPromise(() => element.play()).pipe(
        // The autoplay policy of the browser blocked the element.
        Effect.catch(() => SubscriptionRef.set(isPlaying, false))
      )
    );
    yield* listen("playing", SubscriptionRef.set(isPlaying, true));
    yield* listen("pause", SubscriptionRef.set(isPlaying, false));

    const refresh = Effect.sync(() => {
      if (!released) element.srcObject = mediaStream;
    });
    yield* Effect.acquireRelease(refresh, () =>
      Effect.sync(() => {
        released = true;
        for (const track of mediaStream.getTracks()) {
          mediaStream.removeTrack(track);
        }
        element.srcObject = null;
      })
    );
    if (options.sinkId !== undefined && element.setSinkId !== undefined) {
      yield* selectSink(options.sinkId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("The audio output device was not selected", error)
        )
      );
    }

    return {
      attach: (track) =>
        Effect.gen(function* () {
          let current: MediaStreamTrack | undefined;
          const replace = (next: MediaStreamTrack | undefined) =>
            Effect.suspend(() => {
              if (released) return Effect.void;
              if (current !== undefined) mediaStream.removeTrack(current);
              if (next !== undefined) mediaStream.addTrack(next);
              current = next;
              return refresh;
            });
          yield* Effect.addFinalizer(() => replace(undefined));
          yield* background(
            track.pipe(
              Stream.runForEach(replace),
              Effect.catch((error) =>
                Effect.logWarning("An attached track stream failed", error)
              )
            )
          );
        }),
      isSinkIdSupported: element.setSinkId !== undefined,
      setSinkId: selectSink,
      availableDevices: fromSubscriptionRef(devices),
      isPlaying: fromSubscriptionRef(isPlaying)
    };
  });

export const AudioSink = { make };
