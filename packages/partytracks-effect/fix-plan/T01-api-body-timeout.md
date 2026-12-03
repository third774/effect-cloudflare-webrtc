# T01 The request time limit includes the response body

- **Bugs:** BUG-34 (the `RealtimeApi` part). Part 1 "Other: the queue has no
  time limit".
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T01-api-body-timeout`

## Files you own

- `src/effect/client/RealtimeApi.ts`
- `src/tests/RealtimeApi.test.ts`

## Read first

- 02: `#### BUG-34`.
- 04: the configuration section (`negotiationTimeout`) and section 3
  (errors).
- `src/effect/client/RealtimeApi.ts`: the function that runs one request
  (`client.execute(...)`, then `response.json`, then `record(...)`).
- `src/tests/RealtimeApi.test.ts`: the test "the request timed out" (it
  covers a request that gets no headers). Copy its setup.

## The problem

`Effect.timeoutOrElse` wraps only `client.execute`. `execute` ends when the
headers arrive. The body is read after that with no time limit. If a server
or a proxy sends the headers and then stops, the request never ends, and it
holds the negotiation queue of the session forever.

## Required behavior

1. One time limit (`resolved.negotiationTimeout`) covers the full request:
   `execute` and the read of the body.
2. When the time limit is reached at any step, the request fails with
   `ApiTransportError({ endpoint, cause: "The request timed out" })`, the
   same error as today.
3. The history and `apiEvents` behave as they do today for a timeout in
   `execute`. Do not add a response entry for a body that did not arrive.
   If today a request entry is recorded before the request, keep that.
4. A body that is not JSON still behaves as today (`response.json` with
   `Effect.option`). Only the time limit changes.

## Suggested approach

Put `execute` and `response.json` in one effect, and apply the timeout to
that effect. Keep `mapError` so that each other error is still an
`ApiTransportError`.

## Tests

- `"BUG-34 a response body that does not end times out"`: the fake HTTP
  client gives a response with status 200 and a body stream that never
  closes. Advance the `TestClock` past `negotiationTimeout`. The request
  fails with `ApiTransportError` and the cause "The request timed out".
- `"BUG-34 a slow body inside the time limit succeeds"`: the body arrives
  before the limit. The request succeeds.

## Not in this task

- The time limits of the browser SDP calls in the negotiation queue. T02
  does them.
