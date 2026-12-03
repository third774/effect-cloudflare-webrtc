# T13 Live tests on a real SFU: several last tracks in one close, and a failed push

- **Bugs:** BUG-56, BUG-57 (verification). Part 1: BUG-16, BUG-22.
- **Depends on:** T02 (merged), and `live/.env` with `SFU_APP_ID` and
  `SFU_APP_TOKEN` (the person supplies it). Wave 2.
- **Branch:** `fix/T13-live-verification`

## Files you own

- `live/api.ts`, `live/page.ts`, `live/plain.page.ts`, `live/run.ts`

Do not change `src/`. If a live test shows a defect, report it with the
steps, the browser, the SDP or the response, and a proposed fix. The
manager makes a new task for the fix.

## Read first

- 02: `#### BUG-56`, `#### BUG-57`, Part 1 `#### BUG-16`, `#### BUG-22`.
- 06 and 07: the close of the last transceiver (parking).
- `live/run.ts` (how the live tests run in three browser engines),
  `live/page.ts`, `live/api.ts`.

## Scenarios to add

Each scenario runs in Chromium, Firefox, and WebKit, with the Effect API.

1. **BUG-56, several last tracks in one batch.** Push two tracks on a new
   session. Close both in the same turn of the event loop, so that they go
   into one close batch. Then push a third track. Expected: the third push
   becomes `Published`, a second page can pull it, and its data arrives.
   Record the `tracks/close` and the next `tracks/new` requests and
   responses (`apiEvents`) in the output.
2. **BUG-57, a failed push.** Make one `tracks/new` fail with a retryable
   error: in the page, wrap `fetch` so that the first `tracks/new` gets a
   503 response with `{"errorCode":"temporarily_unavailable_error"}`
   without a call to the SFU. Expected: the push retries on the same
   session and becomes `Published`. The next offer is accepted.
3. **BUG-22, a negotiated close that is refused one time.** Push two
   tracks. Make the first `tracks/close` fail with 503 as above. Close one
   track. Expected: the close is tried again, the other track stays
   published, and the session is not replaced.

## Run

```sh
npm run live
```

If `live/.env` is not there, stop and report "Blocked: no live/.env".

## Report

For each scenario and browser: pass or fail, and the relevant API events.
For a failure: what you saw, and a proposed fix in `Negotiator.ts`.
