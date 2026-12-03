import * as Schema from "effect/Schema";

/** The request got no response. The outcome on the server is not known. */
export class ApiTransportError extends Schema.TaggedError<ApiTransportError>()(
  "ApiTransportError",
  {
    endpoint: Schema.String,
    cause: Schema.Unknown
  }
) {}

/**
 * The server sent a response that is an error: a status that is not 2xx, or
 * an `errorCode` in the body.
 */
export class ApiResponseError extends Schema.TaggedError<ApiResponseError>()(
  "ApiResponseError",
  {
    endpoint: Schema.String,
    status: Schema.Number,
    errorCode: Schema.optional(Schema.String),
    errorDescription: Schema.optional(Schema.String)
  }
) {}

/**
 * The server sent a successful response, but its body is not the expected
 * JSON. The outcome on the server is not known.
 */
export class ApiInvalidResponse extends Schema.TaggedError<ApiInvalidResponse>()(
  "ApiInvalidResponse",
  {
    endpoint: Schema.String,
    status: Schema.Number,
    message: Schema.String
  }
) {}

/**
 * The request was redirected. With `redirect: "manual"` the browser reports
 * status `0`. An expired Cloudflare Access session causes this.
 */
export class ApiAuthRedirect extends Schema.TaggedError<ApiAuthRedirect>()(
  "ApiAuthRedirect",
  {
    endpoint: Schema.String
  }
) {}

export const PeerConnectionFailedReason = Schema.Literals([
  "connection-failed",
  "connection-closed",
  "ice-failed",
  "ice-closed",
  "ice-disconnected-timeout"
]);
export type PeerConnectionFailedReason = typeof PeerConnectionFailedReason.Type;

/** The peer connection is not usable any more. */
export class PeerConnectionFailed extends Schema.TaggedError<PeerConnectionFailed>()(
  "PeerConnectionFailed",
  {
    reason: PeerConnectionFailedReason
  }
) {}

/**
 * A negotiation step did not complete, and the state of the session on the
 * SFU is not known. The request is not repeated. The session is replaced.
 */
export class NegotiationOutcomeUnknown extends Schema.TaggedError<NegotiationOutcomeUnknown>()(
  "NegotiationOutcomeUnknown",
  {
    step: Schema.String,
    cause: Schema.Unknown
  }
) {}

/**
 * The session failed, and its retry policy ended. A push or a pull that waits
 * for a session cannot continue.
 */
export class SessionFailed extends Schema.TaggedError<SessionFailed>()(
  "SessionFailed",
  {
    error: Schema.Union([
      ApiTransportError,
      ApiResponseError,
      ApiInvalidResponse,
      ApiAuthRedirect,
      PeerConnectionFailed,
      NegotiationOutcomeUnknown
    ])
  }
) {}

/** One track of a request was refused by the SFU. */
export class TrackError extends Schema.TaggedError<TrackError>()("TrackError", {
  trackName: Schema.optional(Schema.String),
  mid: Schema.optional(Schema.String),
  errorCode: Schema.String,
  errorDescription: Schema.optional(Schema.String)
}) {}

/** The SFU answered, but the peer connection has no transceiver for the track. */
export class TransceiverNotFound extends Schema.TaggedError<TransceiverNotFound>()(
  "TransceiverNotFound",
  {
    trackName: Schema.optional(Schema.String),
    mid: Schema.optional(Schema.String)
  }
) {}

/** A browser call on a sender rejected (`replaceTrack`, `setParameters`). */
export class SenderError extends Schema.TaggedError<SenderError>()(
  "SenderError",
  {
    operation: Schema.Literals(["replaceTrack", "setParameters"]),
    cause: Schema.Unknown
  }
) {}

/** A browser call for devices or media rejected. */
export class MediaAccessError extends Schema.TaggedError<MediaAccessError>()(
  "MediaAccessError",
  {
    operation: Schema.Literals([
      "enumerateDevices",
      "getUserMedia",
      "getDisplayMedia"
    ]),
    /** The `name` of the browser error, for example "NotAllowedError". */
    errorName: Schema.String,
    message: Schema.String,
    cause: Schema.Unknown
  }
) {}

/** No device of the list gave a healthy track. */
export class DevicesExhausted extends Schema.TaggedError<DevicesExhausted>()(
  "DevicesExhausted",
  {
    kind: Schema.Literals(["audioinput", "videoinput"])
  }
) {}

/** A transformation of a content track failed. */
export class TransformFailed extends Schema.TaggedError<TransformFailed>()(
  "TransformFailed",
  {
    cause: Schema.Unknown
  }
) {}

/** The audio output device was not selected. */
export class SinkError extends Schema.TaggedError<SinkError>()("SinkError", {
  reason: Schema.Literals(["not-supported", "rejected"]),
  cause: Schema.optional(Schema.Unknown)
}) {}

export type ApiError =
  | ApiTransportError
  | ApiResponseError
  | ApiInvalidResponse
  | ApiAuthRedirect;

export type SessionError =
  | ApiError
  | PeerConnectionFailed
  | NegotiationOutcomeUnknown;

export type PushError = ApiError | NegotiationOutcomeUnknown | TrackError;

export type PullError =
  | ApiError
  | NegotiationOutcomeUnknown
  | TrackError
  | TransceiverNotFound;

export type SourceError = DevicesExhausted | MediaAccessError;
