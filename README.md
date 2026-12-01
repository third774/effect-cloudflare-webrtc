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
      └─ WebRTC push/pull ──► Realtime SFU   room model in memory and SQLite
```

- `src/domain/Protocol.ts` – the Schemas both sides share: rooms,
  participants, tracks and the WebSocket messages.
- `src/worker/index.ts` – the Worker's routes, built with `HttpRouter` from
  `effect/http`. It reaches rooms through `exports.Room` from
  `cloudflare:workers`, so it needs no Durable Object binding.
- `src/worker/Room.ts` – the Durable Object class. It forwards each runtime
  event (request, socket message, socket close, alarm) to an Effect program
  in `src/worker/room/`, on a `ManagedRuntime` built from the object's state.
  See [Room state](#room-state).
- `src/client/media/Media.ts` – the one service that talks to partytracks
  (devices, push, pull, audio sink). Components see Schema data only.
  `mounts.ts` attaches tracks to `<video>` and `<audio>` elements.
- `src/client/room/RoomConnection.ts` – the room WebSocket as an Effect
  `Stream`. It reconnects after a drop with its resume token, sends a
  heartbeat that the room answers without waking up, and opens a new socket
  when the room stops answering.
- `src/client/pages` and `src/client/room/components` – the Effect UI
  components.

## Room state

All of a room's state is one `RoomModel` value in the Durable Object
(`src/worker/room/RoomModel.ts`): the members, each with its public
`Participant`, its resume token and when the room last heard from it, and the
last 200 chat messages. It works like a Redux store:

- **Actions.** `RoomAction` is a tagged union. Tabs cause `Joined`,
  `Reconnected`, `Announced`, `PostedChat` and `Left` through their sockets.
  The object causes `Disconnected` when a socket closes, `Started` each time
  it starts, and `CheckedPresence` on its alarm.
- **Reducer.** `reduce(model, action)` is a pure function. Each action
  carries its own time, so the reducer reads no clock. It returns the same
  object when nothing changes.
- **Store.** `RoomStore.dispatch` (`src/worker/room/RoomStore.ts`) is the
  only way to change the model. It runs `reduce`, saves the rows that
  changed to SQLite in one transaction, and only then keeps the new model in
  memory. Then it sends the new participant list or the new chat messages to
  the tabs, closes the sockets of members that are gone, and keeps the
  presence alarm set. One `transaction` runs at a time. A program that reads
  the model or the sockets to choose an action does both in one transaction.
  A change to a member's `lastSeenAt` alone is not written to storage.

A socket only points to its member (`{ participantId, connectedAt }` in its
attachment). So a socket can close without losing the participant:

- **Drop or deploy.** A close with any code other than 1000 or 1001 marks the
  member as `connected: false`. Other tabs show "Reconnecting…" on its tile.
  The tab reconnects with its participant id and resume token in the
  `Sec-WebSocket-Protocol` header and gets the same participant back, with
  its tracks, status and chat authorship. After a restart, the object loads
  the model from SQLite before it takes any event. `Started` gives each
  member that was connected the full 30 seconds from the restart to come
  back.
- **Leave.** The Leave button closes with 1000, and so does the tab on
  `pagehide`. The room removes the member at once. A close with 1001 counts
  as a drop, because a proxy or a server that restarts can also send it.
- **Silent loss.** The tab sends `ping` every 10 seconds. The room's
  auto-response answers it without waking the object and records the time.
  Every 10 seconds while the room has members, the alarm dispatches
  `CheckedPresence` with those times. A member that the room has not heard
  from for 30 seconds is removed, and its socket is closed with 4001. A tab
  that gets 4001 joins again as a new participant.

The tab keeps its resume token in memory only, so a reload or a new tab
joins as a new participant.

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
pnpm test         # the room reducer and the resume handshake (Node)
node scripts/room-check.mjs basic   # presence rules against the running dev server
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
