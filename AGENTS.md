# Agent instructions

This repository has two workspaces:

- `apps/effect-cloudflare-realtime`: the video call app. It has a Worker, a Durable Object for each room, and a browser UI.
- `packages/effect-cloudflare-webrtc`: the WebRTC library that the app uses. The app imports its build (`dist`). After you change the package, run `pnpm build:packages` and restart `pnpm dev`.

## Add a changeset

When a change needs a library release, run `pnpm changeset` from the repository root. Select `effect-cloudflare-webrtc`, choose the version bump and describe the change for library users. Include migration steps for breaking changes. Commit the generated `.changeset/*.md` file with the change.

Skip the changeset for app-only changes and work that needs no library release. Leave version bumps and changelog updates to the automated version PR. For release instructions, see [Publish to npm](packages/effect-cloudflare-webrtc/DEVELOPMENT.md#publish-to-npm).

## Validate your changes

Do the checks that apply to your change. Report the checks that you did not do.

### Static checks and tests

Run these from the repository root:

```sh
pnpm typecheck    # builds the package, then typechecks the package, the Worker and the browser code
pnpm test         # unit tests of the package and the app (Node, Vitest)
pnpm build        # production build of the package and the app
```

For the package only, run these in `packages/effect-cloudflare-webrtc`:

```sh
pnpm check:format   # oxfmt
pnpm check:lint     # oxlint
pnpm check:browser  # tests that need a real browser engine (Playwright)
pnpm live           # push and pull on a real Realtime SFU app; needs live/.env
```

### Run the app

```sh
pnpm dev          # http://localhost:5173
pnpm traces       # Jaeger: OTLP on port 4318, UI and API on port 16686 (needs Docker)
```

Run both commands in the background. Restart `pnpm dev` after each change to the Worker code, because a hot reload of the Worker fails.

When Docker is not running, use the `jaeger` binary from the [Jaeger releases](https://github.com/jaegertracing/jaeger/releases) for version 2.23.0. Check its SHA-256 sum against the release's `.sha256sum.txt` file. Start it with no arguments; its default configuration uses the same ports.

### Set up the SFU and TURN secrets

The dev server needs a Realtime SFU app and a TURN key. Their IDs and secrets go in `apps/effect-cloudflare-realtime/.dev.vars`. The steps are in "Set up the SFU app and the TURN key" in `apps/effect-cloudflare-realtime/README.md`. Follow these rules:

- Use the [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`). Do not use Wrangler or the dashboard. To find a `cf` command, use `cf cli search "<task>"`.
- Do not read `.dev.vars` or `packages/effect-cloudflare-webrtc/live/.env`, and do not print the secrets. To check `.dev.vars`, show only the names: `cut -d= -f1 apps/effect-cloudflare-realtime/.dev.vars`.
- Make the app and the key only with `pnpm setup:realtime`, because it keeps the secrets out of the terminal. Run it only when `.dev.vars` does not have the four names, or when the user tells you to. Each value that it adds is a new resource in the account.
- If you are not logged in, tell the user to run `cf auth login`. Do not log in for the user.
- If `cf` stops because the login can access more than one account, show the account names to the user and ask which one to use. Then set `CLOUDFLARE_ACCOUNT_ID` for the command. Do not add `accountId` to `cloudflare.config.ts`.
- After `.dev.vars` changes, restart `pnpm dev`, so that it reads the new values.
- Deploy only when the user tells you to (see "Deploy" in the app README).

### Drive the app in a browser

Use `agent-browser` to open the app, click and fill forms, and read the page (`agent-browser snapshot`). The headless browser has no camera or microphone. You can join a room, post chat messages and raise a hand, but media does not start. Close the browser when you are done (`agent-browser close`).

`apps/effect-cloudflare-realtime/scripts/room-check.mjs` checks the room's presence rules against the running dev server:

```sh
node apps/effect-cloudflare-realtime/scripts/room-check.mjs basic   # also: extra, timeout, restart
```

### Read traces in Jaeger

In dev mode, the browser, the Worker and the room's Durable Object send their Effect spans to Jaeger. The trace context goes from the browser to the room. For the details, see "Traces" in `apps/effect-cloudflare-realtime/README.md`.

The services are `effect-cloudflare-realtime-browser` and `effect-cloudflare-realtime-worker`. Use the API v3 of Jaeger:

```sh
curl -s http://localhost:16686/api/v3/services
curl -s "http://localhost:16686/api/v3/operations?service=effect-cloudflare-realtime-worker"
curl -s "http://localhost:16686/api/v3/traces?query.service_name=effect-cloudflare-realtime-browser&query.start_time_min=<start>&query.start_time_max=<end>&query.num_traces=50"
curl -s "http://localhost:16686/api/v3/traces?query.service_name=effect-cloudflare-realtime-worker&query.operation_name=RoomHost.connect&query.start_time_min=<start>&query.start_time_max=<end>"
curl -s http://localhost:16686/api/v3/traces/<trace-id>
```

The start and end times are required, in RFC 3339 format, for example `2026-12-03T16:00:00Z`. Use `date -u -v-1H +%Y-%m-%dT%H:%M:%SZ` for one hour ago. The result is OTLP JSON (`result.resourceSpans[].scopeSpans[].spans[]`). Each span has `traceId`, `spanId`, `parentSpanId`, `name`, start and end times, `attributes` and `status`. Build the tree from `parentSpanId`.

Know these limits:

- Jaeger keeps traces in memory. A restart of Jaeger deletes them.
- A span shows only after it ends. For example, `realtime.negotiate` spans show under `realtime.session` only after the session ends.
- The cluster's handler spans (`CloudflareCluster.handler`, `CloudflareCluster.persist`) start new traces, because `@effect/platform-cloudflare` does not use the trace context of the entity message. To find the handler span for a `Room.client.*` span, match these values:
  - The time.
  - The `rpc` attribute of the handler span to the `rpc.method` attribute of the client span.
  - The `entityId` attribute of the handler span to the `room.id` attribute of the `RoomHost.*` span above the client span.
- The Workers runtime does not advance its clock between I/O operations. Thus, many Worker spans show 0 ms, and Jaeger can add a "Negative duration detected" warning to a span. This is expected.

### Read Cloudflare traces and logs in Local Explorer

The dev server also records the Cloudflare spans of each Worker and Durable Object invocation: storage calls, RPC calls, alarms, `fetch` calls and the Effect spans. It also records the `console` output of the Worker. Query them with read-only SQL:

```sh
curl -s -X POST http://localhost:5173/cdn-cgi/local/explorer/api/local/observability/query \
  -H 'Content-Type: application/json' \
  -d '{"sql":"SELECT name, count(*) AS n FROM spans GROUP BY name ORDER BY n DESC LIMIT 20"}'
```

The tables are `spans` and `logs`. Read attributes with `json(attributes)`. To clear the data before a test, send `POST /cdn-cgi/local/explorer/api/local/observability/clear`. The UI is at http://localhost:5173/cdn-cgi/local/explorer.

The Worker's calls to Jaeger also show in Local Explorer, as `fetch` spans to port 4318.

### Read the dev server log

The output of `pnpm dev` has the Worker's Effect log messages and errors. When Jaeger is not running, it has a `http proxy error: /v1/traces` line for each export from the browser, and a "Disabling exporter for 60 seconds" warning from the Worker. These lines are expected.
