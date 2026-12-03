// The states and errors of the plain API. They are plain objects with a
// `_tag` field. They have the same shape as the values of the Effect API.

export type {
  ConnectionStats,
  QualityLimitationReason,
  ReceivedTrackStats,
  RemoteReceptionStats,
  SentStreamStats,
  SentTrackStats,
  TransportStats
} from "../effect/client/ConnectionStats";

export interface TrackMetadata {
  readonly sessionId: string;
  readonly trackName: string;
  readonly location: "remote";
}

/** The request got no response. */
export interface ApiTransportError {
  readonly _tag: "ApiTransportError";
  readonly endpoint: string;
  readonly cause: unknown;
}

/** A status that is not 2xx, or an `errorCode` in the body. */
export interface ApiResponseError {
  readonly _tag: "ApiResponseError";
  readonly endpoint: string;
  readonly status: number;
  readonly errorCode?: string | undefined;
  readonly errorDescription?: string | undefined;
}

/** A successful response with a body that is not the expected JSON. */
export interface ApiInvalidResponse {
  readonly _tag: "ApiInvalidResponse";
  readonly endpoint: string;
  readonly status: number;
  readonly message: string;
}

/** The request was redirected, for example by an expired login. */
export interface ApiAuthRedirect {
  readonly _tag: "ApiAuthRedirect";
  readonly endpoint: string;
}

export interface PeerConnectionFailed {
  readonly _tag: "PeerConnectionFailed";
  readonly reason:
    | "connection-failed"
    | "connection-closed"
    | "ice-failed"
    | "ice-closed"
    | "ice-disconnected-timeout";
}

/** A negotiation step did not complete. The session is replaced. */
export interface NegotiationOutcomeUnknown {
  readonly _tag: "NegotiationOutcomeUnknown";
  readonly step: string;
  readonly cause: unknown;
}

/** One track of a request was refused by the SFU. */
export interface TrackError {
  readonly _tag: "TrackError";
  readonly trackName?: string | undefined;
  readonly mid?: string | undefined;
  readonly errorCode: string;
  readonly errorDescription?: string | undefined;
}

export interface TransceiverNotFound {
  readonly _tag: "TransceiverNotFound";
  readonly trackName?: string | undefined;
  readonly mid?: string | undefined;
}

/** `replaceTrack` or `setParameters` rejected. */
export interface SenderError {
  readonly _tag: "SenderError";
  readonly operation: "replaceTrack" | "setParameters";
  readonly cause: unknown;
}

/** A browser call for devices or media rejected. */
export interface MediaAccessError {
  readonly _tag: "MediaAccessError";
  readonly operation: "enumerateDevices" | "getUserMedia" | "getDisplayMedia";
  /** The `name` of the browser error, for example "NotAllowedError". */
  readonly errorName: string;
  readonly message: string;
  readonly cause: unknown;
}

/** No device gave a healthy track. */
export interface DevicesExhausted {
  readonly _tag: "DevicesExhausted";
  readonly kind: "audioinput" | "videoinput";
}

/** A transformation of a content track failed. */
export interface TransformFailed {
  readonly _tag: "TransformFailed";
  readonly cause: unknown;
}

/** The audio output device was not selected. */
export interface SinkError {
  readonly _tag: "SinkError";
  readonly reason: "not-supported" | "rejected";
  readonly cause?: unknown;
}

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
export type SourceError = DevicesExhausted | MediaAccessError | TransformFailed;

export type SessionState =
  /** No push and no pull is active. There is no peer connection. */
  | { readonly _tag: "Idle" }
  /** The session and the ICE servers are requested. */
  | { readonly _tag: "Connecting"; readonly attempt: number }
  /** A peer connection exists. */
  | {
      readonly _tag: "Open";
      readonly sessionId: string;
      readonly peerConnection: RTCPeerConnection;
      readonly connectionState: RTCPeerConnectionState;
    }
  /** The session failed. A new one is made after the retry delay. */
  | {
      readonly _tag: "Reconnecting";
      readonly error: SessionError;
      readonly attempt: number;
    }
  /** The retry policy ended. No new session is made. */
  | { readonly _tag: "Failed"; readonly error: SessionError };

export type PushState =
  /** The source has not given a track. */
  | { readonly _tag: "WaitingForTrack" }
  /** The session is not open. */
  | { readonly _tag: "WaitingForSession" }
  /** The offer is in the queue or in progress. */
  | { readonly _tag: "Negotiating" }
  /**
   * The SFU accepted the track, and the track has sent no data yet. A track
   * of an audio context sends no data before the first user gesture.
   */
  | { readonly _tag: "WaitingForData"; readonly transceiver: RTCRtpTransceiver }
  | {
      readonly _tag: "Published";
      readonly metadata: TrackMetadata;
      readonly transceiver: RTCRtpTransceiver;
    }
  /** The last attempt failed. The next attempt comes after the retry delay. */
  | {
      readonly _tag: "Retrying";
      readonly error: PushError;
      readonly attempt: number;
    }
  /** No more attempts are made. The track is closed. */
  | { readonly _tag: "Failed"; readonly error: unknown }
  /** `close()` was called. */
  | { readonly _tag: "Closed" };

export type PullState =
  | { readonly _tag: "WaitingForMetadata" }
  | { readonly _tag: "WaitingForSession"; readonly metadata: TrackMetadata }
  | { readonly _tag: "Negotiating"; readonly metadata: TrackMetadata }
  | {
      readonly _tag: "Live";
      readonly metadata: TrackMetadata;
      readonly track: MediaStreamTrack;
      readonly transceiver: RTCRtpTransceiver;
    }
  | {
      readonly _tag: "Retrying";
      readonly metadata: TrackMetadata;
      readonly error: PullError;
      readonly attempt: number;
    }
  /** No more attempts are made. */
  | { readonly _tag: "Failed"; readonly error: unknown }
  /** `close()` was called. */
  | { readonly _tag: "Closed" };

export interface TransceiverEvent {
  readonly direction: "send" | "receive";
  readonly sessionId: string;
  readonly transceiver: RTCRtpTransceiver;
}

export type ApiHistoryEntry =
  | {
      readonly type: "request";
      readonly method: string;
      readonly endpoint: string;
      readonly body: unknown;
    }
  | {
      readonly type: "response";
      readonly endpoint: string;
      readonly status: number;
      readonly body: unknown;
    };
