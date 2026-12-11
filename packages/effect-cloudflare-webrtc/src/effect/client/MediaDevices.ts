import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { MediaAccessError } from "./Errors";
import { identical } from "./internal/identical";

import type * as Scope from "effect/Scope";

export type SafePermissionState = PermissionState | "unknown";

export type PermissionKind = "camera" | "microphone";

/**
 * The browser calls that the media sources use. The default is the real
 * browser. Tests supply a fake.
 */
export interface MediaDevicesBackend {
  readonly enumerateDevices: Effect.Effect<
    ReadonlyArray<MediaDeviceInfo>,
    MediaAccessError
  >;
  /** Each `devicechange` event. */
  readonly deviceChanges: Stream.Stream<unknown>;
  /** Fails when the Permissions API is not available or rejects the name. */
  readonly permissionStatus: (
    name: PermissionKind
  ) => Effect.Effect<PermissionStatus, unknown>;
  readonly getUserMedia: (
    constraints: MediaStreamConstraints
  ) => Effect.Effect<MediaStream, MediaAccessError>;
  readonly getDisplayMedia: (
    options: DisplayMediaStreamOptions
  ) => Effect.Effect<MediaStream, MediaAccessError>;
  /** Each time the page becomes visible. */
  readonly pageVisible: Stream.Stream<unknown>;
  /** Makes a new media stream that contains the tracks. */
  readonly createMediaStream: (
    tracks: ReadonlyArray<MediaStreamTrack>
  ) => MediaStream;
}

export const sameDevice = (a: MediaDeviceInfo, b: MediaDeviceInfo) =>
  a.deviceId === b.deviceId &&
  a.groupId === b.groupId &&
  a.kind === b.kind &&
  a.label === b.label;

/** The two lists have the same devices in the same sequence. */
export const sameDeviceList = (
  a: ReadonlyArray<MediaDeviceInfo>,
  b: ReadonlyArray<MediaDeviceInfo>
) =>
  a.length === b.length &&
  a.every((device, index) => {
    const other = b[index];
    return other !== undefined && sameDevice(device, other);
  });

const stopTracks = (stream: MediaStream) =>
  Effect.sync(() => {
    for (const track of stream.getTracks()) track.stop();
  });

/**
 * The tracks of the media stream are stopped when the scope closes. An
 * interruption does not wait for the browser: if the media stream arrives
 * after the interruption, its tracks are stopped then. This prevents a
 * device that stays on with no user.
 */
const acquireMediaStream = (
  request: Effect.Effect<MediaStream, MediaAccessError>
): Effect.Effect<MediaStream, MediaAccessError, Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkDetach(request);
      const stream = yield* restore(Fiber.join(fiber)).pipe(
        Effect.onInterrupt(() =>
          Fiber.await(fiber).pipe(
            Effect.flatMap((exit) =>
              Exit.isSuccess(exit) ? stopTracks(exit.value) : Effect.void
            ),
            Effect.forkDetach
          )
        )
      );
      yield* Effect.addFinalizer(() => stopTracks(stream));
      return stream;
    })
  );

/** Devices, permissions, and media capture. Tests replace this service. */
export class MediaDevices extends Context.Service<
  MediaDevices,
  {
    /**
     * The device list: at the start, after each device change, and after
     * each permission change. A list that is equal to the last list is not
     * given again. All consumers share one source.
     */
    readonly devices: Stream.Stream<ReadonlyArray<MediaDeviceInfo>>;
    /** The device list now. */
    readonly enumerateDevices: Effect.Effect<
      ReadonlyArray<MediaDeviceInfo>,
      MediaAccessError
    >;
    /** The permission state and its changes. "unknown" if not available. */
    readonly permissionState: (
      name: PermissionKind
    ) => Stream.Stream<SafePermissionState>;
    /** The tracks are stopped when the scope closes. */
    readonly getUserMedia: (
      constraints: MediaStreamConstraints
    ) => Effect.Effect<MediaStream, MediaAccessError, Scope.Scope>;
    /** The tracks are stopped when the scope closes. */
    readonly getDisplayMedia: (
      options: DisplayMediaStreamOptions
    ) => Effect.Effect<MediaStream, MediaAccessError, Scope.Scope>;
    /** Each time the page becomes visible. */
    readonly pageVisible: Stream.Stream<void>;
    /** Makes a new media stream that contains the tracks. */
    readonly createMediaStream: (
      tracks: ReadonlyArray<MediaStreamTrack>
    ) => Effect.Effect<MediaStream>;
  }
>()("effect-cloudflare-webrtc/MediaDevices") {
  static layerBackend = (
    backend: MediaDevicesBackend
  ): Layer.Layer<MediaDevices> => Layer.effect(MediaDevices, make(backend));

  /** Uses `navigator.mediaDevices` and `navigator.permissions`. */
  static layerBrowser: Layer.Layer<MediaDevices> = Layer.effect(
    MediaDevices,
    Effect.suspend(() => make(browserBackend))
  );
}

const make = (backend: MediaDevicesBackend) =>
  Effect.gen(function* () {
    const permissionState = (
      name: PermissionKind
    ): Stream.Stream<SafePermissionState> =>
      Stream.unwrap(
        backend.permissionStatus(name).pipe(
          Effect.map(
            (status): Stream.Stream<SafePermissionState> =>
              Stream.fromEventListener(status, "change").pipe(
                Stream.map(() => status.state),
                Stream.prepend([status.state])
              )
          ),
          Effect.catch(() =>
            Effect.succeed(Stream.make<[SafePermissionState]>("unknown"))
          )
        )
      ).pipe(Stream.changesWith(identical));

    const permissionChanges = (name: PermissionKind) =>
      permissionState(name).pipe(Stream.drop(1));

    const devices = yield* Stream.mergeAll(
      [
        Stream.make(undefined),
        backend.deviceChanges,
        permissionChanges("camera"),
        permissionChanges("microphone")
      ],
      { concurrency: "unbounded" }
    ).pipe(
      Stream.mapEffect(() =>
        backend.enumerateDevices.pipe(
          Effect.map(Option.some),
          Effect.catch((error) =>
            Effect.logWarning("The device list was not read", error).pipe(
              Effect.as(Option.none<ReadonlyArray<MediaDeviceInfo>>())
            )
          )
        )
      ),
      Stream.filter(Option.isSome),
      Stream.map((list) => list.value),
      Stream.changesWith(sameDeviceList),
      Stream.share({ capacity: 16, replay: 1 })
    );

    return MediaDevices.of({
      devices,
      enumerateDevices: backend.enumerateDevices,
      permissionState,
      getUserMedia: (constraints) =>
        acquireMediaStream(backend.getUserMedia(constraints)),
      getDisplayMedia: (options) =>
        acquireMediaStream(backend.getDisplayMedia(options)),
      pageVisible: Stream.map(backend.pageVisible, () => undefined),
      createMediaStream: (tracks) =>
        Effect.sync(() => backend.createMediaStream(tracks))
    });
  });

/** The device list of the `MediaDevices` service. */
export const devices: Stream.Stream<
  ReadonlyArray<MediaDeviceInfo>,
  never,
  MediaDevices
> = Stream.unwrap(
  Effect.gen(function* () {
    const media = yield* MediaDevices;
    return media.devices;
  })
);

const toMediaAccessError =
  (operation: MediaAccessError["operation"]) => (cause: unknown) =>
    new MediaAccessError({
      operation,
      errorName: cause instanceof Error ? cause.name : "UnknownError",
      message: cause instanceof Error ? cause.message : String(cause),
      cause
    });

const browserBackend: MediaDevicesBackend = {
  enumerateDevices: Effect.tryPromise({
    try: () => navigator.mediaDevices.enumerateDevices(),
    catch: toMediaAccessError("enumerateDevices")
  }),
  deviceChanges: Stream.suspend(() =>
    Stream.fromEventListener(navigator.mediaDevices, "devicechange")
  ),
  permissionStatus: (name) =>
    Effect.tryPromise(() => navigator.permissions.query({ name })),
  getUserMedia: (constraints) =>
    Effect.tryPromise({
      try: () => navigator.mediaDevices.getUserMedia(constraints),
      catch: toMediaAccessError("getUserMedia")
    }),
  getDisplayMedia: (options) =>
    Effect.tryPromise({
      try: () => navigator.mediaDevices.getDisplayMedia(options),
      catch: toMediaAccessError("getDisplayMedia")
    }),
  pageVisible: Stream.suspend(() =>
    Stream.fromEventListener(document, "visibilitychange").pipe(
      Stream.filter(() => document.visibilityState === "visible")
    )
  ),
  createMediaStream: (tracks) => new MediaStream([...tracks])
};
