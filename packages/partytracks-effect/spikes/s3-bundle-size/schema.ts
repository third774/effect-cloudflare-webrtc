// Core + Schema: decode an SFU response and define a tagged error.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const TrackMetadata = Schema.Struct({
  sessionId: Schema.String,
  trackName: Schema.String,
  location: Schema.Literal("remote")
});

export const TracksResponse = Schema.Struct({
  errorCode: Schema.optional(Schema.String),
  errorDescription: Schema.optional(Schema.String),
  requiresImmediateRenegotiation: Schema.optional(Schema.Boolean),
  sessionDescription: Schema.optional(
    Schema.Struct({
      type: Schema.Literals(["offer", "answer"]),
      sdp: Schema.String
    })
  ),
  tracks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        trackName: Schema.optional(Schema.String),
        sessionId: Schema.optional(Schema.String),
        mid: Schema.optional(Schema.NullOr(Schema.String)),
        errorCode: Schema.optional(Schema.String),
        errorDescription: Schema.optional(Schema.String)
      })
    )
  )
});

export class ApiResponseError extends Schema.TaggedError<ApiResponseError>()(
  "ApiResponseError",
  { endpoint: Schema.String, status: Schema.Number }
) {}

export const decodeTracksResponse = (body: unknown) =>
  Schema.decodeUnknownEffect(TracksResponse)(body).pipe(
    Effect.mapError(
      () => new ApiResponseError({ endpoint: "tracks/new", status: 200 })
    )
  );
