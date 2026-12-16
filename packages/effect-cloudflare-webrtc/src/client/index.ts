import { browserSourcesRuntime, makeSources } from "./sources";

export { createRealtimeClient } from "./RealtimeClient";
export type {
  RealtimeClient,
  RealtimeClientOptions,
  PulledTrack,
  PushedTrack
} from "./RealtimeClient";
export { writable } from "./Readable";
export type { InteropObservable, Readable, Writable } from "./Readable";
export { setLogLevel } from "./logging";
export type { LogEntry, LogLevel } from "./logging";
export type {
  AudioSink,
  AudioSinkOptions,
  BroadcastTrack,
  TrackSource,
  DeviceSource,
  DeviceSourceOptions,
  ScreenShareSource,
  ScreenShareSourceOptions,
  ScreenShareTrack,
  ScreenShareTrackOptions,
  TrackTransform
} from "./sources";
export type * from "./types";

const sources = makeSources(browserSourcesRuntime);

/** The microphone: device selection, resilient acquisition, mute. */
export const createMicrophoneSource = sources.createMicrophoneSource;
/** The camera: device selection, resilient acquisition, on and off. */
export const createCameraSource = sources.createCameraSource;
/** A screen share: an audio and a video track from one browser prompt. */
export const createScreenShareSource = sources.createScreenShareSource;
/** Plays pulled audio tracks in one `<audio>` element. */
export const createAudioSink = sources.createAudioSink;

export const createMediaSources = sources.createMediaSources;
