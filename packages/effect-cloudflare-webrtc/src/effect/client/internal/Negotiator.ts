import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Pull from "effect/Pull";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import {
  NegotiationOutcomeUnknown,
  TrackError,
  TransceiverNotFound
} from "../Errors";
import { errorAction } from "./errorAction";

import type * as Scope from "effect/Scope";
import type { ResolvedConfig } from "../Config";
import type { ApiError, PullError, PushError, SessionError } from "../Errors";
import type {
  PullTrackRequest,
  RealtimeApi,
  SessionAuth,
  UpdateTrackRequest
} from "../RealtimeApi";
import type { TrackResult, TracksResponse } from "./schemas";

/** A transceiver that was added (push) or resolved (pull). */
export interface TransceiverEvent {
  readonly direction: "send" | "receive";
  readonly sessionId: string;
  readonly transceiver: RTCRtpTransceiver;
}

export interface PushInput {
  readonly trackName: string;
  readonly track: MediaStreamTrack;
  readonly sendEncodings: ReadonlyArray<RTCRtpEncodingParameters>;
  /**
   * Called before each retry of the exchange, with the error and the number
   * of the attempt that failed. It must not fail and must not block.
   */
  readonly onRetry: (error: PushError, attempt: number) => Effect.Effect<void>;
}

export interface PushResult {
  readonly transceiver: RTCRtpTransceiver;
  readonly mid: string;
}

export interface PullResult {
  readonly transceiver: RTCRtpTransceiver;
  readonly mid: string;
  readonly track: MediaStreamTrack;
}

type NegotiationPushError = PushError;

/**
 * Does the SDP exchanges of one session. All exchanges of a session run one
 * at a time. Requests that arrive together go into one exchange.
 */
export interface Negotiator {
  readonly establishServerEvents: (
    listen: (channel: RTCDataChannel) => () => void
  ) => Effect.Effect<
    RTCDataChannel,
    ApiError | NegotiationOutcomeUnknown,
    Scope.Scope
  >;
  readonly push: (
    input: PushInput
  ) => Effect.Effect<PushResult, NegotiationPushError, Scope.Scope>;
  readonly pull: (
    input: PullTrackRequest
  ) => Effect.Effect<PullResult, PullError, Scope.Scope>;
  /**
   * Closes the track with this `mid` in the background. It returns
   * immediately. The work belongs to the session: when the session ends, the
   * work is dropped, because the peer connection is closed.
   */
  readonly close: (mid: string) => Effect.Effect<void>;
  readonly update: (
    track: UpdateTrackRequest
  ) => Effect.Effect<void, ApiError | TrackError>;
  /**
   * Pushes a video media section that has no track (BUG-60). It must be the
   * first media exchange after server-events. The section is never closed.
   */
  readonly reserveVideoSection: Effect.Effect<
    void,
    ApiError | NegotiationOutcomeUnknown
  >;
}

class PushRequest extends Request.TaggedClass("PushRequest")<
  {
    readonly input: PushInput;
    /** Completed when the caller no longer waits for the result. */
    readonly abandoned: Deferred.Deferred<void>;
  },
  PushResult,
  NegotiationPushError
> {}

class PullRequest extends Request.TaggedClass("PullRequest")<
  {
    readonly input: PullTrackRequest;
    /** Completed when the caller no longer waits for the result. */
    readonly abandoned: Deferred.Deferred<void>;
  },
  PullResult,
  PullError
> {}

class CloseRequest extends Request.TaggedClass("CloseRequest")<
  { readonly mid: string },
  void,
  ApiError | NegotiationOutcomeUnknown
> {}

// Requests that are made in the same turn of the event loop go into one
// batch. A real delay makes the batch window independent of the scheduler.
const batchDelay = "1 millis";

// How many times a close is tried again after an error of the SFU.
const closeRetries = 5;

// How many times the exchange of a push is tried again with the same
// transceivers after an error of the SFU.
const pushExchangeRetries = 3;

// The SFU track of the reserved video section. It has no media.
const reservedVideoTrackName = "reserved-video-section";

const trackError = (result: TrackResult, errorCode: string) =>
  new TrackError({
    trackName: result.trackName,
    mid: result.mid ?? undefined,
    errorCode,
    errorDescription: result.errorDescription
  });

/** A close response in which each failed track is already closed. */
const onlyClosedTracks = (response: TracksResponse) =>
  response.tracks !== undefined &&
  response.tracks.some((track) => track.errorCode === "close_track_error") &&
  response.tracks.every(
    (track) =>
      track.errorCode === undefined || track.errorCode === "close_track_error"
  );

const isCloseTrackError = (error: ApiError | NegotiationOutcomeUnknown) =>
  error._tag === "ApiResponseError" && error.errorCode === "close_track_error";

/**
 * Makes a request that the caller can interrupt. The work continues after the
 * interruption, so that a track that the SFU gives late is closed. The
 * resolver leaves out a request whose caller stopped waiting before the batch
 * was sent.
 */
const acquireRequest = <A extends { readonly mid: string }, E>(
  request: (abandoned: Deferred.Deferred<void>) => Effect.Effect<A, E>,
  close: (mid: string) => Effect.Effect<void>
): Effect.Effect<A, E, Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const abandoned = Deferred.makeUnsafe<void>();
      const fiber = yield* Effect.forkDetach(request(abandoned));
      const result = yield* restore(Fiber.join(fiber)).pipe(
        Effect.onInterrupt(() =>
          Deferred.succeed(abandoned, void 0).pipe(
            Effect.andThen(
              Fiber.await(fiber).pipe(
                Effect.flatMap((exit) =>
                  Exit.isSuccess(exit) ? close(exit.value.mid) : Effect.void
                ),
                Effect.forkDetach
              )
            )
          )
        )
      );
      yield* Effect.addFinalizer(() => close(result.mid));
      return result;
    })
  );

export const makeNegotiator = (options: {
  readonly api: RealtimeApi["Service"];
  readonly auth: SessionAuth;
  readonly config: ResolvedConfig;
  readonly peerConnection: RTCPeerConnection;
  /** The scope of the session. */
  readonly scope: Scope.Scope;
  /** Asks for a new session. */
  readonly fail: (error: SessionError) => Effect.Effect<void>;
  readonly transceivers: PubSub.PubSub<TransceiverEvent>;
}): Effect.Effect<Negotiator> =>
  Effect.gen(function* () {
    const { api, auth, config, fail, peerConnection, transceivers } = options;
    const queue = yield* Semaphore.make(1);

    const unknown = (step: string) => (cause: unknown) =>
      new NegotiationOutcomeUnknown({ step, cause });

    /** A browser SDP call. A rejection or a timeout leaves the state unknown. */
    const sdp = <A>(step: string, call: () => Promise<A>) =>
      Effect.tryPromise({ try: call, catch: unknown(step) }).pipe(
        Effect.timeoutOrElse({
          duration: config.negotiationTimeout,
          orElse: () =>
            Effect.fail(unknown(step)(`The ${step} call did not end`))
        })
      );

    /** An API call that is part of an exchange. No response: state unknown. */
    const exchangeRequest =
      (step: string) =>
      <A>(request: Effect.Effect<A, ApiError>) =>
        Effect.mapError(request, (error) =>
          error._tag === "ApiTransportError" ||
          error._tag === "ApiInvalidResponse"
            ? unknown(step)(error)
            : error
        );

    const waitForBrowser = (
      event:
        | "icegatheringstatechange"
        | "connectionstatechange"
        | "signalingstatechange",
      ready: () => boolean,
      channel?: RTCDataChannel
    ) =>
      Effect.callback<void>((resume) => {
        const check = () => {
          if (ready()) resume(Effect.void);
        };
        peerConnection.addEventListener(event, check);
        channel?.addEventListener("open", check);
        check();
        return Effect.sync(() => {
          peerConnection.removeEventListener(event, check);
          channel?.removeEventListener("open", check);
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: config.negotiationTimeout,
          orElse: () =>
            Effect.fail(
              unknown(event)("Timed out waiting for the peer connection")
            )
        })
      );
    const waitForStableSignalingState = waitForBrowser(
      "signalingstatechange",
      () => peerConnection.signalingState === "stable"
    );

    /**
     * After an exchange failed: replaces the session if its state is not
     * known. If not, removes the local offer, so that the next exchange can
     * start from a stable state.
     */
    const recover = (error: ApiError | NegotiationOutcomeUnknown) =>
      Effect.gen(function* () {
        if (errorAction(error) === "ReplaceSession") {
          return yield* fail(error);
        }
        if (peerConnection.signalingState === "have-local-offer") {
          yield* sdp("rollback", () =>
            peerConnection.setLocalDescription({ type: "rollback" })
          ).pipe(Effect.catch(fail));
        }
      });

    const publish = (
      direction: TransceiverEvent["direction"],
      transceiver: RTCRtpTransceiver
    ) =>
      PubSub.publish(transceivers, {
        direction,
        sessionId: auth.sessionId,
        transceiver
      });

    const answerOf = (step: string, response: TracksResponse) =>
      response.sessionDescription === undefined
        ? Effect.fail(unknown(step)("The response has no session description"))
        : Effect.succeed(response.sessionDescription);

    // --- Push ---------------------------------------------------------------

    const pushResolver = RequestResolver.make<PushRequest>((entries) =>
      queue.withPermit(
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({ sessionId: auth.sessionId });
          const live: Array<Request.Entry<PushRequest>> = [];
          for (const entry of entries) {
            if (Deferred.isDoneUnsafe(entry.request.abandoned)) {
              entry.completeUnsafe(Exit.interrupt());
            } else {
              live.push(entry);
            }
          }
          if (live.length === 0) return;
          const only = live.length === 1 ? live[0] : undefined;
          if (only !== undefined) {
            yield* Effect.annotateCurrentSpan({
              trackName: only.request.input.trackName
            });
          }
          if (peerConnection.signalingState === "closed") {
            const error = unknown("tracks/new")(
              "The peer connection is closed"
            );
            for (const entry of live) entry.completeUnsafe(Exit.fail(error));
            return;
          }
          // The transceivers are added here, inside the queue, so that each
          // offer contains exactly the transceivers that the request lists.
          const added = live.map((entry) => ({
            entry,
            transceiver: peerConnection.addTransceiver(
              entry.request.input.track,
              {
                direction: "sendonly",
                sendEncodings: [...entry.request.input.sendEncodings]
              }
            )
          }));

          const exchange = Effect.gen(function* () {
            const offer = yield* sdp("createOffer", () =>
              peerConnection.createOffer()
            );
            yield* sdp("setLocalDescription", () =>
              peerConnection.setLocalDescription(offer)
            );
            const response = yield* api
              .pushTracks(
                auth,
                offer.sdp ?? "",
                added.map(({ entry, transceiver }) => ({
                  trackName: entry.request.input.trackName,
                  mid: transceiver.mid ?? ""
                }))
              )
              .pipe(exchangeRequest("tracks/new"));
            const answer = yield* answerOf("tracks/new", response);
            yield* sdp("setRemoteDescription", () =>
              peerConnection.setRemoteDescription(answer)
            );
            yield* waitForStableSignalingState;
            return response;
          });

          // A transceiver that was never negotiated must not be stopped: each
          // later offer of the session is then refused. Thus a retry uses the
          // same transceivers, and a session that cannot use them is replaced.
          const retryExchange = Effect.gen(function* () {
            const retryDelay = yield* Schedule.toStepWithSleep(
              config.trackRetry
            );
            let attempt = 0;
            while (true) {
              const result = yield* Effect.result(exchange);
              if (result._tag === "Success") return result.success;
              const error = result.failure;
              if (errorAction(error) === "ReplaceSession") {
                yield* recover(error);
                for (const { entry } of added) {
                  entry.completeUnsafe(Exit.fail(error));
                }
                return undefined;
              }
              yield* recover(error);
              if (errorAction(error) === "Fail") {
                // The session cannot make a valid offer with these
                // transceivers, and it closes its peer connection.
                for (const { entry } of added) {
                  entry.completeUnsafe(Exit.fail(error));
                }
                yield* fail(unknown("tracks/new")(error));
                return undefined;
              }
              if (
                attempt >= pushExchangeRetries ||
                peerConnection.signalingState !== "stable"
              ) {
                const replace = unknown("tracks/new")(error);
                for (const { entry } of added) {
                  entry.completeUnsafe(Exit.fail(replace));
                }
                yield* fail(replace);
                return undefined;
              }
              attempt += 1;
              yield* Effect.forEach(
                added,
                ({ entry }) => entry.request.input.onRetry(error, attempt),
                { discard: true }
              );
              const next = yield* Pull.matchEffect(retryDelay(error), {
                onSuccess: () => Effect.succeed(true),
                onFailure: (cause) => Effect.die(cause),
                onDone: () => Effect.succeed(false)
              });
              if (!next) {
                // The retry policy of the push ended.
                for (const { entry } of added) {
                  entry.completeUnsafe(Exit.fail(error));
                }
                yield* fail(unknown("tracks/new")(error));
                return undefined;
              }
            }
          });

          const response = yield* retryExchange;
          if (response === undefined) return;

          let sessionError: TrackError | undefined;
          for (const { entry, transceiver } of added) {
            const { mid } = transceiver;
            const trackResult = response.tracks?.find((t) => t.mid === mid);
            if (
              mid === null ||
              trackResult === undefined ||
              trackResult.errorCode !== undefined
            ) {
              transceiver.stop();
              const error = trackError(
                trackResult ?? { trackName: entry.request.input.trackName },
                trackResult?.errorCode ?? "missing_result"
              );
              if (
                sessionError === undefined &&
                errorAction(error) === "ReplaceSession"
              ) {
                sessionError = error;
              }
              entry.completeUnsafe(Exit.fail(error));
              continue;
            }
            yield* publish("send", transceiver);
            entry.completeUnsafe(Exit.succeed({ transceiver, mid }));
          }
          if (sessionError !== undefined) {
            yield* fail(unknown("tracks/new")(sessionError));
          }
        }).pipe(
          Effect.annotateLogs({ sessionId: auth.sessionId }),
          Effect.withSpan("realtime.negotiate")
        )
      )
    ).pipe(
      RequestResolver.batchN(config.maxBatchSize),
      RequestResolver.setDelay(batchDelay)
    );

    // --- Pull ---------------------------------------------------------------

    const pullResolver = RequestResolver.make<PullRequest>((entries) =>
      queue.withPermit(
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({ sessionId: auth.sessionId });
          const live: Array<Request.Entry<PullRequest>> = [];
          for (const entry of entries) {
            if (Deferred.isDoneUnsafe(entry.request.abandoned)) {
              entry.completeUnsafe(Exit.interrupt());
            } else {
              live.push(entry);
            }
          }
          if (live.length === 0) return;
          const only = live.length === 1 ? live[0] : undefined;
          if (only !== undefined) {
            yield* Effect.annotateCurrentSpan({
              trackName: only.request.input.trackName
            });
          }
          if (peerConnection.signalingState === "closed") {
            const error = unknown("tracks/new")(
              "The peer connection is closed"
            );
            for (const entry of live) entry.completeUnsafe(Exit.fail(error));
            return;
          }
          const exchange = Effect.gen(function* () {
            const response = yield* api
              .pullTracks(
                auth,
                live.map((entry) => entry.request.input)
              )
              .pipe(exchangeRequest("tracks/new"));
            if (
              response.requiresImmediateRenegotiation === true &&
              response.sessionDescription !== undefined
            ) {
              const offer = response.sessionDescription;
              yield* sdp("setRemoteDescription", () =>
                peerConnection.setRemoteDescription(offer)
              );
              const answer = yield* sdp("createAnswer", () =>
                peerConnection.createAnswer()
              );
              yield* sdp("setLocalDescription", () =>
                peerConnection.setLocalDescription(answer)
              );
              // The SFU offer is applied locally. If the SFU does not accept
              // the answer, the two sides do not agree any more.
              yield* api
                .renegotiate(auth, answer.sdp ?? "")
                .pipe(Effect.mapError(unknown("renegotiate")));
              yield* waitForStableSignalingState;
            }
            return response;
          });

          const result = yield* Effect.result(exchange);
          if (result._tag === "Failure") {
            // The outcome is given before the session ends, so that a pull
            // sees the error and not the close of the session scope.
            for (const entry of live) {
              entry.completeUnsafe(Exit.fail(result.failure));
            }
            yield* recover(result.failure);
            return;
          }

          let sessionError: TrackError | TransceiverNotFound | undefined;
          for (const entry of live) {
            const { sessionId, trackName } = entry.request.input;
            const trackResult = result.success.tracks?.find(
              (t) => t.trackName === trackName && t.sessionId === sessionId
            );
            if (
              trackResult === undefined ||
              trackResult.errorCode !== undefined
            ) {
              const error = trackError(
                trackResult ?? { trackName, sessionId },
                trackResult?.errorCode ?? "missing_result"
              );
              if (
                sessionError === undefined &&
                errorAction(error) === "ReplaceSession"
              ) {
                sessionError = error;
              }
              entry.completeUnsafe(Exit.fail(error));
              continue;
            }
            const { mid } = trackResult;
            const transceiver = peerConnection
              .getTransceivers()
              .find((t) => t.mid !== null && t.mid === mid);
            if (transceiver === undefined || typeof mid !== "string") {
              const error = new TransceiverNotFound({
                trackName,
                mid: mid ?? undefined
              });
              sessionError ??= error;
              entry.completeUnsafe(Exit.fail(error));
              continue;
            }
            yield* publish("receive", transceiver);
            entry.completeUnsafe(
              Exit.succeed({
                transceiver,
                mid,
                track: transceiver.receiver.track
              })
            );
          }
          if (sessionError !== undefined) {
            yield* fail(unknown("tracks/new")(sessionError));
          }
        }).pipe(
          Effect.annotateLogs({ sessionId: auth.sessionId }),
          Effect.withSpan("realtime.negotiate")
        )
      )
    ).pipe(
      RequestResolver.batchN(config.maxBatchSize),
      RequestResolver.setDelay(batchDelay)
    );

    // --- Close --------------------------------------------------------------

    const closeResolver = RequestResolver.make<CloseRequest>((entries) =>
      queue.withPermit(
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({ sessionId: auth.sessionId });
          const only = entries.length === 1 ? entries[0] : undefined;
          if (only !== undefined) {
            yield* Effect.annotateCurrentSpan({ mid: only.request.mid });
          }
          const complete = (
            exit: Exit.Exit<void, ApiError | NegotiationOutcomeUnknown>
          ) => {
            for (const entry of entries) entry.completeUnsafe(exit);
          };
          if (peerConnection.signalingState === "closed") {
            return complete(Exit.void);
          }
          const mids = entries.map((entry) => entry.request.mid);
          // Each transceiver is stopped immediately before the offer, so that
          // no other negotiation can use it again before the track is closed.
          //
          // One media section must stay. A browser cannot apply an offer in
          // which each media section is stopped ("max-bundle configured but
          // session description has no BUNDLE group"), and the transport of
          // the session ends with its last media section. Thus the last
          // transceiver is not stopped. It becomes inactive and has no track.
          //
          // The first media section has the BUNDLE tag and owns the transport.
          // When it is stopped, the browser removes the transport, and the
          // connection becomes `new` with no error (BUG-59). Thus the first
          // transceiver is not stopped either. It is first in the list,
          // because it is never stopped.
          const transceivers = peerConnection.getTransceivers();
          const closing = transceivers.filter(
            (transceiver) =>
              transceiver.mid !== null && mids.includes(transceiver.mid)
          );
          const othersStay = transceivers.some(
            (transceiver) =>
              transceiver.direction !== "stopped" &&
              !closing.includes(transceiver)
          );
          const first = transceivers.find(
            (transceiver) =>
              transceiver.mid !== null && transceiver.direction !== "stopped"
          );
          const parked =
            first !== undefined && closing.includes(first)
              ? first
              : othersStay
                ? undefined
                : closing[0];
          for (const transceiver of closing) {
            if (transceiver === parked) {
              transceiver.direction = "inactive";
              yield* sdp("replaceTrack", () =>
                transceiver.sender.replaceTrack(null)
              ).pipe(Effect.catch(() => Effect.void));
            } else {
              transceiver.stop();
            }
          }
          const exchange = Effect.gen(function* () {
            if (parked !== undefined) {
              yield* api
                .closeTracks(auth, undefined, mids)
                .pipe(exchangeRequest("tracks/close"));
              return;
            }
            const offer = yield* sdp("createOffer", () =>
              peerConnection.createOffer()
            );
            yield* sdp("setLocalDescription", () =>
              peerConnection.setLocalDescription(offer)
            );
            const response = yield* api
              .closeTracks(auth, offer.sdp ?? "", mids)
              .pipe(exchangeRequest("tracks/close"));
            if (
              response.sessionDescription === undefined &&
              onlyClosedTracks(response)
            ) {
              // The SFU says that the tracks are closed. Remove the local
              // offer, so that the next negotiation starts from stable.
              if (peerConnection.signalingState === "have-local-offer") {
                yield* sdp("rollback", () =>
                  peerConnection.setLocalDescription({ type: "rollback" })
                ).pipe(Effect.catch(fail));
              }
              return;
            }
            const answer = yield* answerOf("tracks/close", response);
            yield* sdp("setRemoteDescription", () =>
              peerConnection.setRemoteDescription(answer)
            );
            yield* waitForStableSignalingState;
          });
          const result = yield* Effect.result(exchange);
          if (result._tag === "Failure") {
            yield* recover(result.failure);
            return complete(Exit.fail(result.failure));
          }
          complete(Exit.void);
        }).pipe(
          Effect.annotateLogs({ sessionId: auth.sessionId }),
          Effect.withSpan("realtime.negotiate")
        )
      )
    ).pipe(
      RequestResolver.batchN(config.maxBatchSize),
      RequestResolver.setDelay(batchDelay)
    );

    const close = (mid: string) =>
      Effect.request(new CloseRequest({ mid }), closeResolver).pipe(
        Effect.retry({
          schedule: config.trackRetry,
          times: closeRetries,
          while: (error) =>
            errorAction(error) === "Retry" && !isCloseTrackError(error)
        }),
        Effect.catch((error) =>
          isCloseTrackError(error)
            ? Effect.logDebug("The SFU says that the track is closed", error)
            : Effect.logWarning("A track was not closed on the SFU", error)
        ),
        Effect.annotateLogs({ sessionId: auth.sessionId, mid }),
        Effect.forkIn(options.scope),
        Effect.asVoid
      );

    // --- Reserved video section ---------------------------------------------

    // After the session pulls a video track, its first media section has the
    // payload types of the SFU. Firefox gives a new video section its own
    // payload types, and some of these numbers are used by the first section
    // for a different codec. The SFU answers such an offer with error 500
    // (BUG-60). When the session pushes a video section first, the SFU uses
    // the payload types of that section for the video tracks that it offers
    // later, and the numbers agree.
    const reserveVideoSection = queue
      .withPermit(
        Effect.gen(function* () {
          const transceiver = peerConnection.addTransceiver("video", {
            direction: "sendonly"
          });
          const exchange = Effect.gen(function* () {
            const offer = yield* sdp("createOffer", () =>
              peerConnection.createOffer()
            );
            yield* sdp("setLocalDescription", () =>
              peerConnection.setLocalDescription(offer)
            );
            const response = yield* api
              .pushTracks(auth, offer.sdp ?? "", [
                {
                  trackName: reservedVideoTrackName,
                  mid: transceiver.mid ?? ""
                }
              ])
              .pipe(exchangeRequest("tracks/new"));
            const failed = response.tracks?.find(
              (track) => track.errorCode !== undefined
            );
            if (failed?.errorCode !== undefined) {
              return yield* Effect.fail(trackError(failed, failed.errorCode));
            }
            const answer = yield* answerOf("tracks/new", response);
            yield* sdp("setRemoteDescription", () =>
              peerConnection.setRemoteDescription(answer)
            );
            yield* waitForStableSignalingState;
          });

          // The same retry rule as the exchange of a push: the retry uses the
          // same transceiver, and the session is replaced after the retries.
          const retryDelay = yield* Schedule.toStepWithSleep(config.trackRetry);
          let attempt = 0;
          while (true) {
            const result = yield* Effect.result(exchange);
            if (result._tag === "Success") return;
            const error = result.failure;
            const action = errorAction(error);
            if (peerConnection.signalingState === "have-local-offer") {
              yield* sdp("rollback", () =>
                peerConnection.setLocalDescription({ type: "rollback" })
              );
            }
            const next =
              action === "Retry" &&
              attempt < pushExchangeRetries &&
              peerConnection.signalingState === "stable" &&
              (yield* Pull.matchEffect(retryDelay(error), {
                onSuccess: () => Effect.succeed(true),
                onFailure: (cause) => Effect.die(cause),
                onDone: () => Effect.succeed(false)
              }));
            if (!next) {
              return yield* Effect.fail(
                error._tag === "TrackError"
                  ? unknown("tracks/new")(error)
                  : error
              );
            }
            attempt += 1;
          }
        })
      )
      .pipe(
        Effect.annotateLogs({ sessionId: auth.sessionId }),
        Effect.withSpan("realtime.reserveVideoSection", {
          attributes: { sessionId: auth.sessionId }
        })
      );

    return {
      establishServerEvents: (listen) =>
        queue.withPermit(
          Effect.gen(function* () {
            const { sessionDescription, dataChannel } = yield* api
              .establishServerEvents(auth)
              .pipe(exchangeRequest("datachannels/establish"));
            yield* sdp("setRemoteDescription", () =>
              peerConnection.setRemoteDescription(sessionDescription)
            );
            const channel = yield* Effect.try({
              try: () =>
                peerConnection.createDataChannel(dataChannel.dataChannelName, {
                  negotiated: true,
                  id: dataChannel.id
                }),
              catch: unknown("createDataChannel")
            });
            const unsubscribe = listen(channel);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                unsubscribe();
                channel.close();
              })
            );
            const answer = yield* sdp("createAnswer", () =>
              peerConnection.createAnswer()
            );
            yield* sdp("setLocalDescription", () =>
              peerConnection.setLocalDescription(answer)
            );
            // An unreachable ICE server can keep gathering active after the
            // browser already has candidates. Send those on timeout.
            yield* waitForBrowser(
              "icegatheringstatechange",
              () => peerConnection.iceGatheringState === "complete"
            ).pipe(
              Effect.catch((error) =>
                /^a=candidate:/m.test(
                  peerConnection.localDescription?.sdp ?? ""
                )
                  ? Effect.void
                  : Effect.fail(error)
              )
            );
            yield* api
              .renegotiate(
                auth,
                peerConnection.localDescription?.sdp ?? answer.sdp ?? ""
              )
              .pipe(Effect.mapError(unknown("renegotiate")));
            yield* waitForStableSignalingState;
            yield* waitForBrowser(
              "connectionstatechange",
              () =>
                peerConnection.connectionState === "connected" &&
                channel.readyState === "open",
              channel
            );
            return channel;
          })
        ),
      reserveVideoSection,
      push: (input) =>
        acquireRequest(
          (abandoned) =>
            Effect.request(new PushRequest({ input, abandoned }), pushResolver),
          close
        ),
      pull: (input) =>
        acquireRequest(
          (abandoned) =>
            Effect.request(new PullRequest({ input, abandoned }), pullResolver),
          close
        ),
      close,
      update: (track) =>
        queue.withPermit(
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan({
              sessionId: auth.sessionId,
              trackName: track.trackName,
              mid: track.mid
            });
            const response = yield* api.updateTracks(auth, [track]);
            const failed = response.tracks?.find(
              (t) => t.errorCode !== undefined
            );
            if (failed?.errorCode !== undefined) {
              return yield* trackError(failed, failed.errorCode);
            }
          }).pipe(
            Effect.annotateLogs({ sessionId: auth.sessionId }),
            Effect.withSpan("realtime.negotiate")
          )
        )
    };
  });
