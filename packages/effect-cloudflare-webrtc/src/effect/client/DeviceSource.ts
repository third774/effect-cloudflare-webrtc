import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import type { TransformFailed } from "./Errors";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  initialTrackModel,
  makeTrackSource,
  type SourceModel,
  type TrackSource
} from "./TrackSource";
import { DevicePreferences, type DeviceRanking } from "./DevicePreferences";
import { blackVideoTrack, inaudibleAudioTrack } from "./FallbackTracks";
import { MediaDevices, sameDeviceList } from "./MediaDevices";
import { resilientTrack } from "./ResilientTrack";
import { rankDevices, resolveDevice } from "./internal/devicePriority";
import { identical } from "./internal/identical";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { TrackTransform } from "./TrackSource";
import type { SourceError } from "./Errors";
import type { PermissionKind, SafePermissionState } from "./MediaDevices";
import type { Subscribable } from "./Subscribable";
import type { DeviceReference } from "./internal/devicePriority";

export interface DeviceSourceOptions {
  /** Whether to broadcast when acquired. Default: false. */
  readonly broadcasting?: boolean;

  readonly constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  readonly transforms?: ReadonlyArray<TrackTransform>;
  /**
   * The track that is sent while there is no content. Default: an inaudible
   * audio track for the microphone, a black video track for the camera.
   */
  readonly fallbackTrack?: Stream.Stream<MediaStreamTrack>;
}

export interface DeviceSource extends Omit<
  TrackSource<SourceError>,
  | "enable"
  | "disable"
  | "toggleEnabled"
  | "isEnabled"
  | "startBroadcasting"
  | "toggleBroadcasting"
> {
  /** Acquire this device if necessary and send its track. */
  readonly startBroadcasting: Effect.Effect<
    void,
    SourceError | TransformFailed
  >;
  /** Turning off keeps the microphone and any active camera previews live. */
  readonly toggleBroadcasting: Effect.Effect<
    void,
    SourceError | TransformFailed
  >;
  /** Wait for capture without changing the broadcast preference. */
  readonly acquire: Effect.Effect<void, SourceError | TransformFailed>;
  /** Release capture and preserve the broadcast preference. */
  readonly release: Effect.Effect<void>;
  /** Waiting for the first usable track. */
  readonly isAcquiring: Subscribable<boolean>;
  /** Capture has produced a usable track, even if muted. */
  readonly isAcquired: Subscribable<boolean>;
  readonly permissionState: Subscribable<SafePermissionState>;
  /** The devices of this kind. Use it for a device selector. */
  readonly availableDevices: Subscribable<ReadonlyArray<MediaDeviceInfo>>;
  /**
   * Show this device in a device selector. It is the device identified by
   * the captured track, or the first candidate if there is no match.
   * It can differ from the saved preference and remains available while
   * idle. An empty device list gives `undefined`.
   */
  readonly activeDevice: Subscribable<MediaDeviceInfo | undefined>;
  /**
   * The preference is kept by `DevicePreferences`. When the preferred
   * device is not available, the other devices are tried. When it becomes
   * available, it is used.
   */
  readonly setPreferredDevice: (device: MediaDeviceInfo) => Effect.Effect<void>;
  /** Each device that gave a track that is not healthy. */
  readonly deviceFailures: Stream.Stream<MediaDeviceInfo>;
}

interface DeviceState {
  readonly devices: Option.Option<ReadonlyArray<MediaDeviceInfo>>;
  readonly ranking: DeviceRanking;
  readonly automatic?: DeviceReference | undefined;
  readonly acquiredAt: number;
  readonly activeDeviceId: Option.Option<string>;
  readonly permission: SafePermissionState;
}

const devicesOf = (state: DeviceState) =>
  Option.getOrElse(state.devices, () => []);
const ranked = (state: DeviceState) =>
  rankDevices(
    devicesOf(state),
    state.ranking.choices,
    state.ranking.deprioritized.filter((f) => f.retryAt > state.acquiredAt),
    state.automatic
  );
const priority = (state: DeviceState) =>
  ranked(state).map((item) => item.device);

const makeDevice =
  (defaults: {
    readonly kind: "audioinput" | "videoinput";
    readonly permission: PermissionKind;
    readonly fallbackTrack: Stream.Stream<MediaStreamTrack>;
  }) =>
  (
    options: DeviceSourceOptions = {},
    initial?: (
      constraints: MediaStreamConstraints
    ) => Effect.Effect<MediaStream> | undefined
  ): Effect.Effect<
    DeviceSource,
    never,
    Scope.Scope | MediaDevices | DevicePreferences
  > =>
    Effect.gen(function* () {
      const { kind } = defaults;
      const media = yield* MediaDevices;
      const preferences = yield* DevicePreferences;
      const state = yield* SubscriptionRef.make<DeviceState>({
        devices: Option.none(),
        ranking: yield* preferences.ranking(kind).get,
        acquiredAt: yield* Clock.currentTimeMillis,
        activeDeviceId: Option.none(),
        permission: "unknown"
      });
      const failures = yield* PubSub.unbounded<MediaDeviceInfo>();

      const follow = <A>(
        stream: Stream.Stream<A>,
        set: (state: DeviceState, value: A) => DeviceState
      ) =>
        stream.pipe(
          Stream.runForEach((value) =>
            SubscriptionRef.update(state, (current) => set(current, value))
          ),
          withMicrotaskScheduler,
          Effect.forkScoped
        );
      yield* follow(
        media.devices.pipe(
          Stream.map((list) => list.filter((device) => device.kind === kind)),
          Stream.changesWith(sameDeviceList)
        ),
        (current, devices) => ({ ...current, devices: Option.some(devices) })
      );
      yield* follow(preferences.ranking(kind).changes, (current, ranking) => ({
        ...current,
        ranking
      }));
      yield* follow(
        media.permissionState(defaults.permission),
        (current, permission) => ({ ...current, permission })
      );

      const derived = <A>(f: (state: DeviceState) => A): Subscribable<A> => ({
        get: Effect.map(SubscriptionRef.get(state), f),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.map(f),
          Stream.changesWith(identical)
        )
      });
      const setActiveDeviceId = (activeDeviceId: Option.Option<string>) =>
        SubscriptionRef.update(state, (current) => ({
          ...current,
          // Remember the last working input locally when capture ends.
          automatic: Option.isNone(activeDeviceId)
            ? (devicesOf(current).find(
                (d) =>
                  d.deviceId === Option.getOrUndefined(current.activeDeviceId)
              ) ?? current.automatic)
            : current.automatic,
          activeDeviceId
        }));

      const contentTrack = resilientTrack({
        kind,
        constraints: options.constraints,
        // The first list is the real list of the browser, not an empty list.
        devicePriority: SubscriptionRef.changes(state).pipe(
          Stream.filter((current) => Option.isSome(current.devices)),
          Stream.map(priority),
          Stream.changesWith(sameDeviceList)
        ),
        priorityReason: (device) =>
          Effect.map(
            SubscriptionRef.get(state),
            (current) =>
              ranked(current).find(
                (item) => item.device.deviceId === device.deviceId
              )?.reason ?? "unknown"
          ),
        onDeviceFailure: (device) =>
          Effect.flatMap(SubscriptionRef.get(state), (current) =>
            preferences.deprioritize(device, devicesOf(current))
          ).pipe(Effect.andThen(PubSub.publish(failures, device))),
        onStableDevice: (device) =>
          Effect.flatMap(SubscriptionRef.get(state), (current) => {
            const devices = devicesOf(current);
            return current.ranking.deprioritized.some(
              (f) => resolveDevice(devices, f)?.deviceId === device.deviceId
            )
              ? preferences.recovered(device, devices)
              : Effect.void;
          }),
        onUnconstrainedDeviceSelection: (automatic) =>
          SubscriptionRef.update(state, (current) => ({
            ...current,
            automatic
          }))
      }).pipe(
        Stream.tap((track) =>
          setActiveDeviceId(Option.fromNullishOr(track.getSettings().deviceId))
        ),
        Stream.ensuring(setActiveDeviceId(Option.none())),
        Stream.provideService(MediaDevices, {
          ...media,
          getUserMedia: (constraints) =>
            Effect.suspend(() => {
              const first = initial?.(constraints);
              if (!first) return media.getUserMedia(constraints);
              return Effect.flatMap(first, (stream) => {
                return Effect.acquireRelease(
                  Effect.gen(function* () {
                    const track = (
                      kind === "audioinput"
                        ? stream.getAudioTracks()
                        : stream.getVideoTracks()
                    )[0];
                    if (!track) return yield* media.createMediaStream([]);
                    // Transfer ownership from the joint scope to this device scope.
                    const single = yield* media.createMediaStream([track]);
                    stream.removeTrack(track);
                    return single;
                  }),
                  (single) =>
                    Effect.sync(() =>
                      single.getTracks().forEach((track) => track.stop())
                    )
                );
              });
            })
        })
      );

      let pending:
        | Deferred.Deferred<void, SourceError | TransformFailed>
        | undefined;
      let previewAuthorized = false;
      const prepareCapture = Effect.suspend(() => {
        if (pending) return Effect.succeed(pending);
        const waiter = (pending = Deferred.makeUnsafe<
          void,
          SourceError | TransformFailed
        >());
        return Effect.flatMap(Clock.currentTimeMillis, (acquiredAt) =>
          SubscriptionRef.update(state, (current) =>
            Option.isSome(current.activeDeviceId)
              ? current
              : { ...current, acquiredAt }
          )
        ).pipe(Effect.as(waiter));
      });
      // The monitor subscription must not wait for capture. Its finalizer
      // can then cancel a pending request when the preview closes.
      const resumePreview = Effect.gen(function* () {
        if (
          !previewAuthorized ||
          (yield* SubscriptionRef.get(state)).permission !== "granted"
        ) {
          return false;
        }
        yield* prepareCapture;
        return true;
      });
      const clearAcquisition = Effect.suspend(() => {
        const waiter = pending;
        pending = undefined;
        return waiter ? Effect.asVoid(Deferred.interrupt(waiter)) : Effect.void;
      });
      yield* Effect.addFinalizer(() => clearAcquisition);
      const model = yield* SubscriptionRef.make<SourceModel>({
        enabled: false,
        tracks: [initialTrackModel(options)]
      });
      const broadcast = yield* makeTrackSource(
        {
          contentTrack,
          fallbackTrack: options.fallbackTrack ?? defaults.fallbackTrack,

          explicit: {
            ...(kind === "videoinput"
              ? { onIdle: clearAcquisition, resumePreview }
              : {}),
            ready: Effect.suspend(() => {
              if (!pending) return Effect.void;
              previewAuthorized = true;
              return Deferred.succeed(pending, undefined).pipe(Effect.asVoid);
            }),
            failed: (error) =>
              Effect.suspend(() => {
                previewAuthorized = false;
                const waiter = pending;
                pending = undefined;
                return waiter
                  ? Deferred.fail(waiter, error).pipe(Effect.asVoid)
                  : Effect.void;
              })
          }
        },
        model,
        0
      );

      const captureState = (ready: boolean): Subscribable<boolean> => {
        const read = (state: SourceModel) =>
          state.enabled &&
          Option.isSome(state.tracks[0]?.content ?? Option.none()) === ready;
        return {
          get: Effect.map(SubscriptionRef.get(model), read),
          changes: SubscriptionRef.changes(model).pipe(
            Stream.map(read),
            Stream.changesWith(identical)
          )
        };
      };
      const acquire = Effect.suspend(() => {
        if (pending) return Deferred.await(pending);
        return Effect.flatMap(prepareCapture, (waiter) =>
          Effect.andThen(broadcast.enable, Deferred.await(waiter))
        );
      });
      const startBroadcasting = Effect.andThen(
        broadcast.startBroadcasting,
        acquire
      );
      const release = Effect.uninterruptible(
        Effect.gen(function* () {
          previewAuthorized = false;
          yield* broadcast.disable;
          yield* clearAcquisition;
        })
      );
      const stopBroadcasting = broadcast.stopBroadcasting;
      // A stopped source may retain its broadcast preference. A running
      // source can be unmuted even when nobody subscribes to its output.
      const toggleBroadcasting = Effect.flatMap(
        SubscriptionRef.get(model),
        (current) =>
          current.enabled && current.tracks[0]?.shouldBroadcast
            ? stopBroadcasting
            : startBroadcasting
      );
      return {
        broadcastTrack: broadcast.broadcastTrack,
        localMonitorTrack: broadcast.localMonitorTrack,
        isBroadcasting: broadcast.isBroadcasting,
        startBroadcasting,
        stopBroadcasting,
        toggleBroadcasting,
        errors: broadcast.errors,
        addTransform: broadcast.addTransform,
        isAcquired: captureState(true),
        isAcquiring: captureState(false),
        acquire,
        release,
        permissionState: derived((current) => current.permission),
        availableDevices: {
          get: Effect.map(SubscriptionRef.get(state), (current) =>
            Option.getOrElse(current.devices, () => [])
          ),
          changes: SubscriptionRef.changes(state).pipe(
            Stream.map((current) =>
              Option.getOrElse(current.devices, () => [])
            ),
            Stream.changesWith(sameDeviceList)
          )
        },
        activeDevice: derived((current) => {
          const list = priority(current);
          const activeId = Option.getOrUndefined(current.activeDeviceId);
          return list.find((device) => device.deviceId === activeId) ?? list[0];
        }),
        setPreferredDevice: (device) =>
          Effect.flatMap(SubscriptionRef.get(state), (current) =>
            preferences.setPreferred(device, devicesOf(current))
          ),
        deviceFailures: Stream.fromPubSub(failures)
      };
    });

const makeMicrophone = makeDevice({
  kind: "audioinput",
  permission: "microphone",
  fallbackTrack: inaudibleAudioTrack
});
const makeCamera = makeDevice({
  kind: "videoinput",
  permission: "camera",
  fallbackTrack: blackVideoTrack
});
export const MicrophoneSource = {
  make: (options?: DeviceSourceOptions) => makeMicrophone(options)
};
export const CameraSource = {
  make: (options?: DeviceSourceOptions) => makeCamera(options)
};

// Each resilient source supplies its own selected device and constraints.
// Only the first acquisition participates. Recovery remains independent.
const jointRequest = () => {
  const audio = Deferred.makeUnsafe<MediaStreamConstraints>();
  const video = Deferred.makeUnsafe<MediaStreamConstraints>();
  const result = Deferred.makeUnsafe<MediaStream>();
  const request =
    (slot: typeof audio) => (constraints: MediaStreamConstraints) =>
      Effect.andThen(
        Deferred.succeed(slot, constraints),
        Deferred.await(result)
      );
  return {
    audio: request(audio),
    video: request(video),
    capture: Effect.gen(function* () {
      const devices = yield* MediaDevices;
      const stream = yield* devices.getUserMedia({
        ...(yield* Deferred.await(audio)),
        ...(yield* Deferred.await(video))
      });
      yield* Deferred.succeed(result, stream);
    })
  };
};
/** Acquire both idle devices in one request or control either device independently. */
export const MediaSources = {
  make: (
    options: {
      microphone?: DeviceSourceOptions;
      camera?: DeviceSourceOptions;
    } = {}
  ) =>
    Effect.gen(function* () {
      const devices = yield* MediaDevices;
      let audio: ReturnType<typeof jointRequest>["audio"] | undefined;
      let video: typeof audio;
      const microphone = yield* makeMicrophone(options.microphone, (c) => {
        const request = audio;
        audio = undefined;
        return request?.(c);
      });
      const camera = yield* makeCamera(options.camera, (c) => {
        const request = video;
        video = undefined;
        return request?.(c);
      });
      const release = Effect.andThen(microphone.release, camera.release);
      const acquireBoth = Effect.scoped(
        Effect.gen(function* () {
          if (
            (yield* microphone.isAcquiring.get) ||
            (yield* camera.isAcquiring.get) ||
            (yield* microphone.isAcquired.get) ||
            (yield* camera.isAcquired.get)
          ) {
            yield* microphone.acquire;
            yield* camera.acquire;
            return;
          }
          const joint = jointRequest();
          audio = joint.audio;
          video = joint.video;
          yield* Effect.all(
            [
              microphone.acquire,
              camera.acquire,
              joint.capture.pipe(Effect.provideService(MediaDevices, devices))
            ],
            { concurrency: "unbounded", discard: true }
          ).pipe(
            Effect.onExit((exit) => {
              audio = video = undefined;
              return exit._tag === "Failure" ? release : Effect.void;
            })
          );
        })
      );
      let running:
        | Deferred.Deferred<void, SourceError | TransformFailed>
        | undefined;
      const acquire = Effect.suspend(() => {
        if (running) return Deferred.await(running);
        const waiter = (running = Deferred.makeUnsafe<
          void,
          SourceError | TransformFailed
        >());
        return acquireBoth.pipe(
          Effect.onExit((exit) => {
            running = undefined;
            return Deferred.done(waiter, exit);
          })
        );
      });
      return { microphone, camera, acquire, release };
    })
};
