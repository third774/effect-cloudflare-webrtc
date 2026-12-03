import { makeRuntime } from "./core";
import { HttpLive, newTracks } from "./http";
import { decodeTracksResponse, TrackMetadata } from "./schema";
(globalThis as Record<string, unknown>).partytracks = [
  makeRuntime(),
  decodeTracksResponse,
  TrackMetadata,
  HttpLive,
  newTracks
];
