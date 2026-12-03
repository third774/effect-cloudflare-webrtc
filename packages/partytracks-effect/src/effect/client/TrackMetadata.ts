import * as Schema from "effect/Schema";

/**
 * What one party sends to a different party, so that it can pull the track.
 * Use `Schema.decodeUnknownEffect(TrackMetadata)` to validate metadata that
 * comes from the network.
 */
export const TrackMetadata = Schema.Struct({
  sessionId: Schema.String,
  trackName: Schema.String,
  location: Schema.Literal("remote")
});
export type TrackMetadata = typeof TrackMetadata.Type;

export const trackMetadataEquals = (a: TrackMetadata, b: TrackMetadata) =>
  a.sessionId === b.sessionId && a.trackName === b.trackName;
