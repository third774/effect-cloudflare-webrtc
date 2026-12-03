# T12 Spans, log annotations, and the logs of 04 and Q-12

- **Bugs:** BUG-55.
- **Depends on:** T01, T02, T03, T08a, T08b, T09, T10, T11 (merged).
  Wave 4. It is the last code task, because it touches most files.
- **Branch:** `fix/T12-observability`

## Files you own

- `src/effect/client/RealtimeApi.ts`
- `src/effect/client/PartyTracks.ts`
- `src/effect/client/internal/Session.ts`
- `src/effect/client/internal/Negotiator.ts`
- `src/effect/client/ResilientTrack.ts`, `src/effect/client/MediaDevice.ts`
  (only for `partytracks.acquire`)
- `src/client/PartyTracks.ts` (only the auth redirect log)
- `src/tests/Observability.test.ts` (new file)

Change only spans, annotations, and logs. Do not change behavior.

## Read first

- 02: `#### BUG-55`.
- 04: section 7 (logging and tracing).
- 06: Q-12 (auth redirect), Q-15 (logging), Q-25 (trace headers).
- `node_modules/effect/src/Effect.ts`: `withSpan`, `annotateLogs`,
  `annotateCurrentSpan`, `withLogSpan`. `node_modules/effect/src/Tracer.ts`.

## Required

1. Spans, with the names of 04:
   - `partytracks.session`: one session, from `sessions/new` to its end.
   - `partytracks.push`, `partytracks.pull`: one attempt of a push or a
     pull.
   - `partytracks.negotiate`: one exchange of the negotiation queue (push,
     pull, close, update).
   - `partytracks.acquire`: one device acquisition of `resilientTrack`.
     Add the attributes that 04 lists (for example `sessionId`, `trackName`,
     `mid`) when they are known. The HTTP requests keep their spans from
     `HttpClient`, and they become children of these spans.
2. Log annotations: each log line in the scope of a session has
   `sessionId`. Each log line of a push or a pull has `trackName` (and
   `mid` when it is known). The warning "The session ended" has the
   `sessionId` of the session that ended.
3. The errors of the `Retrying` states of push and pull are logged (one
   line for each attempt, at the level that 04 gives, or `Info` if 04 gives
   none). An `ApiAuthRedirect` during a push or a pull is then in the log.
4. Q-12: in the plain client, when a response has status 0 (an auth
   redirect) and there is no `onAuthRedirect` option, write an error to
   the log of the client. Write it one time for each series of redirects,
   not for each request (for example: again only after a response that is
   not a redirect). Say your rule in the report.

## Tests (in `src/tests/Observability.test.ts`)

- `"BUG-55 a push makes the spans of 04"`: a test tracer that records the
  span names and parents. A push on a new session gives
  `partytracks.session`, `partytracks.push`, and `partytracks.negotiate`.
- `"BUG-55 the logs of a push have sessionId and trackName"`: a test
  logger that records the annotations.
- `"BUG-55 a Retrying push logs its error"`.
- `"BUG-55 Q-12 an auth redirect with no handler is logged"` (plain
  client).
