import { browserSourcesRuntime, makeSources } from "./sources";

export { createPartyTracks } from "./PartyTracks";
export type {
  PartyTracks,
  PartyTracksOptions,
  PulledTrack,
  PushedTrack
} from "./PartyTracks";
export { writable } from "./Readable";
export type { InteropObservable, Readable, Writable } from "./Readable";
export { setLogLevel } from "./logging";
export type { LogEntry, LogLevel } from "./logging";
export type {
  AudioSink,
  AudioSinkOptions,
  BroadcastTrack,
  MediaDevice,
  MediaDeviceOptions,
  Screenshare,
  ScreenshareOptions,
  ScreenshareTrack,
  ScreenshareTrackOptions,
  TrackTransform
} from "./sources";
export type * from "./types";

const sources = makeSources(browserSourcesRuntime);

/** The microphone: device selection, resilient acquisition, mute. */
export const getMic = sources.getMic;
/** The camera: device selection, resilient acquisition, on and off. */
export const getCamera = sources.getCamera;
/** A screen share: an audio and a video track from one browser prompt. */
export const getScreenshare = sources.getScreenshare;
/** Plays pulled audio tracks in one `<audio>` element. */
export const createAudioSink = sources.createAudioSink;
