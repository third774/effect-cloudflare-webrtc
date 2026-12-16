import * as Schema from "effect/Schema";

export const SessionDescription = Schema.Struct({
  type: Schema.Literals(["offer", "answer"]),
  sdp: Schema.String
});
export type SessionDescription = typeof SessionDescription.Type;

export const ErrorBody = Schema.Struct({
  errorCode: Schema.optional(Schema.String),
  errorDescription: Schema.optional(Schema.String)
});

export const NewSessionResponse = Schema.Struct({
  sessionId: Schema.String,
  /** Added by `routeRealtimeRequest` when the session lock is on. */
  sessionToken: Schema.optional(Schema.String)
});

export const IceServersResponse = Schema.Struct({
  iceServers: Schema.Array(
    Schema.Struct({
      urls: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      username: Schema.optional(Schema.String),
      credential: Schema.optional(Schema.String)
    })
  )
});

export const TrackResult = Schema.Struct({
  trackName: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  mid: Schema.optional(Schema.NullOr(Schema.String)),
  errorCode: Schema.optional(Schema.String),
  errorDescription: Schema.optional(Schema.String)
});
export type TrackResult = typeof TrackResult.Type;

export const TracksResponse = Schema.Struct({
  requiresImmediateRenegotiation: Schema.optional(Schema.Boolean),
  sessionDescription: Schema.optional(SessionDescription),
  tracks: Schema.optional(Schema.Array(TrackResult))
});
export type TracksResponse = typeof TracksResponse.Type;

export const EmptyResponse = Schema.Struct({});

export const ServerEventsOffer = Schema.Struct({
  sessionDescription: Schema.Struct({
    type: Schema.Literal("offer"),
    sdp: Schema.String
  }),
  dataChannel: Schema.Struct({
    dataChannelName: Schema.Literal("server-events"),
    id: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65534 }))
  })
});
