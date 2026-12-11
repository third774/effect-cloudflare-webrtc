// A fake of the browser calls for devices, permissions, and capture.
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { MediaAccessError } from "../../effect/client/Errors";
import { MediaDevices } from "../../effect/client/MediaDevices";
import { FakeMediaStreamTrack } from "./FakeWebRtc";

import type * as Layer from "effect/Layer";
import type {
  MediaDevicesBackend,
  PermissionKind
} from "../../effect/client/MediaDevices";

const notImplemented = (name: string): never => {
  throw new Error(`FakeMedia: ${name} is not implemented`);
};

let nextStreamId = 0;

export class FakeMediaStream extends EventTarget implements MediaStream {
  readonly id = `stream-${nextStreamId++}`;
  onaddtrack: MediaStream["onaddtrack"] = null;
  onremovetrack: MediaStream["onremovetrack"] = null;
  private tracks: MediaStreamTrack[];

  constructor(source: MediaStream | ReadonlyArray<MediaStreamTrack> = []) {
    super();
    this.tracks = "getTracks" in source ? source.getTracks() : [...source];
  }

  get active(): boolean {
    return this.tracks.some((track) => track.readyState === "live");
  }
  addTrack(track: MediaStreamTrack): void {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
  removeTrack(track: MediaStreamTrack): void {
    this.tracks = this.tracks.filter((item) => item !== track);
  }
  getTracks(): MediaStreamTrack[] {
    return [...this.tracks];
  }
  getAudioTracks(): MediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks(): MediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === "video");
  }
  getTrackById(id: string): MediaStreamTrack | null {
    return this.tracks.find((track) => track.id === id) ?? null;
  }
  clone(): MediaStream {
    return notImplemented("MediaStream.clone");
  }
}

export class FakePermissionStatus
  extends EventTarget
  implements PermissionStatus
{
  onchange: PermissionStatus["onchange"] = null;
  state: PermissionState = "prompt";

  constructor(readonly name: string) {
    super();
  }

  set(state: PermissionState): void {
    this.state = state;
    this.dispatchEvent(new Event("change"));
  }
}

let nextDeviceId = 0;

export function makeDevice(
  kind: MediaDeviceKind,
  label: string,
  id?: string
): MediaDeviceInfo {
  nextDeviceId += 1;
  const deviceId = id ?? `device-${nextDeviceId}`;
  const device = { deviceId, groupId: `group-${deviceId}`, kind, label };
  return { ...device, toJSON: () => device };
}

function exactValue(constraint: ConstrainDOMString | undefined) {
  if (
    typeof constraint === "object" &&
    !Array.isArray(constraint) &&
    typeof constraint.exact === "string"
  ) {
    return constraint.exact;
  }
  return undefined;
}

const mediaError = (
  operation: "getUserMedia" | "getDisplayMedia",
  errorName: string
) =>
  new MediaAccessError({
    operation,
    errorName,
    message: errorName,
    cause: undefined
  });

export class FakeMediaBackend {
  /** The list that `enumerateDevices` gives. Use `setDevices` to change it. */
  devices: ReadonlyArray<MediaDeviceInfo> = [];
  enumerateCalls = 0;
  /** When true, `enumerateDevices` rejects. */
  enumerateFails = false;
  /** When false, the Permissions API is not available. */
  permissionsAvailable = true;
  readonly permissions = {
    camera: new FakePermissionStatus("camera"),
    microphone: new FakePermissionStatus("microphone")
  };
  readonly userMediaCalls: MediaStreamConstraints[] = [];
  readonly displayMediaCalls: DisplayMediaStreamOptions[] = [];
  /** Each track that a capture call made. */
  readonly tracks: FakeMediaStreamTrack[] = [];
  /** The device that an unconstrained request gives. Default: the first. */
  unconstrainedChoice: MediaDeviceInfo | undefined;
  /** The result of the next `getDisplayMedia` calls. */
  display: {
    readonly audio: boolean;
    readonly errorName?: string;
  } = { audio: true };

  private readonly events = new EventTarget();
  private readonly failures = new Map<string, string>();
  private readonly muted = new Set<string>();
  private held: Array<() => void> | undefined;

  setDevices(devices: ReadonlyArray<MediaDeviceInfo>): void {
    this.devices = devices;
    this.events.dispatchEvent(new Event("devicechange"));
  }
  /** Sends a `devicechange` event with no change of the list. */
  deviceChange(): void {
    this.events.dispatchEvent(new Event("devicechange"));
  }
  pageBecomesVisible(): void {
    this.events.dispatchEvent(new Event("visible"));
  }
  /** `getUserMedia` for this device rejects with an error of this name. */
  fail(device: MediaDeviceInfo, errorName: string): void {
    this.failures.set(device.deviceId, errorName);
  }
  /** `getUserMedia` for this device gives a muted track. */
  unhealthy(device: MediaDeviceInfo): void {
    this.muted.add(device.deviceId);
  }
  /** `getUserMedia` for this device works again. */
  repair(device: MediaDeviceInfo): void {
    this.failures.delete(device.deviceId);
    this.muted.delete(device.deviceId);
  }
  /** Capture calls do not complete until `release` is called. */
  hold(): void {
    this.held = [];
  }
  release(): void {
    const held = this.held ?? [];
    this.held = undefined;
    for (const resume of held) resume();
  }
  /** The tracks that are not stopped and not ended. */
  liveTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((track) => track.readyState === "live");
  }
  lastTrack(): FakeMediaStreamTrack {
    const track = this.tracks.at(-1);
    if (track === undefined) throw new Error("No track was made");
    return track;
  }

  private wait(): Effect.Effect<void> {
    return Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          if (this.held === undefined) resolve();
          else this.held.push(resolve);
        })
    );
  }

  private makeTrack(
    kind: "audio" | "video",
    device: MediaDeviceInfo | undefined
  ): FakeMediaStreamTrack {
    const track = new FakeMediaStreamTrack(kind, device?.label ?? kind);
    if (device !== undefined) {
      track.settings = { deviceId: device.deviceId, groupId: device.groupId };
      track.muted = this.muted.has(device.deviceId);
    }
    this.tracks.push(track);
    return track;
  }

  // Once started, browser acquisition continues even if the waiter leaves.
  captureDelay?: (
    operation: "getUserMedia" | "getDisplayMedia"
  ) => Promise<void>;
  private capture(
    operation: "getUserMedia" | "getDisplayMedia",
    create: () => MediaStream
  ) {
    const delay = this.captureDelay;
    return delay
      ? Effect.tryPromise({
          try: async () => {
            await delay(operation);
            return create();
          },
          catch: (error) =>
            mediaError(
              operation,
              error instanceof Error ? error.name : "UnknownError"
            )
        })
      : Effect.sync(create);
  }

  beforeCapture?: (device: MediaDeviceInfo) => Promise<void>;
  private getUserMedia(
    constraints: MediaStreamConstraints
  ): Effect.Effect<MediaStream, MediaAccessError> {
    return Effect.gen({ self: this }, function* () {
      this.userMediaCalls.push(constraints);
      yield* this.wait();
      const select = (kind: "audio" | "video") =>
        Effect.gen({ self: this }, function* () {
          const deviceKind = kind === "audio" ? "audioinput" : "videoinput";
          const request =
            kind === "audio" ? constraints.audio : constraints.video;
          const deviceId =
            typeof request === "object"
              ? exactValue(request.deviceId)
              : undefined;
          const candidates = this.devices.filter((d) => d.kind === deviceKind);
          const device =
            deviceId === undefined
              ? (this.unconstrainedChoice ?? candidates[0])
              : candidates.find((d) => d.deviceId === deviceId);
          if (device === undefined) {
            return yield* mediaError("getUserMedia", "NotFoundError");
          }
          const capture = this.beforeCapture;
          if (capture)
            yield* Effect.tryPromise({
              try: () => capture(device),
              catch: (error) =>
                mediaError(
                  "getUserMedia",
                  error instanceof Error ? error.name : "UnknownError"
                )
            });
          const failure = this.failures.get(device.deviceId);
          if (failure !== undefined) {
            return yield* mediaError("getUserMedia", failure);
          }
          return { kind, device };
        });
      const selected: Array<{
        kind: "audio" | "video";
        device: MediaDeviceInfo;
      }> = [];
      if (constraints.audio) selected.push(yield* select("audio"));
      if (constraints.video) selected.push(yield* select("video"));
      return yield* this.capture(
        "getUserMedia",
        () =>
          new FakeMediaStream(
            selected.map(({ kind, device }) => this.makeTrack(kind, device))
          )
      );
    });
  }
  private getDisplayMedia(
    options: DisplayMediaStreamOptions
  ): Effect.Effect<MediaStream, MediaAccessError> {
    return Effect.gen({ self: this }, function* () {
      this.displayMediaCalls.push(options);
      yield* this.wait();
      if (this.display.errorName !== undefined) {
        return yield* mediaError("getDisplayMedia", this.display.errorName);
      }
      const { audio } = this.display;
      return yield* this.capture("getDisplayMedia", () => {
        const tracks = [this.makeTrack("video", undefined)];
        if (audio) tracks.push(this.makeTrack("audio", undefined));
        return new FakeMediaStream(tracks);
      });
    });
  }

  readonly backend: MediaDevicesBackend = {
    enumerateDevices: Effect.suspend(() => {
      this.enumerateCalls++;
      return this.enumerateFails
        ? Effect.fail(
            new MediaAccessError({
              operation: "enumerateDevices",
              errorName: "UnknownError",
              message: "enumerateDevices failed",
              cause: undefined
            })
          )
        : Effect.succeed(this.devices);
    }),
    deviceChanges: Stream.fromEventListener(this.events, "devicechange"),
    permissionStatus: (name: PermissionKind) =>
      this.permissionsAvailable
        ? Effect.succeed(this.permissions[name])
        : Effect.fail(new TypeError("The Permissions API is not available")),
    getUserMedia: (constraints) => this.getUserMedia(constraints),
    getDisplayMedia: (options) => this.getDisplayMedia(options),
    pageVisible: Stream.fromEventListener(this.events, "visible"),
    createMediaStream: (tracks) => new FakeMediaStream([...tracks])
  };

  readonly layer: Layer.Layer<MediaDevices> = MediaDevices.layerBackend(
    this.backend
  );
}
