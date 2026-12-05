import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { TrackSource } from "./TrackSource";
import { DevicePreferences } from "./DevicePreferences";
import { blackVideoTrack, inaudibleAudioTrack } from "./FallbackTracks";
import { MediaDevices, sameDeviceList } from "./MediaDevices";
import { resilientTrack } from "./ResilientTrack";
import { matchesDevice, sortByPriority } from "./internal/devicePriority";
import { identical } from "./internal/identical";
import { withMicrotaskScheduler } from "./internal/scheduler";

import type * as Scope from "effect/Scope";
import type { TrackTransform } from "./TrackSource";
import type { SourceError } from "./Errors";
import type { PermissionKind, SafePermissionState } from "./MediaDevices";
import type { Subscribable } from "./Subscribable";
import type { DeviceReference } from "./internal/devicePriority";

export interface DeviceSourceOptions {
  /** The broadcast is started at the start. Default: false. */
  readonly broadcasting?: boolean;
  /**
   * Keeps the device acquired while the broadcast is stopped. Default: true
   * for the microphone (the unmute is immediate), false for the camera (the
   * camera light goes off).
   */
  readonly keepSourceAlive?: boolean;
  /** The source is enabled at the start. Default: true. */
  readonly enabled?: boolean;
  readonly constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  readonly transforms?: ReadonlyArray<TrackTransform>;
  /**
   * The track that is sent while there is no content. Default: an inaudible
   * audio track for the microphone, a black video track for the camera.
   */
  readonly fallbackTrack?: Stream.Stream<MediaStreamTrack>;
}

export interface DeviceSource extends TrackSource<SourceError> {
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
  readonly preferred: DeviceReference | undefined;
  readonly deprioritized: ReadonlyArray<DeviceReference>;
  readonly activeDeviceId: Option.Option<string>;
  readonly permission: SafePermissionState;
}

const priority = (state: DeviceState) =>
  sortByPriority(
    Option.getOrElse(state.devices, () => []),
    state.preferred,
    state.deprioritized
  );

const makeDevice =
  (defaults: {
    readonly kind: "audioinput" | "videoinput";
    readonly permission: PermissionKind;
    readonly fallbackTrack: Stream.Stream<MediaStreamTrack>;
    readonly keepSourceAlive: boolean;
  }) =>
  (
    options: DeviceSourceOptions = {}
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
        preferred: yield* preferences.preferred(kind).get,
        deprioritized: yield* preferences.deprioritized(kind).get,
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
      yield* follow(
        preferences.preferred(kind).changes,
        (current, preferred) => ({ ...current, preferred })
      );
      yield* follow(
        preferences.deprioritized(kind).changes,
        (current, deprioritized) => ({ ...current, deprioritized })
      );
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
        onDeviceFailure: (device) =>
          preferences
            .deprioritize(device)
            .pipe(Effect.andThen(PubSub.publish(failures, device))),
        onUnconstrainedDeviceSelection: (device) =>
          Effect.gen(function* () {
            const current = yield* SubscriptionRef.get(state);
            // The browser can select a device that failed. The user did not
            // select it, so it stays deprioritized.
            if (
              current.deprioritized.some((item) => matchesDevice(item, device))
            ) {
              return;
            }
            yield* preferences.setPreferred(device);
          })
      }).pipe(
        Stream.tap((track) =>
          setActiveDeviceId(Option.fromNullishOr(track.getSettings().deviceId))
        ),
        Stream.ensuring(setActiveDeviceId(Option.none())),
        Stream.provideService(MediaDevices, media)
      );

      const broadcast = yield* TrackSource.make({
        contentTrack,
        fallbackTrack: options.fallbackTrack ?? defaults.fallbackTrack,
        broadcasting: options.broadcasting,
        keepSourceAlive: options.keepSourceAlive ?? defaults.keepSourceAlive,
        enabled: options.enabled,
        transforms: options.transforms
      });

      return {
        ...broadcast,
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
        setPreferredDevice: preferences.setPreferred,
        deviceFailures: Stream.fromPubSub(failures)
      };
    });

/** The microphone: device selection, resilient acquisition, mute. */
export const MicrophoneSource = {
  make: makeDevice({
    kind: "audioinput",
    permission: "microphone",
    fallbackTrack: inaudibleAudioTrack,
    keepSourceAlive: true
  })
};

/** The camera: device selection, resilient acquisition, video on and off. */
export const CameraSource = {
  make: makeDevice({
    kind: "videoinput",
    permission: "camera",
    fallbackTrack: blackVideoTrack,
    keepSourceAlive: false
  })
};
