# T05 The server route refuses paths that can escape the session

- **Bugs:** BUG-54. Part 1: BUG-32.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T05-server-path`

## Files you own

- `src/server/routePartyTracksRequest.ts`
- `src/tests/server.test.ts`

## Read first

- 02: `#### BUG-54`.
- 05: section 7 (server). 06: Q-16 to Q-16c.
- `src/server/routePartyTracksRequest.ts`: how `path` is made from the
  request URL, the session lock, and `forward()`.

## The problem

With the session lock, the route reads the `sessionId` from the first
segment after `/sessions/` and examines the token against that value only.
The rest of the path is sent to the Realtime API with the app token.
`new URL` resolves `..` and `%2e%2e`, but it keeps an encoded slash. Thus
`/sessions/A/x%2f..%2f..%2fB/tracks/close` passes with the token of
session A. If the upstream decodes `%2f` and then resolves `..`, the
request acts on session B.

## Required behavior

- Before the route forwards a request, and before the session lock, it
  examines the path after the prefix, as it is in the URL (encoded). It
  refuses the request if the path has one of these:
  - `%2f` or `%2F` (an encoded `/`),
  - `%5c` or `%5C` (an encoded `\`), or a literal `\`,
  - a segment that is `.` or `..`, also encoded (`%2e`, `%2E`).
- The response of a refusal is `400` with the JSON body
  `{ errorCode: "partytracks_invalid_path", errorDescription: "..." }`, in
  the same form as the other errors of the route (use the `json` helper).
- The check applies with and without `lockSessionToInitiator`.
- Normal requests of the client (`sessions/new`, `sessions/<id>`,
  `sessions/<id>/tracks/new`, `tracks/close`, `tracks/update`,
  `renegotiate`, the ICE server request) pass as today. Read the client
  (`src/effect/client/RealtimeApi.ts`) for the list of paths.
- Make the check a small function with a name, and put the error code in a
  constant like `sessionTokenInvalidCode`.

## Tests

- `"BUG-54 a path with an encoded slash is refused"`: the example above,
  with a valid token of session A. Status 400. The upstream fetch is not
  called.
- `"BUG-54 a path with an encoded backslash is refused"`: a table of cases
  (`%5c`, `%5C`, `%2F`).
- `new URL` and `new Request` resolve dot segments (`/./`, `/../`, `%2e%2e`,
  `.%2e`) before the route sees them. First examine in a short script which
  forms stay in `url.pathname`. Test the dot-segment check with the forms
  that stay. If no form stays, keep the check as a defense, test the
  function directly, and say it in your report.
- `"BUG-54 the paths of the client pass"`: each path of the client is
  forwarded.
