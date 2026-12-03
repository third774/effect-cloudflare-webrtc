import { makeRuntime } from "./core";
import { decodeTracksResponse, TrackMetadata } from "./schema";
(globalThis as Record<string, unknown>).partytracks = [
  makeRuntime(),
  decodeTracksResponse,
  TrackMetadata
];
