import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { DevicesExhausted } from "./Errors";
import { MediaDevices, sameDevice, sameDeviceList } from "./MediaDevices";

import type { SourceError } from "./Errors";

export interface ResilientTrackOptions {
  readonly kind: "audioinput" | "videoinput";
  /**
   * The devices in the sequence in which they are tried. Default: the
   * device list of the browser.
   */
  readonly devicePriority?: Stream.Stream<ReadonlyArray<MediaDeviceInfo>>;
  /**
   * `deviceId` and `groupId` are not permitted, because each device is
   * tried until one gives a healthy track.
   */
  readonly constraints?: Omit<MediaTrackConstraints, "deviceId" | "groupId">;
  readonly priorityReason?: (device: MediaDeviceInfo) => Effect.Effect<string>;
  readonly onStableDevice?: (device: MediaDeviceInfo) => Effect.Effect<void>;
  /** Called for each device that gives a track that is not healthy. */
  readonly onDeviceFailure?: (device: MediaDeviceInfo) => Effect.Effect<void>;
  /**
   * Called with the device that the browser selected, when the
   * request had no device. This occurs before the permission is given.
   */
  readonly onUnconstrainedDeviceSelection?: (
    device: MediaDeviceInfo
  ) => Effect.Effect<void>;
}

/** A track is healthy when it is live and not muted. */
export const trackIsHealthy = (track: MediaStreamTrack) =>
  !track.muted && track.readyState === "live";

// Device changes come in groups, for example one for the microphone and one
// for the speaker of a headset.
const listChangeDelay = Duration.millis(50);

// A track that stays in use for at least this long resets the count of the
// reacquisitions of its device.
const reacquisitionResetMillis = 10_000;

// After this many reacquisitions in a row, the device is treated as failed.
const maxReacquisitions = 3;

type Outcome =
  /** Try the next device of the list. */
  | "next"
  /** Acquire the same device again. */
  | "again"
  /** Start again from the top of the list. */
  | "restart";

interface AttemptResult {
  readonly outcome: Outcome;
  /** How long the track of the device stayed in use. 0 when there was none. */
  readonly usedMillis: number;
}

/**
 * A track from the first device of the list that gives a healthy track.
 *
 * - A device that is not found, is in use, or gives a track that is not
 *   healthy is skipped.
 * - When the track ends, the next device is tried.
 * - When the track becomes muted, or is not healthy when the page becomes
 *   visible, the same device is acquired again. After three reacquisitions
 *   in a row, the device is treated as failed.
 * - When the list changes and its first device is not the active device,
 *   the devices are tried again from the top.
 *
 * The stream fails with `DevicesExhausted` when no device is left, and with
 * `MediaAccessError` for all other browser errors, for example
 * `NotAllowedError`.
 *
 * The stream is not shared. Each run acquires a device.
 */
export const resilientTrack = (
  options: ResilientTrackOptions
): Stream.Stream<MediaStreamTrack, SourceError, MediaDevices> =>
  Stream.callback<MediaStreamTrack, SourceError, MediaDevices>((queue) =>
    Effect.gen(function* () {
      const media = yield* MediaDevices;
      const { kind, constraints = {} } = options;

      const priority = yield* SubscriptionRef.make(
        Option.none<ReadonlyArray<MediaDeviceInfo>>()
      );
      yield* (options.devicePriority ?? media.devices).pipe(
        Stream.map((list) => list.filter((device) => device.kind === kind)),
        Stream.changesWith(sameDeviceList),
        Stream.runForEach((list) =>
          SubscriptionRef.set(priority, Option.some(list))
        ),
        Effect.forkScoped
      );
      const lists = SubscriptionRef.changes(priority).pipe(
        Stream.filter(Option.isSome),
        Stream.map((list) => list.value)
      );
      const currentList = Stream.runHead(lists).pipe(
        Effect.map(Option.getOrElse((): ReadonlyArray<MediaDeviceInfo> => []))
      );

      const request = (device: MediaDeviceInfo): MediaStreamConstraints => {
        const track: MediaTrackConstraints = {
          ...constraints,
          ...(device.deviceId === ""
            ? {}
            : { deviceId: { exact: device.deviceId } }),
          ...(device.groupId === ""
            ? {}
            : { groupId: { exact: device.groupId } })
        };
        return kind === "videoinput" ? { video: track } : { audio: track };
      };

      /** The device that the browser used for a request with no device. */
      const reportSelection = (track: MediaStreamTrack) =>
        Effect.gen(function* () {
          const report = options.onUnconstrainedDeviceSelection;
          if (report === undefined) return;
          const settings = track.getSettings();
          const all = yield* media.enumerateDevices.pipe(
            Effect.catch(() => Effect.succeed([]))
          );
          const selected = all.find(
            (device) =>
              device.kind === kind &&
              device.deviceId !== "" &&
              device.deviceId === settings.deviceId &&
              (settings.groupId === undefined ||
                device.groupId === settings.groupId)
          );
          if (selected !== undefined) yield* report(selected);
        });

      const attempt = (
        device: MediaDeviceInfo,
        usedList: ReadonlyArray<MediaDeviceInfo>
      ): Effect.Effect<AttemptResult, SourceError> =>
        Effect.gen(function* () {
          if (options.priorityReason)
            yield* Effect.annotateCurrentSpan(
              "device.priority.reason",
              yield* options.priorityReason(device)
            );
          yield* Effect.logDebug(`Requesting the device "${device.label}"`);
          const capture = media.getUserMedia(request(device)).pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (error) =>
                error.errorName === "NotFoundError" ||
                // The device is in use. This is frequent on Windows.
                error.errorName === "NotReadableError",
              () => Effect.succeed(Option.none<MediaStream>())
            )
          );
          // A device-specific prompt can outlive the selection. Interrupt its
          // waiter so MediaDevices disposes of any late stream. An unconstrained
          // prompt may itself reveal the device list and the user's choice.
          const changed = lists.pipe(
            Stream.filter(
              (list) => list[0]?.deviceId !== usedList[0]?.deviceId
            ),
            Stream.runHead,
            Effect.as("restart" as const)
          );
          const stream = yield* device.deviceId === ""
            ? capture
            : Effect.raceFirst(capture, changed);
          if (stream === "restart")
            return {
              outcome: "restart",
              usedMillis: 0
            } satisfies AttemptResult;
          if (Option.isNone(stream)) {
            yield* Effect.logDebug(
              `The device "${device.label}" is not available`
            );
            return { outcome: "next", usedMillis: 0 } satisfies AttemptResult;
          }
          yield* Effect.logDebug(`The device "${device.label}" gave a track`);
          const [track] =
            kind === "videoinput"
              ? stream.value.getVideoTracks()
              : stream.value.getAudioTracks();
          if (track === undefined)
            return { outcome: "next", usedMillis: 0 } satisfies AttemptResult;
          if (!trackIsHealthy(track)) {
            yield* Effect.logDebug(
              `The track of the device "${device.label}" is not healthy`
            );
            if (options.onDeviceFailure !== undefined) {
              yield* options.onDeviceFailure(device);
            }
            return { outcome: "next", usedMillis: 0 } satisfies AttemptResult;
          }
          if (device.deviceId === "" && device.groupId === "") {
            yield* reportSelection(track);
          }
          // The listeners are added before the track is given, so that no
          // event of the track is lost.
          const trackEvents = yield* Queue.unbounded<Outcome>();
          const listen = (type: string, outcome: Outcome) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const listener = () => {
                  Queue.offerUnsafe(trackEvents, outcome);
                };
                track.addEventListener(type, listener);
                return listener;
              }),
              (listener) =>
                Effect.sync(() => track.removeEventListener(type, listener))
            );
          yield* listen("ended", "next");
          yield* listen("mute", "again");
          yield* Queue.offer(queue, track);
          if (options.onStableDevice) {
            const stable = options.onStableDevice;
            yield* Effect.sleep("1 minute").pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  trackIsHealthy(track) ? stable(device) : Effect.void
                )
              ),
              Effect.forkScoped
            );
          }
          const startedAt = yield* Clock.currentTimeMillis;

          const activeDeviceId =
            track.getSettings().deviceId ?? device.deviceId;
          const notHealthy = media.pageVisible.pipe(
            Stream.filter(() => !trackIsHealthy(track)),
            Stream.map((): Outcome => "again")
          );
          const listChanged = lists.pipe(
            Stream.debounce(listChangeDelay),
            Stream.filter(
              (list) =>
                !sameDeviceList(list, usedList) &&
                !(list[0]?.deviceId === activeDeviceId && trackIsHealthy(track))
            ),
            Stream.map((): Outcome => "restart")
          );
          const outcome = yield* Stream.mergeAll(
            [Stream.fromQueue(trackEvents), notHealthy, listChanged],
            { concurrency: "unbounded" }
          ).pipe(Stream.runHead);
          const endedAt = yield* Clock.currentTimeMillis;
          return {
            outcome: Option.getOrElse(outcome, (): Outcome => "next"),
            usedMillis: endedAt - startedAt
          } satisfies AttemptResult;
        }).pipe(
          Effect.annotateLogs({ kind, deviceId: device.deviceId }),
          Effect.scoped,
          Effect.withSpan("realtime.acquire", {
            attributes: { kind, deviceId: device.deviceId }
          })
        );

      let tried: ReadonlyArray<MediaDeviceInfo> = [];
      while (true) {
        const list = yield* currentList;
        const device = list.find(
          (candidate) => !tried.some((item) => sameDevice(item, candidate))
        );
        if (device === undefined) return yield* new DevicesExhausted({ kind });
        let result = yield* attempt(device, list);
        let againCount = 0;
        while (result.outcome === "again") {
          // A track that was in use for a long time does not count.
          if (result.usedMillis >= reacquisitionResetMillis) againCount = 0;
          againCount += 1;
          if (againCount >= maxReacquisitions) {
            yield* Effect.logDebug(
              `The device "${device.label}" mutes again and again`
            );
            if (options.onDeviceFailure !== undefined) {
              yield* options.onDeviceFailure(device);
            }
            result = { outcome: "next", usedMillis: 0 };
            break;
          }
          result = yield* attempt(device, list);
        }
        tried = result.outcome === "restart" ? [] : [...tried, device];
      }
    })
  );
