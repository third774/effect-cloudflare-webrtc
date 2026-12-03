import { describe, expect, it } from "vitest";

import {
  ApiAuthRedirect,
  ApiInvalidResponse,
  ApiResponseError,
  ApiTransportError,
  NegotiationOutcomeUnknown,
  PeerConnectionFailed,
  TrackError,
  TransceiverNotFound
} from "../effect/client/Errors";
import { errorAction } from "../effect/client/internal/errorAction";

const response = (status: number, errorCode?: string) =>
  new ApiResponseError({ endpoint: "/x", status, errorCode });

describe("Q-08 the action for each error", () => {
  it.each([
    "unauthorized",
    "not_found",
    "decoding_error",
    "invalid_params",
    "payload_too_large"
  ])("request error %s is not tried again", (errorCode) => {
    expect(errorAction(response(400, errorCode))).toBe("Fail");
  });

  it.each([
    "retryable_transient_error",
    "temporarily_unavailable_error",
    "transport_unavailable_error",
    "backend_error",
    "internal_error"
  ])("service error %s is tried again", (errorCode) => {
    expect(errorAction(response(503, errorCode))).toBe("Retry");
  });

  it.each(["not_found_track_error", "empty_track_error"])(
    "track error %s is tried again",
    (errorCode) => {
      expect(errorAction(new TrackError({ errorCode }))).toBe("Retry");
    }
  );

  it("update_track_error is not tried again", () => {
    expect(
      errorAction(new TrackError({ errorCode: "update_track_error" }))
    ).toBe("Fail");
  });

  it("session_error with status 425 is tried again on the same session", () => {
    expect(errorAction(response(425, "session_error"))).toBe("Retry");
  });

  it("session_error with status 410 replaces the session", () => {
    expect(errorAction(response(410, "session_error"))).toBe("ReplaceSession");
  });

  it("invalid_session_description replaces the session", () => {
    expect(errorAction(response(406, "invalid_session_description"))).toBe(
      "ReplaceSession"
    );
  });

  it("an error code that is not known is tried again", () => {
    expect(errorAction(response(500, "new_error_code"))).toBe("Retry");
  });

  it("status 401 from the server route is not tried again", () => {
    expect(errorAction(response(401))).toBe("Fail");
  });

  it("a response with no error code is tried again", () => {
    expect(errorAction(response(502))).toBe("Retry");
  });

  it("errors with no response are tried again", () => {
    expect(
      errorAction(new ApiTransportError({ endpoint: "/x", cause: "offline" }))
    ).toBe("Retry");
    expect(
      errorAction(
        new ApiInvalidResponse({ endpoint: "/x", status: 200, message: "" })
      )
    ).toBe("Retry");
    expect(errorAction(new ApiAuthRedirect({ endpoint: "/x" }))).toBe("Retry");
  });

  it("Q-16a an expired session token of the server route replaces the session", () => {
    expect(
      errorAction(
        new ApiResponseError({
          endpoint: "/x",
          status: 401,
          errorCode: "partytracks_session_token_invalid"
        })
      )
    ).toBe("ReplaceSession");
  });

  it("errors that leave the session in an unknown state replace it", () => {
    expect(
      errorAction(new NegotiationOutcomeUnknown({ step: "push", cause: "x" }))
    ).toBe("ReplaceSession");
    expect(
      errorAction(new PeerConnectionFailed({ reason: "ice-failed" }))
    ).toBe("ReplaceSession");
    expect(errorAction(new TransceiverNotFound({ mid: "1" }))).toBe(
      "ReplaceSession"
    );
  });
});
