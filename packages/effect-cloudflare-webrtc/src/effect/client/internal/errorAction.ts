import type {
  ApiError,
  NegotiationOutcomeUnknown,
  PeerConnectionFailed,
  TrackError,
  TransceiverNotFound
} from "../Errors";

/**
 * What to do after an error.
 *
 * - `Retry`: try the same operation again on the same session, after a delay.
 * - `Fail`: do not try again. The request or the configuration is wrong.
 * - `ReplaceSession`: the session is not usable. Make a new one.
 */
export type ErrorAction = "Retry" | "Fail" | "ReplaceSession";

type ClassifiedError =
  | ApiError
  | TrackError
  | NegotiationOutcomeUnknown
  | PeerConnectionFailed
  | TransceiverNotFound;

// From the Realtime SFU documentation. See Q-08 in wiki/06-open-questions.md.
// A `Map`, so that a code such as `toString` is not found on the prototype.
const actionByErrorCode: ReadonlyMap<string, ErrorAction> = new Map<
  string,
  ErrorAction
>(
  Object.entries({
    unauthorized: "Fail",
    not_found: "Fail",
    decoding_error: "Fail",
    invalid_params: "Fail",
    payload_too_large: "Fail",
    update_track_error: "Fail",
    not_found_track_error: "Retry",
    empty_track_error: "Retry",
    retryable_transient_error: "Retry",
    temporarily_unavailable_error: "Retry",
    transport_unavailable_error: "Retry",
    backend_error: "Retry",
    internal_error: "Retry",
    invalid_session_description: "ReplaceSession",
    // From the server route (`routeRealtimeRequest`): the session token expired.
    realtime_session_token_invalid: "ReplaceSession"
  } satisfies Record<string, ErrorAction>)
);

function actionForCode(errorCode: string, status: number): ErrorAction {
  if (errorCode === "session_error") {
    // 425: the transport is not connected yet. 410: the session is gone.
    return status === 425 ? "Retry" : "ReplaceSession";
  }
  return actionByErrorCode.get(errorCode) ?? "Retry";
}

export function errorAction(error: ClassifiedError): ErrorAction {
  switch (error._tag) {
    case "ApiTransportError":
    case "ApiInvalidResponse":
    case "ApiAuthRedirect":
      return "Retry";
    case "ApiResponseError":
      if (error.errorCode !== undefined) {
        return actionForCode(error.errorCode, error.status);
      }
      if (error.status === 401 || error.status === 403) return "Fail";
      if (error.status === 410) return "ReplaceSession";
      return "Retry";
    case "TrackError":
      return actionForCode(error.errorCode, 200);
    case "NegotiationOutcomeUnknown":
    case "PeerConnectionFailed":
    case "TransceiverNotFound":
      return "ReplaceSession";
  }
}
