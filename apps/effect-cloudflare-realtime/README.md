# Effect Cloudflare Realtime

An example and a playground for the library `effect-cloudflare-webrtc`. To
learn how to use the library, read the
[README of the repository](../../README.md).

A video conferencing app on Cloudflare. Each room is its own Durable Object,
audio and video go through Cloudflare Realtime (SFU) with
[`effect-cloudflare-webrtc`](../../packages/effect-cloudflare-webrtc), the browser UI is
built with [Effect UI](https://ui.effect.website/), and the Worker and the
Durable Object run Effect programs. Each room is an
[Effect Cluster](https://effect.website/docs/v4/api/platform-cloudflare/CloudflareCluster)
entity, so every change to a room is a typed, saved entity message.

Features: camera, microphone and screen sharing, device selection in the
lobby and in the call (the "Settings" panel), mute and
camera indicators, raised hands, speaking indicators and a notice when you
speak while muted (see [Speaking](#speaking)), poor connection indicators (see
[Connection quality](#connection-quality)), keyboard shortcuts (see
[Keyboard shortcuts](#keyboard-shortcuts)), a list of the people in the room, a grid
that shows the most active participants (see [Stage](#stage)), and a room
chat whose history the room keeps in its SQLite storage.

## How it fits together

```text
Browser (Effect UI)                     Worker (Effect HttpRouter)
  HomePage ── New meeting / Join          /api/rooms/:roomId      → Room entity: Summary
  RoomPage ── lobby, owns devices         /api/rooms/:roomId/ws   → ClusterEntity.fetch (WebSocket)
    Call ── stage, chat, controls         /realtime/*          → Realtime SFU (signed)
      │  WebSocket: Announced, PostedChat, Spoke  │
      │  ◄── Welcomed, ChangedParticipants, ...   ▼
      │                                    ClusterEntity Durable Object (one per room)
      │                                      sockets ──► Room entity messages
      └─ WebRTC push/pull ──► Realtime SFU   handlers ──► store ──► SQLite
```

- `src/domain/Protocol.ts` – the Schemas both sides share: rooms,
  participants, tracks and the WebSocket messages.
- `src/worker/index.ts` – the Worker's routes, built with `HttpRouter` from
  `effect/http`. It calls rooms with `Room.client` and forwards WebSocket
  upgrades to the room's object.
- `src/worker/Application.ts` – builds the cluster once per isolate with
  `CloudflareCluster.layer`, for the Worker and every Durable Object.
- `src/worker/RoomHost.ts` – the `ClusterEntity` Durable Object class. It
  runs the cluster's entity program, and it holds the room's hibernatable
  WebSockets and turns their events into room messages. See
  [Room state](#room-state).
- `src/worker/room/` – the `Room` entity (`RoomEntity.ts`), its handlers
  (`RoomHandlers.ts`), the model and reducer (`RoomModel.ts`), the store
  (`RoomStore.ts`) and the sockets and storage (`RoomServices.ts`).
- `src/client/media/Media.ts` – the one service that talks to the Effect API
  of `effect-cloudflare-webrtc` (devices, push, pull, audio sink). Components see
  Schema data only.
  `mounts.ts` attaches tracks to `<video>` and `<audio>` elements.
  `voiceActivity.ts` measures the level of the microphone's audio.
  `networkQuality.ts` tells from the connection statistics whether the
  tab's connection is poor.
- `src/client/room/RoomConnection.ts` – the room WebSocket as an Effect
  `Stream`. It reconnects after a drop with its resume token, sends a
  heartbeat that the room answers without waking up, and opens a new socket
  when the room stops answering. It gets the WebSocket, the page URL and the
  `pagehide` event from the `RoomBrowser` service (`RoomBrowser.ts`). The
  tests use the fake in `RoomBrowserFixture.ts`.
- `src/client/room/layout.ts` – places the video tiles with
  [good-grid](https://github.com/vaibhavshn/good-grid): 16:9 tiles, as large
  as the measured area permits. The call measures its camera area and its
  screen share area with a `ResizeObserver`.
- `src/client/room/stage.ts` – selects the participants that have a camera
  tile, and keeps each tile in its place. See [Stage](#stage).
- `src/client/pages` and `src/client/room/components` – the Effect UI
  components.

## Room state

All of a room's state is one `RoomModel` value
(`src/worker/room/RoomModel.ts`): the members, the participants that left
in the last day, and the last 200 chat messages. Each member has its public
`Participant`, its resume token, the id of the socket it uses now, the
number of its newest action, and when the room last heard from it.

### Every change is an entity message

The room is an Effect Cluster entity on `@effect/platform-cloudflare`.
Every change to a room is one message of the `Room` entity
(`src/worker/room/RoomEntity.ts`), and the entity's mailbox saves each one
before it runs:

| Message | Sent by | Action |
| --- | --- | --- |
| `Connect` | the object, when a socket opens | `Joined` or `Reconnected` |
| `Announce` | the object, for a tab's tracks and status | `Announced` |
| `PostChat` | the object, for a tab's chat message | `PostedChat` |
| `ReportSpeech` | the object, when a tab reports that its participant spoke | `Spoke` |
| `Close` | the object, when a socket closes | `Left` or `Disconnected` |
| `CheckPresence` | the room itself, every 10 seconds | `CheckedPresence` |

`Summary` only reads the room, so it is not saved. `Started` is not a
message: the handlers dispatch it once each time they are built, before
they handle any message.

The object is our own `ClusterEntity` class (`src/worker/RoomHost.ts`). It
runs the cluster's entity program, like the class in
`@effect/platform-cloudflare` does, and it also serves the WebSocket
upgrade and the hibernatable WebSocket events. It sends each event to its
own room with `Room.client`. The participant comes from the socket's
attachment, never from the tab's message.

### Reducer and store

- **Reducer.** `reduce(model, action)` is a pure function. Each action
  carries its own time, so the reducer reads no clock. It returns the same
  object when nothing changes.
- **Store.** `RoomStore.dispatch` (`src/worker/room/RoomStore.ts`) is the
  only way to change the model. It runs `reduce`, saves the rows that
  changed to SQLite in one transaction, and only then keeps the new model in
  memory. Then it sends the new participant list or the new chat messages to
  the tabs, closes the sockets that no longer belong to a participant, and
  keeps a presence check scheduled. A handler that reads the model or the
  sockets to choose an action does both in one `transaction`. A change to a
  member's `lastSeenAt` alone is not written to storage.

### Restarts

The handlers are built once each time the object starts. The build loads
the model from SQLite and dispatches `Started`, which compares the members
with the sockets that are still open:

- After hibernation, the sockets are still open, so nothing changes.
- After a deploy or a crash, the sockets are closed. Each member that was
  connected gets the full 30 seconds from the restart to come back.

Then the cluster's alarm runs each saved message that did not finish.

The mailbox saves a message and its reply in transactions of their own, not
in the handler's transaction. So a message whose state is already saved can
run again after a restart, after newer messages. The object numbers each
action when its event arrives, and saves the counter first. `reduce` then
has a rule for each action:

- **Actions that replace state** (`Announced`, `Reconnected`,
  `Disconnected`, `Left`) change a member only when they are newer than its
  newest action. All but `Reconnected` must also come from the member's
  current socket.
- **`Spoke`** changes a member only when it is newer than its newest
  action and comes from its current socket, like the actions that replace
  state.
- **`PostedChat`** adds a message once, by its id, in the order of its
  number. A late message still shows, but it does not mark its author as
  connected.
- **`Joined`** does nothing for a participant that left in the last day.
- **`Connect`** that runs again finds no open socket, so it changes nothing.

### Sockets and presence

A socket's attachment holds its connection id, its participant once the
room has let it in, and when it connected. The connection id is also the
socket's tag, so the handlers find a socket by it.

- **Drop or deploy.** A close with any code other than 1000 marks the
  member as `connected: false`. The call waits 3 seconds before showing
  "Reconnecting…" in the header, on a tile or in the people list. Each
  participant has a separate timer. Recovery clears the notice immediately.
  The tab reconnects with its participant id and resume token in the
  `Sec-WebSocket-Protocol` header and gets the same participant back, with
  its tracks, status and chat authorship. The old socket is closed with
  4000.
- **Retries.** The first retry is immediate. After another failure the tab
  waits a random 0.5–1 second. The window doubles on each failure up to
  5–10 seconds. Five seconds connected after a welcome resets the backoff.
- **Leave.** The Leave button closes with 1000, and so does the tab on
  `pagehide`. The room removes the member at once. A close with 1001 counts
  as a drop, because a proxy or a server that restarts can also send it.
- **Silent loss.** The tab sends `ping` every 5 seconds. The room's
  auto-response answers it without waking the object and records the time.
  On each tick the tab checks for more than 12.5 seconds of silence. With
  timers running normally it detects a silent socket within 17.5 seconds,
  leaving time to retry and resume before expiry.
  While the room has members or sockets, it sends itself a `CheckPresence`
  message that is due in 10 to 20 seconds (`DeliverAt`). Due times are whole
  intervals and the message's primary key, so two checks for the same time
  run once. A member that the room has not heard from for 30 seconds is
  removed, and its socket is closed with 4001. A tab that gets 4001 joins
  again as a new participant. The check also closes sockets that the room
  never let in.

The tab keeps its resume token in memory only, so a reload or a new tab
joins as a new participant. Back, Forward and a reload show the room's
lobby, never the call: `RoomPage` saves its history state with the phase
`Lobby`, and `Call` saves none (the `restore` option of Effect UI).

### Mailbox size

The cluster runtime keeps every finished message so that it can drop
duplicates, and `MessageRetention` does not work on Cloudflare yet. So each
presence check deletes all but the newest 1000 finished messages from the
runtime's `cluster_messages` and `cluster_replies` tables
(`RoomStorage.pruneMailbox`). Check this when you update
`@effect/platform-cloudflare`.

## Stage

The grid shows at most 9 camera tiles, the tab's own tile included. In a
room of 9 or fewer participants, each participant has a tile. In a larger
room, the grid shows the tab's own tile, the 7 other participants that rank
highest, and one tile that counts the others. A click on that tile opens
the list of people. Shared screens are not in the grid, and each one always
shows.

**Your own screen share.** The tab does not show its own share at full
size. A share of the entire screen, or of the window with the call, also
captures the call, so a full-size picture shows the screen inside itself
again and again. The tile has a small live preview, the text "You are
sharing your screen" and a "Stop sharing" button.

**Activity.** Each participant has `lastActiveAt`, the room's time of its
last activity:

- **Speech.** Each tab measures the level of its microphone's broadcast
  track, the track that the others hear (`Media.speech`). When the level of
  a 50 ms sample goes above about -34 dBFS, the tab sends `Spoke`, at most
  once in 2 seconds. A muted microphone sends a silent track, and the tab
  measures nothing while it is muted. The room also ignores `Spoke` from a
  participant whose status shows a muted microphone, and records speech at
  most once a second.
- **Raised hand.** An `Announced` that raises the hand is an activity.

**Rank.** A participant with a raised hand ranks above one without. Then
the participant with the more recent activity ranks higher.

**Stable places.** Each tab keeps its own order of grid slots
(`arrangeGrid`), so the tiles do not move for each change of rank:

- A participant that stays in the grid keeps its slot.
- A participant that is not in the grid takes the slot of the lowest
  participant in the grid only when it ranks higher. No other tile moves.
- The slot of a participant that left goes to the best participant that
  waits.

The tab pulls video only for the tiles that it shows. It plays the audio of
all participants.

## Speaking

While a participant speaks, the border of their tile is green, and a small
icon with three bars shows in the tile's top right corner. The bars follow
the level of the voice (see [Voice level](#voice-level)). In the list of people,
their avatar has a green ring. The icon is always in the tile, and it only
fades in and out, so nothing moves when it shows. A participant who speaks
with a raised hand has the green border. The badge in the label still shows
the hand.

**Measurement.** Each tab measures the audio itself, so the indicator does
not wait for the room. All measurements of a tab share one `AudioContext`
(`makeAudioMeter` in `src/client/media/voiceActivity.ts`), which reads the
level of each track every 50 ms. The speech detection and the speaking
indicator of a track share one analyser:

- The tab's own speech comes from the microphone's local monitor track
  (`Media.localVoice`). That track is the microphone's track also while the
  microphone is muted. The tab's own tile shows the indicator only while the
  microphone is not muted.
- The speech of another participant comes from their pulled audio track
  (`Media.remoteVoice`). The pull shares the transceiver of the pull that
  plays the audio. A muted participant is not measured.

Speech starts after 2 loud samples in a row (100 ms) and stops after 16
quiet samples in a row (800 ms), so the pauses between words do not stop it.
A sample is loud from about -34 dBFS.

### Voice level

The bars of the speaking indicator show the voice on a scale from 0 to 1
(`voiceMeter` in `src/client/media/voiceActivity.ts`):

- The scale is linear in decibels. It is empty at -45 dBFS and below, the
  quiet between words, and full at -25 dBFS and above. Normal speech after
  the browser's gain control reaches -25 dBFS, so a user does not have to
  shout to fill the bars.
- The bars go up to a louder sample at once. When the voice goes quiet, they
  keep 60% of their value at each sample, so they settle in about 300 ms.
- The middle bar is the tallest and follows the level in 60 ms. The outer
  bars follow it in 140 ms, so they move a little after it.

The level changes up to 20 times a second, so it does not go through the
Call model. The mounts `ShowOwnVoiceLevel` and `ShowRemoteVoiceLevel`
(`src/client/media/mounts.ts`) set the CSS property `--voice-level` on the
indicator, and only when the value changes by at least a hundredth. With
`prefers-reduced-motion`, the bars do not move.

**Muted notice.** When the user speaks while the microphone is muted, the
notice "You are muted. Press ⌘D to unmute." shows above the controls, with
an "Unmute" button. It stays while the user speaks, and for 3 seconds
after. A mute while the user speaks does not show it, until the user stops
and speaks again. The notice covers the stage, so nothing moves when it
shows.

## Keyboard shortcuts

In the call, the command key is Command (⌘) on macOS and iOS, and Control on
the other platforms:

| Keys | Action |
| ---- | ------ |
| ⌘D | Mute or unmute the microphone |
| ⌘E | Turn the camera off or on |
| Escape | Close the side panel: chat, people or settings |

The shortcuts work everywhere in the page, also in the chat field. The
browser does not do its own action for ⌘D and ⌘E (for example a bookmark).
The tooltips of the two buttons show their shortcut, and the buttons have
`aria-keyshortcuts`.

## Connection quality

A tile and the list of people show an icon when the participant's connection
is poor. On the tab's own tile, the title is "Your connection is poor".

Each tab measures its own connection, and sends the result in the `network`
field of its `MediaStatus` (`Good` or `Poor`). A status without `network`,
from a stored member or from a tab of an older version, decodes as `Good`.

**Samples.** Every 2 seconds, `Media.link` reads the statistics of the SFU
session (`realtime.stats()` of `effect-cloudflare-webrtc`) and keeps:

- the round trip to the SFU, from the selected ICE candidate pair;
- the loss on the way to the SFU, from the SFU's receiver reports for the
  pushed tracks;
- the loss on the way from the SFU, for each participant that the tab pulls.

A loss counts only when at least 20 packets were sent or expected in the
sample.

**Rules.** A sample is poor when one of these is true:

- The round trip is 400 ms or more.
- 5% or more of the packets to the SFU are lost.
- 5% or more of the packets from the SFU are lost for each pulled
  participant. A participant whose own status is `Poor` does not count,
  because its media can lose packets before they get to the SFU.

The status changes to `Poor` after 2 poor samples in a row, and back to
`Good` after 3 good samples in a row. While the peer connection to the SFU
is down or is made again, the status is `Poor` at once.

## Run it locally

### Set up the SFU app and the TURN key

The Worker needs a Realtime SFU app and a TURN key. Their IDs and secrets
go in `.dev.vars` in this folder. Git ignores this file. Use the
[Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`) to create
them, not Wrangler or the dashboard. Run these commands from the
repository root:

1. Install the dependencies. The app has `cf` as a dev dependency, so the
   `pnpm` scripts can run it. To run `cf` yourself in any folder, also
   install it globally with `npm install --global cf`.

   ```sh
   pnpm install
   ```

2. Log in to Cloudflare. The command opens a browser. Then make sure that
   you see the account that you want to use:

   ```sh
   cf auth login
   cf auth whoami
   ```

3. Create the SFU app and the TURN key, and write `.dev.vars`:

   ```sh
   pnpm setup:realtime                                      # a login with one account
   CLOUDFLARE_ACCOUNT_ID=<account id> pnpm setup:realtime   # a login with more than one account
   pnpm setup:realtime --profile <name>                     # another cf login (named profile)
   ```

4. Make sure that `.dev.vars` has the four names. This command shows only
   the names:

   ```sh
   cut -d= -f1 apps/effect-cloudflare-realtime/.dev.vars
   ```

The script `scripts/setup-realtime.mjs` never shows a secret, so you can
let a coding agent run it. It does these steps:

- It creates an SFU app and a TURN key, each with the name
  `effect-cloudflare-realtime`. It skips each one that `.dev.vars`
  already has. Each one that it creates is a new resource in the account.
- It writes their IDs and secrets to `.dev.vars`, as soon as `cf` returns
  them, because Cloudflare shows a secret only when it creates the app or
  the key:

  | `cf` result         | `.dev.vars`             |
  | ------------------- | ----------------------- |
  | SFU app `uid`       | `SFU_APP_ID`            |
  | SFU app `secret`    | `SFU_APP_TOKEN`         |
  | TURN key `uid`      | `TURN_SERVER_APP_ID`    |
  | TURN key `secret`   | `TURN_SERVER_APP_TOKEN` |

- It also writes the SFU values to `packages/effect-cloudflare-webrtc/live/.env`,
  which the package's `pnpm live` tests need, if that file does not
  have them yet.
- Only your user can read the two files.

**The account.** `cloudflare.config.ts` does not set an account. `cf`
uses the `CLOUDFLARE_ACCOUNT_ID` environment variable, or else the only
account that your login can access (see
[Select an account](https://developers.cloudflare.com/cf/get-started/#select-an-account)).
If your login can access more than one account, `cf` asks you which one to
use, each time. It cannot ask in the setup script, in an agent's shell or
in CI. There, it stops and lists your accounts. Then set
`CLOUDFLARE_ACCOUNT_ID` to the ID of one of them. A
[named profile](https://developers.cloudflare.com/cf/get-started/#use-named-profiles)
whose login can access only one account also prevents the question. A 403
error (`[10000] Authentication error`) means that your login has no access
to the account.

**Coding agents.** The page
[Use cf with coding agents](https://developers.cloudflare.com/cf/agents/)
tells how an agent finds and runs `cf` commands: `cf cli search` finds a
command, and `--dry-run` shows what a command changes before it changes it.

### Run the dev server

From the repository root:

```sh
pnpm dev          # builds effect-cloudflare-webrtc, then cf dev at http://localhost:5173
pnpm typecheck    # effect-cloudflare-webrtc, the Worker and the browser code
pnpm test         # effect-cloudflare-webrtc, the reducer, the entity handlers and the resume handshake (Node)
pnpm build        # production build of effect-cloudflare-webrtc and the app
node apps/effect-cloudflare-realtime/scripts/room-check.mjs basic   # presence rules against the running dev server
```

The app imports the build of `packages/effect-cloudflare-webrtc` (its `dist`
folder). After a change to the package, run `pnpm build:packages` and
restart `pnpm dev`.

You can enter the lobby and join without granting device permissions.
**Set up camera and microphone** requests both together. Unmuting or turning
on the camera requests only that device if needed. Muting keeps the microphone
available for the local speaking indicator. Turning off the camera releases it.

Open a room in two browser windows to talk to yourself. In dev mode, the
microphone starts muted, so that the tabs do not send each other echoes.

After a change to the Worker code, restart `pnpm dev`. The cluster's
initializer can be set only once per isolate, so a hot reload of the Worker
fails with "the Durable Object initializer is already set".

### Traces

In dev mode, the browser, the Worker and the room's Durable Object send
their Effect spans to a local [Jaeger](https://www.jaegertracing.io/). Start
it with Docker, from the repository root, next to `pnpm dev`:

```sh
pnpm traces       # Jaeger: OTLP on port 4318, UI at http://localhost:16686
```

The browser sends its spans through the `/otlp` proxy of the Vite server
(`vite.config.ts`), and the Worker sends them to port 4318 directly
(`src/worker/Tracing.ts`). Trace context goes from the browser to the
room in these ways:

- HTTP requests, such as the calls to the Realtime SFU, have a `traceparent` header.
- A browser cannot set headers on a WebSocket request, so the socket sends
  its `traceparent` in the query string. The Worker moves it to the header
  and gives the room's object its own span as the parent.
- Each `Announced` and `PostedChat` message has an optional `traceparent`
  field.

The cluster's entity handlers (`CloudflareCluster.handler`) start new traces,
because `@effect/platform-cloudflare` does not use the trace context of the
entity message.

Each Worker and Durable Object invocation also has a
[`cloudflare-effect-tracer`](https://www.npmjs.com/package/cloudflare-effect-tracer),
so the Effect spans show in the Cloudflare traces as well: in Local Explorer
at <http://localhost:5173/cdn-cgi/local/explorer>, and in Workers
Observability after a deploy when traces are on.

Without Jaeger, the app works as usual. The Vite server logs a proxy error
for each export of the browser, and the Worker stops exporting for 60
seconds after each failure.

## Deploy

Deploy from this folder. The first deploy uploads the SFU and TURN
credentials from `.dev.vars` as Worker secrets. The Worker keeps them, so
later deploys do not need `--secrets-file`:

```sh
pnpm --dir ../.. build:packages
cf deploy --secrets-file .dev.vars
```

`cf deploy` selects the account in the same way as the setup (see
[The account](#set-up-the-sfu-app-and-the-turn-key)): `CLOUDFLARE_ACCOUNT_ID`,
or else the only account of your login, or else it asks you. Add
`--profile <name>` to deploy with another `cf` login. The SFU app and the
TURN key do not have to be in the account of the Worker.

## Notes

- `/realtime/*` signs requests with the SFU token and gives TURN
  credentials to anyone who can reach the Worker. Put the app behind
  Cloudflare Access or add your own auth before you share it widely.
- Effect UI is in public preview and is installed from pkg.pr.new snapshots
  (see `package.json`).
