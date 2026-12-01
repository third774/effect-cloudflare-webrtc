# Effect Calls

A video conferencing app on Cloudflare. Each room is its own Durable Object,
audio and video go through Cloudflare Realtime (SFU) with
[partytracks](https://www.npmjs.com/package/partytracks), the browser UI is
built with [Effect UI](https://ui.effect.website/), and the Worker and the
Durable Object run Effect programs.

Features: camera, microphone and screen sharing, device selection, mute and
camera indicators, raised hands, and a room chat whose history the room keeps
in its SQLite storage.

## How it fits together

```text
Browser (Effect UI)                     Worker (Effect HttpRouter)
  HomePage ── New meeting / Join          /api/rooms/:roomId      → Room.participants()
  RoomPage ── lobby, owns devices         /api/rooms/:roomId/ws   → Room.fetch (WebSocket)
    Call ── stage, chat, controls         /partytracks/*          → Realtime SFU (signed)
      │  WebSocket: Announced, PostedChat         │
      │  ◄── Welcomed, ChangedParticipants, ...   ▼
      │                                    Room Durable Object (one per room name)
      └─ WebRTC push/pull ──► Realtime SFU   hibernatable WebSockets, chat in SQLite
```

- `src/domain/Protocol.ts` – the Schemas both sides share: rooms,
  participants, tracks and the WebSocket messages.
- `src/worker/index.ts` – the Worker's routes, built with `HttpRouter` from
  `effect/http`. It reaches rooms through `exports.Room` from
  `cloudflare:workers`, so it needs no Durable Object binding.
- `src/worker/Room.ts` – the Durable Object class. It forwards each runtime
  event to an Effect program in `src/worker/room/`, on a `ManagedRuntime`
  built from the object's state. Each participant is a hibernatable
  WebSocket, with its state in the socket's attachment.
- `src/client/media/Media.ts` – the one service that talks to partytracks
  (devices, push, pull, audio sink). Components see Schema data only.
  `mounts.ts` attaches tracks to `<video>` and `<audio>` elements.
- `src/client/room/RoomConnection.ts` – the room WebSocket as an Effect
  `Stream`, with reconnects and a heartbeat that the room answers without
  waking up.
- `src/client/pages` and `src/client/room/components` – the Effect UI
  components.

## Run it locally

The Worker needs a Realtime SFU app. Create one with the Cloudflare CLI and
put its ID and secret in `.dev.vars` (see `.dev.vars.example`):

```sh
cf realtime sfu apps create --name effect-calls
```

Then:

```sh
pnpm install
pnpm dev          # cf dev, at http://localhost:5173
pnpm typecheck    # Worker and browser code
```

Open a room in two browser windows to talk to yourself.

## Deploy

`cloudflare.config.ts` selects the account. Deploy and upload the SFU
credentials as secrets:

```sh
cf deploy --secrets-file .dev.vars
```

## Notes

- `/partytracks/*` signs requests with the SFU token for anyone who can reach
  the Worker. Put the app behind Cloudflare Access or add your own auth
  before you share it widely.
- Without a TURN server, some restrictive networks can't connect. Add
  `TURN_SERVER_APP_ID` and `TURN_SERVER_APP_TOKEN` and pass them to
  `routePartyTracksRequest` in `src/worker/index.ts` to enable it.
- Effect UI is in public preview and is installed from pkg.pr.new snapshots
  (see `package.json`).
