import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as CoreAudioSink from "../effect/client/AudioSink";
import { DevicePreferences } from "../effect/client/DevicePreferences";
import { Camera, Mic } from "../effect/client/MediaDevice";
import { MediaDevices } from "../effect/client/MediaDevices";
import * as CoreScreenshare from "../effect/client/Screenshare";
import { forward, runtimeServices, settle, streamOf } from "./internal";
import { Store } from "./Readable";

import type { AudioSinkElement } from "../effect/client/AudioSink";
import type {
  BroadcastTrack as CoreBroadcastTrack,
  TrackTransform as CoreTransform
} from "../effect/client/BroadcastTrack";
import type { MediaDevice as CoreMediaDevice } from "../effect/client/MediaDevice";
import type { SafePermissionState } from "../effect/client/MediaDevices";
import type { ScreenshareTrack as CoreScreenshareTrack } from "../effect/client/Screenshare";
import type { Subscribable } from "../effect/client/Subscribable";
import type { Readable } from "./Readable";
import type { SourceError } from "./types";

type SourceServices = MediaDevices | DevicePreferences;
export type SourcesRuntime = ManagedRuntime.ManagedRuntime<
  SourceServices,
  never
>;

/**
 * Makes a new track from the content track, for example a background blur.
 * `signal` aborts when the new track must be released: stop the work and
 * free the resources.
 */
export type TrackTransform = (
  track: MediaStreamTrack,
  context: { signal: AbortSignal }
) => MediaStreamTrack | Promise<MediaStreamTrack>;

export interface BroadcastTrack {
  /**
   * The track to push. It is the content track while the source is enabled
   * and the broadcast is started, and the fallback track in all other
   * conditions. It is active only while it has a subscriber. With no
   * subscriber, the value is `undefined` and the hardware is released.
   */
  readonly broadcastTrack: Readable<MediaStreamTrack | undefined>;
  /**
   * The content track while the source is enabled, also when the broadcast
   * is stopped. It is active only while it has a subscriber.
   */
  readonly localMonitorTrack: Readable<MediaStreamTrack | undefined>;
  /** When false, the content source is not acquired. */
  readonly isSourceEnabled: Readable<boolean>;
  /** True while the content track is in the broadcast track. */
  readonly isBroadcasting: Readable<boolean>;
  enableSource(): void;
  /** Also stops the broadcast. */
  disableSource(): void;
  toggleIsSourceEnabled(): void;
  /** Also enables the source. */
  startBroadcasting(): void;
  stopBroadcasting(): void;
  toggleBroadcasting(): void;
  /** Each error of the content source. An error also disables the source. */
  onError(listener: (error: SourceError) => void): () => void;
  /** Returns a function that removes the transformation. */
  addTransform(transform: TrackTransform): () => void;
}

export interface MediaDeviceOptions {
  /** The broadcast is started at the start. Default: false. */
  broadcasting?: boolean;
  /**
   * Keeps the device acquired while the broadcast is stopped. Default: true
   * for the microphone, false for the camera.
   */
  retainIdleTrack?: boolean;
  /** The source is enabled at the start. Default: true. */
  activateSource?: boolean;
  constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  transformations?: TrackTransform[];
}

export interface MediaDevice extends BroadcastTrack {
  readonly permissionState: Readable<PermissionState | "unknown">;
  /** The devices of this kind. Use it for a device selector. */
  readonly devices: Readable<ReadonlyArray<MediaDeviceInfo>>;
  /** The device of the acquired track, or the device that is tried first. */
  readonly activeDevice: Readable<MediaDeviceInfo | undefined>;
  /** The preference is kept in `localStorage`. */
  setPreferredDevice(device: MediaDeviceInfo): void;
  /** Each device that gave a track that is not healthy. */
  onDeviceFailure(listener: (device: MediaDeviceInfo) => void): () => void;
  /** Releases the hardware and all internal resources. */
  dispose(): Promise<void>;
}

export interface ScreenshareTrackOptions {
  constraints?: MediaTrackConstraints;
  /** The broadcast is started at the start. Default: false. */
  broadcasting?: boolean;
}

export interface ScreenshareOptions {
  /** The source is enabled at the start. Default: false. */
  activateSource?: boolean;
  /** Keeps the screen share acquired while the broadcast is stopped. */
  retainIdleTracks?: boolean;
  /** `false` asks for no audio. Default: true. */
  audio?: boolean | ScreenshareTrackOptions;
  video?: boolean | ScreenshareTrackOptions;
}

export type ScreenshareTrack = Omit<
  BroadcastTrack,
  "isSourceEnabled" | "enableSource" | "disableSource" | "toggleIsSourceEnabled"
>;

export interface Screenshare {
  readonly audio: ScreenshareTrack;
  readonly video: ScreenshareTrack;
  readonly isSourceEnabled: Readable<boolean>;
  /** True when the audio or the video broadcasts. */
  readonly isBroadcasting: Readable<boolean>;
  enableSource(): void;
  disableSource(): void;
  toggleIsSourceEnabled(): void;
  /** Starts the two tracks. The browser prompt shows. */
  startBroadcasting(): void;
  stopBroadcasting(): void;
  toggleBroadcasting(): void;
  dispose(): Promise<void>;
}

export interface AudioSinkOptions {
  /** An `<audio>` element. */
  audioElement: AudioSinkElement;
  /** The audio output device at the start. */
  sinkId?: string;
}

export interface AudioSink {
  /**
   * Plays the track of the `Readable`. A new track replaces the track
   * before it. Returns a function that removes the track.
   */
  attach(track: Readable<MediaStreamTrack | undefined>): () => void;
  /** False in a browser that cannot select the audio output device. */
  readonly isSinkIdSupported: boolean;
  /** Rejects with a `SinkError`. */
  setSinkId(sinkId: string): Promise<void>;
  /** The audio output devices. */
  readonly devices: Readable<ReadonlyArray<MediaDeviceInfo>>;
  /** False when the browser blocked the element. */
  readonly isPlaying: Readable<boolean>;
  /** Removes all tracks from the element and stops the attachments. */
  dispose(): Promise<void>;
}

/**
 * A handle of the Effect core that is made at the first use. The module
 * and the source functions can thus be used where there is no browser.
 */
class Lazy<Handle> {
  /** The handle, after it is made. */
  ready: Handle | undefined;
  private started: Promise<Handle> | undefined;
  private scope: Scope.Closeable | undefined;
  private disposed = false;
  private readonly wires: Array<(handle: Handle) => () => void> = [];
  private stops: Array<() => void> = [];

  constructor(
    readonly runtime: () => SourcesRuntime,
    private readonly make: Effect.Effect<
      Handle,
      never,
      Scope.Scope | SourceServices
    >
  ) {}

  ensure = (): Promise<Handle> => {
    this.started ??= this.runtime()
      .runPromise(
        Effect.gen({ self: this }, function* () {
          const scope = yield* Scope.make();
          this.scope = scope;
          return yield* this.make.pipe(Scope.provide(scope));
        })
      )
      .then((handle) => {
        if (!this.disposed) {
          this.ready = handle;
          // From here, each state value follows the handle, also with no
          // subscriber, so that `get()` is always correct.
          this.stops = this.wires.map((wire) => wire(handle));
        }
        return handle;
      });
    return this.started;
  };

  /**
   * Runs a command that only changes a state. After the handle is made,
   * the command runs synchronously, inside the event that called it, so
   * that the browser sees the user gesture.
   */
  command = (effect: (handle: Handle) => Effect.Effect<void>): void => {
    if (this.disposed) return;
    if (this.ready !== undefined) {
      this.runtime().runSync(effect(this.ready));
    } else {
      void this.ensure().then((handle) => {
        if (!this.disposed) this.runtime().runSync(effect(handle));
      });
    }
  };

  /** Calls the listener with each value of the stream of the handle. */
  listen = <A>(
    stream: (handle: Handle) => Stream.Stream<A>,
    listener: (value: A) => void
  ): (() => void) => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void this.ensure().then((handle) => {
      if (!stopped) stop = forward(this.runtime(), stream(handle), listener);
    });
    return () => {
      stopped = true;
      stop?.();
    };
  };

  /**
   * A value of the handle. The first subscriber of one of the values makes
   * the handle. Before that, the value is the initial value.
   */
  state = <A>(
    initial: A,
    subscribable: (handle: Handle) => Subscribable<A>
  ): Store<A> => {
    const store = new Store<A>(initial, {
      onActive: () => {
        void this.ensure();
        return () => {};
      }
    });
    this.wires.push((handle) =>
      forward(this.runtime(), subscribable(handle).changes, store.set)
    );
    return store;
  };

  /** A track of the handle. It is `undefined` with no subscriber. */
  track = (
    stream: (handle: Handle) => Stream.Stream<MediaStreamTrack>
  ): Store<MediaStreamTrack | undefined> => {
    const store: Store<MediaStreamTrack | undefined> = new Store<
      MediaStreamTrack | undefined
    >(undefined, {
      onActive: () => {
        const stop = this.listen(stream, store.set);
        return () => {
          stop();
          store.set(undefined);
        };
      }
    });
    return store;
  };

  dispose = async (): Promise<void> => {
    this.disposed = true;
    this.ready = undefined;
    for (const stop of this.stops.splice(0)) stop();
    if (this.started === undefined) return;
    await this.started;
    if (this.scope !== undefined) {
      await this.runtime().runPromise(Scope.close(this.scope, Exit.void));
    }
  };

  /**
   * A child scope of the scope of the handle. `dispose()` closes it. It is
   * `undefined` after `dispose`.
   */
  childScope = async (): Promise<Scope.Closeable | undefined> => {
    if (this.disposed) return undefined;
    await this.ensure();
    if (this.disposed || this.scope === undefined) return undefined;
    return Scope.forkUnsafe(this.scope);
  };
}

const toCoreTransform =
  (transform: TrackTransform): CoreTransform =>
  (track) =>
    Effect.gen(function* () {
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (made) => Effect.sync(() => made.abort())
      );
      return yield* Effect.tryPromise(async () =>
        transform(track, { signal: controller.signal })
      );
    });

type CoreTrack<E> = Pick<
  CoreBroadcastTrack<E>,
  | "broadcastTrack"
  | "localMonitorTrack"
  | "isBroadcasting"
  | "startBroadcasting"
  | "stopBroadcasting"
  | "toggleBroadcasting"
  | "errors"
  | "addTransform"
>;

/** The part of a broadcast track that has no source flag. */
const plainTrack = <Handle, E extends SourceError>(
  lazy: Lazy<Handle>,
  pick: (handle: Handle) => CoreTrack<E>
): ScreenshareTrack => ({
  broadcastTrack: lazy.track((handle) => pick(handle).broadcastTrack),
  localMonitorTrack: lazy.track((handle) => pick(handle).localMonitorTrack),
  isBroadcasting: lazy.state(false, (handle) => pick(handle).isBroadcasting),
  startBroadcasting: () =>
    lazy.command((handle) => pick(handle).startBroadcasting),
  stopBroadcasting: () =>
    lazy.command((handle) => pick(handle).stopBroadcasting),
  toggleBroadcasting: () =>
    lazy.command((handle) => pick(handle).toggleBroadcasting),
  onError: (listener) => lazy.listen((handle) => pick(handle).errors, listener),
  addTransform: (transform) => {
    const added = lazy.childScope().then((scope) => {
      const handle = lazy.ready;
      if (scope === undefined || handle === undefined) return undefined;
      return lazy.runtime().runPromise(
        Effect.gen(function* () {
          yield* pick(handle)
            .addTransform(toCoreTransform(transform))
            .pipe(Scope.provide(scope));
          return scope;
        })
      );
    });
    return () => {
      void added.then((scope) => {
        if (scope !== undefined) {
          void lazy.runtime().runPromise(Scope.close(scope, Exit.void));
        }
      });
    };
  }
});

const plainDevice =
  (runtime: () => SourcesRuntime, make: typeof Mic.make) =>
  (options: MediaDeviceOptions = {}): MediaDevice => {
    const lazy = new Lazy<CoreMediaDevice>(
      runtime,
      make({
        ...options,
        transformations: options.transformations?.map(toCoreTransform)
      })
    );
    const permission = lazy.state<SafePermissionState>(
      "unknown",
      (handle) => handle.permissionState
    );
    return {
      ...plainTrack(lazy, (handle) => handle),
      isSourceEnabled: lazy.state(
        options.activateSource ?? true,
        (handle) => handle.isSourceEnabled
      ),
      enableSource: () => lazy.command((handle) => handle.enableSource),
      disableSource: () => lazy.command((handle) => handle.disableSource),
      toggleIsSourceEnabled: () =>
        lazy.command((handle) => handle.toggleIsSourceEnabled),
      permissionState: permission,
      devices: lazy.state<ReadonlyArray<MediaDeviceInfo>>(
        [],
        (handle) => handle.devices
      ),
      activeDevice: lazy.state<MediaDeviceInfo | undefined>(
        undefined,
        (handle) => handle.activeDevice
      ),
      setPreferredDevice: (device) =>
        lazy.command((handle) => handle.setPreferredDevice(device)),
      onDeviceFailure: (listener) =>
        lazy.listen((handle) => handle.deviceFailures, listener),
      dispose: lazy.dispose
    };
  };

/**
 * The media sources of the plain API on an internal runtime. Tests supply
 * the runtime and the fallback tracks, because the default fallback tracks
 * need a browser.
 */
export function makeSources(
  runtime: () => SourcesRuntime,
  fallbackTracks: {
    readonly audio?: Stream.Stream<MediaStreamTrack>;
    readonly video?: Stream.Stream<MediaStreamTrack>;
  } = {}
) {
  return {
    /** The microphone: device selection, resilient acquisition, mute. */
    getMic: plainDevice(runtime, (options) =>
      Mic.make({ ...options, fallbackTrack: fallbackTracks.audio })
    ),
    /** The camera: device selection, resilient acquisition, on and off. */
    getCamera: plainDevice(runtime, (options) =>
      Camera.make({ ...options, fallbackTrack: fallbackTracks.video })
    ),

    /** A screen share: an audio and a video track from one browser prompt. */
    getScreenshare: (options: ScreenshareOptions = {}): Screenshare => {
      const lazy = new Lazy(
        runtime,
        CoreScreenshare.make({ ...options, fallbackTracks })
      );
      const track = (
        pick: (handle: CoreScreenshare.Screenshare) => CoreScreenshareTrack
      ) => plainTrack(lazy, pick);
      return {
        audio: track((handle) => handle.audio),
        video: track((handle) => handle.video),
        isSourceEnabled: lazy.state(
          options.activateSource ?? false,
          (handle) => handle.isSourceEnabled
        ),
        isBroadcasting: lazy.state(false, (handle) => handle.isBroadcasting),
        enableSource: () => lazy.command((handle) => handle.enableSource),
        disableSource: () => lazy.command((handle) => handle.disableSource),
        toggleIsSourceEnabled: () =>
          lazy.command((handle) => handle.toggleIsSourceEnabled),
        startBroadcasting: () =>
          lazy.command((handle) => handle.startBroadcasting),
        stopBroadcasting: () =>
          lazy.command((handle) => handle.stopBroadcasting),
        toggleBroadcasting: () =>
          lazy.command((handle) => handle.toggleBroadcasting),
        dispose: lazy.dispose
      };
    },

    /** Plays pulled audio tracks in one `<audio>` element. */
    createAudioSink: (options: AudioSinkOptions): AudioSink => {
      const lazy = new Lazy(runtime, CoreAudioSink.make(options));
      // The element gets its media stream immediately.
      void lazy.ensure();
      return {
        attach: (track) => {
          const attached = lazy.childScope().then((scope) => {
            const handle = lazy.ready;
            if (scope === undefined || handle === undefined) return undefined;
            return lazy.runtime().runPromise(
              Effect.gen(function* () {
                yield* handle
                  .attach(streamOf(track))
                  .pipe(Scope.provide(scope));
                return scope;
              })
            );
          });
          return () => {
            void attached.then((scope) => {
              if (scope !== undefined) {
                void lazy.runtime().runPromise(Scope.close(scope, Exit.void));
              }
            });
          };
        },
        isSinkIdSupported: options.audioElement.setSinkId !== undefined,
        setSinkId: (sinkId) =>
          lazy
            .ensure()
            .then((handle) => settle(lazy.runtime(), handle.setSinkId(sinkId))),
        devices: lazy.state<ReadonlyArray<MediaDeviceInfo>>(
          [],
          (handle) => handle.devices
        ),
        isPlaying: lazy.state(false, (handle) => handle.isPlaying),
        dispose: lazy.dispose
      };
    }
  };
}

let shared: SourcesRuntime | undefined;

/** One runtime for all media sources of the page. Made at the first use. */
export const browserSourcesRuntime = (): SourcesRuntime => {
  shared ??= ManagedRuntime.make(
    Layer.provideMerge(
      Layer.mergeAll(
        MediaDevices.layerBrowser,
        DevicePreferences.layerLocalStorage
      ),
      runtimeServices({})
    )
  );
  return shared;
};
