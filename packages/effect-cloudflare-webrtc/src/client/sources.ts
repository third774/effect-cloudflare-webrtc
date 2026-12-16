import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { AudioSink as CoreAudioSink } from "../effect/client/AudioSink";
import { DevicePreferences } from "../effect/client/DevicePreferences";
import {
  CameraSource,
  MediaSources,
  MicrophoneSource
} from "../effect/client/DeviceSource";
import { MediaDevices } from "../effect/client/MediaDevices";
import { ScreenShareSource as CoreScreenShareSource } from "../effect/client/ScreenShareSource";
import { forward, runtimeServices, settle, streamOf } from "./internal";
import { Store } from "./Readable";
import { broadcastOutput, type Broadcast } from "../internal/Broadcast";

import type { AudioSinkElement } from "../effect/client/AudioSink";
import type {
  TrackSource as CoreTrackSource,
  TrackTransform as CoreTransform
} from "../effect/client/TrackSource";
import type { DeviceSource as CoreDeviceSource } from "../effect/client/DeviceSource";
import type { SafePermissionState } from "../effect/client/MediaDevices";
import type { ScreenShareTrack as CoreScreenShareTrack } from "../effect/client/ScreenShareSource";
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

export type BroadcastTrack = Broadcast<Readable<MediaStreamTrack | undefined>>;

export interface TrackSource {
  /**
   * The track to push. It is the content track while the source is enabled
   * and the broadcast is started, and the fallback track in all other
   * conditions. It is active only while it has a subscriber. With no
   * subscriber, the value is `undefined`.
   */
  readonly broadcastTrack: BroadcastTrack;
  /**
   * The content track while the source is enabled, also when the broadcast
   * is stopped. It is active only while it has a subscriber.
   */
  readonly localMonitorTrack: Readable<MediaStreamTrack | undefined>;
  /** When false, the content source is not acquired. */
  readonly isEnabled: Readable<boolean>;
  /** True while the content track is in the broadcast track. */
  readonly isBroadcasting: Readable<boolean>;
  enable(): void;
  /** Also stops the broadcast. */
  disable(): void;
  toggleEnabled(): void;
  startBroadcasting(): void;
  stopBroadcasting(): void;
  toggleBroadcasting(): void;
  /** Each error of the content source. An error also disables the source. */
  onError(listener: (error: SourceError) => void): () => void;
  /** Returns a function that removes the transformation. */
  addTransform(transform: TrackTransform): () => void;
}

export interface DeviceSourceOptions {
  /** Send the captured track when acquired. Construction stays idle. Default: false. */
  broadcasting?: boolean;
  constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  transforms?: TrackTransform[];
}

export interface DeviceSource extends Omit<
  TrackSource,
  | "enable"
  | "disable"
  | "toggleEnabled"
  | "isEnabled"
  | "startBroadcasting"
  | "toggleBroadcasting"
> {
  /** Acquire this device if necessary and send its track. */
  startBroadcasting(): Promise<void>;
  /** Turning off keeps the microphone and any active camera previews live. */
  toggleBroadcasting(): Promise<void>;
  /** Request the device and wait for the first usable track. */
  acquire(): Promise<void>;
  /** Release capture, preserving the broadcast preference. */
  release(): Promise<void>;
  readonly isAcquiring: Readable<boolean>;
  readonly isAcquired: Readable<boolean>;
  readonly permissionState: Readable<PermissionState | "unknown">;
  /** The devices of this kind. Use it for a device selector. */
  readonly availableDevices: Readable<ReadonlyArray<MediaDeviceInfo>>;
  /**
   * Show this device in a device selector. It is the device identified by
   * the captured track, or the first candidate if there is no match.
   * It can differ from the saved preference and remains available while
   * idle. An empty device list gives `undefined`.
   */
  readonly activeDevice: Readable<MediaDeviceInfo | undefined>;
  /** The preference is kept in `localStorage`. */
  setPreferredDevice(device: MediaDeviceInfo): void;
  /** Each device that gave a track that is not healthy. */
  onDeviceFailure(listener: (device: MediaDeviceInfo) => void): () => void;
  /** Releases the hardware and all internal resources. */
  dispose(): Promise<void>;
}

export interface ScreenShareTrackOptions {
  constraints?: MediaTrackConstraints;
  /** The broadcast is started at the start. Default: false. */
  broadcasting?: boolean;
}

export interface ScreenShareSourceOptions {
  /** The source is enabled at the start. Default: false. */
  enabled?: boolean;
  /** Keeps the screen share acquired while the broadcast is stopped. */
  keepSourceAlive?: boolean;
  /** `false` asks for no audio. Default: true. */
  audio?: boolean | ScreenShareTrackOptions;
  video?: boolean | ScreenShareTrackOptions;
}

export type ScreenShareTrack = Omit<
  TrackSource,
  "isEnabled" | "enable" | "disable" | "toggleEnabled"
>;

export interface ScreenShareSource {
  readonly audio: ScreenShareTrack;
  readonly video: ScreenShareTrack;
  readonly isEnabled: Readable<boolean>;
  /** True when the audio or the video broadcasts. */
  readonly isBroadcasting: Readable<boolean>;
  enable(): void;
  disable(): void;
  toggleEnabled(): void;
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
  readonly availableDevices: Readable<ReadonlyArray<MediaDeviceInfo>>;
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

  async run(f: (h: Handle) => Effect.Effect<void, unknown>) {
    const h = this.ready ?? (await this.ensure());
    if (this.disposed) throw new Error("Source disposed");
    return this.runtime().runPromise(f(h));
  }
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
  CoreTrackSource<E>,
  | "broadcastTrack"
  | "localMonitorTrack"
  | "isBroadcasting"
  | "stopBroadcasting"
  | "errors"
  | "addTransform"
>;

/** The part of a broadcast track that has no source flag. */
const plainTrack = <Handle, E extends SourceError>(
  lazy: Lazy<Handle>,
  pick: (handle: Handle) => CoreTrack<E>
): Omit<ScreenShareTrack, "startBroadcasting" | "toggleBroadcasting"> => ({
  broadcastTrack: broadcastOutput(
    lazy.track((handle) => pick(handle).broadcastTrack)
  ),
  localMonitorTrack: lazy.track((handle) => pick(handle).localMonitorTrack),
  isBroadcasting: lazy.state(false, (handle) => pick(handle).isBroadcasting),
  stopBroadcasting: () =>
    lazy.command((handle) => pick(handle).stopBroadcasting),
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
  (runtime: () => SourcesRuntime, make: typeof MicrophoneSource.make) =>
  (options: DeviceSourceOptions = {}): DeviceSource => {
    const lazy = new Lazy<CoreDeviceSource>(
      runtime,
      make({
        ...options,
        transforms: options.transforms?.map(toCoreTransform)
      })
    );
    return wrapDevice(lazy, (h) => h, lazy.dispose);
  };
function wrapDevice<H>(
  lazy: Lazy<H>,
  pick: (h: H) => CoreDeviceSource,
  dispose: () => Promise<void>
): DeviceSource {
  const permission = lazy.state<SafePermissionState>(
    "unknown",
    (handle) => pick(handle).permissionState
  );
  return {
    ...plainTrack(lazy, pick),
    startBroadcasting: () => lazy.run((h) => pick(h).startBroadcasting),
    toggleBroadcasting: () => lazy.run((h) => pick(h).toggleBroadcasting),
    isAcquiring: lazy.state(false, (h) => pick(h).isAcquiring),
    isAcquired: lazy.state(false, (h) => pick(h).isAcquired),
    acquire: () => lazy.run((h) => pick(h).acquire),
    release: () => lazy.run((h) => pick(h).release),
    permissionState: permission,
    availableDevices: lazy.state<ReadonlyArray<MediaDeviceInfo>>(
      [],
      (handle) => pick(handle).availableDevices
    ),
    activeDevice: lazy.state<MediaDeviceInfo | undefined>(
      undefined,
      (handle) => pick(handle).activeDevice
    ),
    setPreferredDevice: (device) =>
      lazy.command((handle) => pick(handle).setPreferredDevice(device)),
    onDeviceFailure: (listener) =>
      lazy.listen((handle) => pick(handle).deviceFailures, listener),
    dispose
  };
}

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
    /** Acquire both idle devices in one request or control either device independently. Dispose the pair when finished. */
    createMediaSources: (
      options: {
        microphone?: DeviceSourceOptions;
        camera?: DeviceSourceOptions;
      } = {}
    ) => {
      const convert = (o?: DeviceSourceOptions) => ({
        ...o,
        transforms: o?.transforms?.map(toCoreTransform)
      });
      const lazy = new Lazy(
        runtime,
        MediaSources.make({
          microphone: {
            ...convert(options.microphone),
            fallbackTrack: fallbackTracks.audio
          },
          camera: {
            ...convert(options.camera),
            fallbackTrack: fallbackTracks.video
          }
        })
      );
      return {
        microphone: wrapDevice(
          lazy,
          (h) => h.microphone,
          () => lazy.run((h) => h.microphone.release)
        ),
        camera: wrapDevice(
          lazy,
          (h) => h.camera,
          () => lazy.run((h) => h.camera.release)
        ),
        acquire: () => lazy.run((h) => h.acquire),
        release: () => lazy.run((h) => h.release),
        dispose: lazy.dispose
      };
    },
    /** The microphone: device selection, resilient acquisition, mute. */
    createMicrophoneSource: plainDevice(runtime, (options) =>
      MicrophoneSource.make({ ...options, fallbackTrack: fallbackTracks.audio })
    ),
    /** The camera: device selection, resilient acquisition, on and off. */
    createCameraSource: plainDevice(runtime, (options) =>
      CameraSource.make({ ...options, fallbackTrack: fallbackTracks.video })
    ),

    /** A screen share: an audio and a video track from one browser prompt. */
    createScreenShareSource: (
      options: ScreenShareSourceOptions = {}
    ): ScreenShareSource => {
      const lazy = new Lazy(
        runtime,
        CoreScreenShareSource.make({ ...options, fallbackTracks })
      );
      const track = (
        pick: (handle: CoreScreenShareSource) => CoreScreenShareTrack
      ) => ({
        ...plainTrack(lazy, pick),
        startBroadcasting: () => lazy.command((h) => pick(h).startBroadcasting),
        toggleBroadcasting: () =>
          lazy.command((h) => pick(h).toggleBroadcasting)
      });
      return {
        audio: track((handle) => handle.audio),
        video: track((handle) => handle.video),
        isEnabled: lazy.state(
          options.enabled ?? false,
          (handle) => handle.isEnabled
        ),
        isBroadcasting: lazy.state(false, (handle) => handle.isBroadcasting),
        enable: () => lazy.command((handle) => handle.enable),
        disable: () => lazy.command((handle) => handle.disable),
        toggleEnabled: () => lazy.command((handle) => handle.toggleEnabled),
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
        availableDevices: lazy.state<ReadonlyArray<MediaDeviceInfo>>(
          [],
          (handle) => handle.availableDevices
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
