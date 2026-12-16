# effect-cloudflare-webrtc

`effect-cloudflare-webrtc` lets browsers send and receive audio and video
through the [Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/).
It handles WebRTC negotiation, reconnects, and device selection with
fallbacks. You can mute the microphone or turn off the camera without
interrupting the call.

**Your app decides who sees and hears whom.** Each browser can pull
individual tracks, such as someone's microphone without their camera.
You can build rooms, one-to-one calls, or broadcasts.

You can also skip rooms entirely. In a game with proximity voice chat,
each player hears only nearby players. As players move, your app changes
which microphone tracks each browser pulls.

<table>
  <tr>
    <td width="50%">
      <video controls preload="none" width="100%" poster="videos/workshop/SFU-preview.jpg" src="videos/workshop/Workshop-4-SFU.mp4">
        <a href="videos/workshop/Workshop-4-SFU.mp4"><img src="videos/workshop/SFU-preview.jpg" alt="Watch how Alice sends one video stream to five viewers through the SFU"></a>
      </video>
      <a href="videos/workshop/Workshop-4-SFU.mp4"><strong>▶ How the Cloudflare Realtime SFU works</strong></a> · 1:34
    </td>
    <td width="50%">
      <video controls preload="none" width="100%" poster="videos/workshop/Library-preview.jpg" src="videos/workshop/Workshop-4-Library.mp4">
        <a href="videos/workshop/Workshop-4-Library.mp4"><img src="videos/workshop/Library-preview.jpg" alt="Watch how the library keeps Alice’s call running when she changes cameras"></a>
      </video>
      <a href="videos/workshop/Workshop-4-Library.mp4"><strong>▶ Push and pull with effect-cloudflare-webrtc</strong></a> · 4:25
    </td>
  </tr>
</table>

Suppose Alice shares her camera with Bob. To push or pull a track, each
browser sends setup requests through your server.

**Either browser → your server → Cloudflare Realtime API**

On your server, [`routeRealtimeRequest`](#server) adds the SFU app token
and forwards each request. The token stays on the server.

The video and the information Bob needs to find it take separate paths.

```mermaid
flowchart LR
    A["Alice's browser"] -->|Video| S["Cloudflare Realtime SFU"]
    S -->|Video| B["Bob's browser"]
    A -.->|Track metadata| D["Your app"]
    D -.->|Track metadata| B
```

Alice sends her video to the SFU once, even if many people watch. Your app
passes the track metadata to Bob, for example over a WebSocket. Bob uses
that metadata to pull the video from the SFU.

## Install

```sh
npm install effect-cloudflare-webrtc effect
```

`effect` (version 4) is a peer dependency, also for the plain client API.

The package is not on npm yet. Until it is, build it from this repository
and install the tarball:

```sh
git clone https://github.com/third774/effect-cloudflare-webrtc.git
cd effect-cloudflare-webrtc
pnpm install
pnpm build:packages
pnpm --dir packages/effect-cloudflare-webrtc pack --pack-destination <your project>
cd <your project>
npm install ./effect-cloudflare-webrtc-0.0.0.tgz effect
```

## Create the SFU app and the TURN key

The server route needs a Realtime SFU app. A TURN key is optional, but we
recommend setting one up. When a firewall blocks a browser's direct
connection to the SFU, a TURN server can relay the media so the user can
still join the call.

[Cloudflare bills SFU and TURN usage together](https://developers.cloudflare.com/realtime/sfu/pricing/).
When Cloudflare TURN relays traffic for the Cloudflare SFU, you pay for
that traffic only once.

Create both with the [Cloudflare CLI](https://developers.cloudflare.com/cf/)
(`cf`). Do not use Wrangler or the dashboard.

```sh
npm install --global cf
cf auth login
```

`cf` returns each one as JSON with a `uid` (the ID) and a `secret` (the
token). Cloudflare shows the secret only when it creates the app or the
key. These commands write both values to `.dev.vars`, and they never show
the secret in the terminal, so a coding agent can run them:

```sh
save='let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const{uid,secret}=JSON.parse(s);require("node:fs").appendFileSync(".dev.vars",`${process.argv[1]}_ID=${uid}\n${process.argv[1]}_TOKEN=${secret}\n`,{mode:0o600})})'
cf realtime sfu apps create --name my-app | node -e "$save" SFU_APP            # SFU_APP_ID, SFU_APP_TOKEN
cf realtime turn keys create --name my-app | node -e "$save" TURN_SERVER_APP   # TURN_SERVER_APP_ID, TURN_SERVER_APP_TOKEN
cut -d= -f1 .dev.vars   # shows only the names
```

- Add `.dev.vars` to `.gitignore`. A coding agent must not read it.
- `cf dev` reads `.dev.vars` as the Worker's local secrets. To upload them
  to the deployed Worker, run `cf deploy --secrets-file .dev.vars`.
- `cf` uses the account in the `CLOUDFLARE_ACCOUNT_ID` environment
  variable, or `accountId` in `cloudflare.config.ts`, or else the only
  account of your login. If your login can access more than one account,
  `cf` asks which one to use. In a pipe, in an agent's shell or in CI, it
  cannot ask: it stops and lists the accounts. Then set
  `CLOUDFLARE_ACCOUNT_ID`. See
  [Select an account](https://developers.cloudflare.com/cf/get-started/#select-an-account).
- A coding agent finds other `cf` commands with `cf cli search "<task>"`.
  See [Use cf with coding agents](https://developers.cloudflare.com/cf/agents/).

## Package entry points

The examples use the plain client API. If your app uses Effect, see the
[Effect API](#effect-api).

| Entry point                              | For                                                            |
| ---------------------------------------- | -------------------------------------------------------------- |
| `effect-cloudflare-webrtc/client`        | The plain client API, for applications that do not use Effect. |
| `effect-cloudflare-webrtc/react`         | React hooks for the plain client API.                          |
| `effect-cloudflare-webrtc/server`        | The route that adds the SFU app token.                         |
| `effect-cloudflare-webrtc/effect/client` | The Effect client API.                                       |
| `effect-cloudflare-webrtc/effect/server` | The Effect handler and router layer for the SFU proxy.         |

## Server

The browser must not have the SFU app token. The client sends each request
to a route on your server, which adds the token.

> [!IMPORTANT]
> **Your app controls access to this route.** Before calling
> `routeRealtimeRequest`, check who is making the request and whether
> they may perform the requested action. The default session lock protects
> existing sessions, but anyone who can reach an unguarded route can create
> a session or request TURN credentials if you configured TURN.

This Cloudflare Worker example shows where to add those checks.

```ts
import { routeRealtimeRequest } from "effect-cloudflare-webrtc/server";

interface Env {
  SFU_APP_ID: string;
  SFU_APP_TOKEN: string;
  TURN_SERVER_APP_ID: string;
  TURN_SERVER_APP_TOKEN: string;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/realtime/")) {
      // Apply your app's access rules here. Reject unauthorized requests
      // before passing them to routeRealtimeRequest.
      return routeRealtimeRequest({
        appId: env.SFU_APP_ID,
        token: env.SFU_APP_TOKEN,
        turnServerAppId: env.TURN_SERVER_APP_ID,
        turnServerAppToken: env.TURN_SERVER_APP_TOKEN,
        request
      });
    }
    return new Response("Not found", { status: 404 });
  }
} satisfies ExportedHandler<Env>;
```

`routeRealtimeRequest` takes a standard `Request` and returns a `Response`,
so it works in each framework, for example
`app.all("/realtime/*", (c) => routeRealtimeRequest({ ..., request: c.req.raw }))`
in Hono. The route must accept all methods.

- By default, changing a session requires its session token
  (`lockSessionToInitiator`). The response of `sessions/new`
  has a `sessionToken`, and the client sends it in the
  `X-RealtimeClient-Session-Token` header. There is no cookie.
- Only `Content-Type` and `Accept` go to the Realtime API. Add more with
  `forwardHeaders`.
- Without `turnServerAppId` and `turnServerAppToken`, the client gets only
  public STUN servers.
- For a route other than `/realtime/*`, set `prefix` on the server and on
  the client. With a `prefix` on a different origin, your CORS configuration
  must permit the `X-RealtimeClient-Session-Token` and `Content-Type` headers.
- The route gives TURN credentials to anyone who can reach it. Put your
  application behind authentication, for example Cloudflare Access, before
  you share it widely.

## Client

```ts
import {
  createAudioSink,
  createRealtimeClient,
  createMediaSources,
  writable,
  type TrackMetadata
} from "effect-cloudflare-webrtc/client";

const client = createRealtimeClient(); // prefix: "/realtime"
const media = createMediaSources({
  microphone: { broadcasting: true },
  camera: { broadcasting: true }
});
const { microphone: mic, camera } = media;
startButton.onclick = () => media.acquire().catch(console.error);

// The buttons
micButton.onclick = () => mic.toggleBroadcasting().catch(console.error);
cameraButton.onclick = () => camera.toggleBroadcasting().catch(console.error);
mic.isBroadcasting.subscribe((isBroadcasting) => {
  micButton.innerText = isBroadcasting ? "Mute" : "Unmute";
});
mic.onError((error) => console.error(error));

// Push. The track is published until `close()`.
const pushedMic = client.push(mic.broadcastTrack);
const pushedCamera = client.push(camera.broadcastTrack);

// Send the metadata to the other users, for example with a WebSocket.
pushedMic.metadata.subscribe((metadata) => {
  if (metadata) websocket.send(JSON.stringify({ type: "mic", metadata }));
});

// Pull, on the computer of a different user.
const remoteCamera = writable<TrackMetadata | undefined>(undefined);
websocket.onmessage = (event) =>
  remoteCamera.set(JSON.parse(event.data).metadata);

const pulledCamera = client.pull(remoteCamera, { preferredRid: "h" });
pulledCamera.track.subscribe((track) => {
  video.srcObject = track ? new MediaStream([track]) : null;
});

// Audio of all remote users in one element
const sink = createAudioSink({ audioElement });
const detach = sink.attach(client.pull(remoteMic).track);

// Later
await pushedCamera.close();
await media.dispose();
await client.dispose();
```

`createScreenShareSource()` gives the screen share. It has a `video` and an `audio`
track, and each one has its own `broadcastTrack` to push:
`client.push(screenshare.video.broadcastTrack)`. Its
`startBroadcasting()` shows the browser's prompt.

### `Readable`

Each value that changes is a `Readable<T>`:

```ts
interface Readable<T> {
  get(): T; // the current value
  subscribe(listener: (value: T) => void): () => void; // calls immediately
}
```

It works with `useSyncExternalStore`, it is a Svelte store, and
`rxjs.from(readable)` works. `writable(initial)` makes one that you set.

### States

`client.sessionState`, `pushed.state`, and `pulled.state` are tagged unions.
Use them to show the user what occurs:

```ts
pushedMic.state.subscribe((state) => {
  if (state._tag === "Retrying") console.warn("mic push failed", state.error);
});
```

| Push state          | Meaning                                                              |
| ------------------- | -------------------------------------------------------------------- |
| `WaitingForTrack`   | The source has given no track.                                       |
| `WaitingForSession` | The session is not open, for example during a reconnect.             |
| `Negotiating`       | The request is in progress.                                          |
| `WaitingForData`    | The SFU accepted the track. The track has sent no data yet.          |
| `Published`         | Other users can pull the track. The state has the `metadata`.        |
| `Retrying`          | The last attempt failed (`error`). The next one comes after a delay. |
| `Failed`            | No more attempts are made.                                           |
| `Closed`            | `close()` was called.                                                |

A push stays in `WaitingForData` while its track sends no data. The fallback
audio track of `createMicrophoneSource()` sends no data before the first click or key press
of the user, because the browser does not start an audio context earlier.

### Muting the microphone and turning off the camera

The microphone and camera sources each expose a `broadcastTrack`. The screen
share source exposes one on each of its audio and video tracks. Each `broadcastTrack`
changes between the content track and a fallback track (silence, or
black video). The change uses `replaceTrack`, so other users do not pull
again.

For microphones and cameras, capture and broadcasting have separate controls.

- `camera.stopBroadcasting()` and toggling video off send black frames on the
  open push. The camera stays live while `localMonitorTrack` has subscribers.
  If there are none, or the last one leaves while video is off, capture stops.
  Starting again reuses the live track or reacquires the camera as needed.
  Muting the microphone keeps local audio active.
- Call `media.acquire()` from a user action to request both idle devices in one
  browser call. The browser controls how many prompts appear. Handle rejection
  in the button handler and let the user try either device separately.
- For one device, call `media.microphone.acquire()` or `media.camera.acquire()`.
  Standalone `createMicrophoneSource()` and `createCameraSource()` work the same way.
  Subscribing does not start the first capture. After an automatic camera
  release, the first new `localMonitorTrack` subscriber restarts local video
  if the browser still reports `granted`. The push keeps sending black frames.
  After `release()`, or if permission is unknown, denied or requires a prompt,
  call `acquire()` to open the device again.
  Calling `startBroadcasting()` or toggling on starts that device if needed.
  Both return promises that reject if capture fails.
- `release()` frees a device and preserves its broadcast preference. Use
  `stopBroadcasting()` for camera off so a later preview stays local.
  Call `media.release()` to release both or `media.dispose()` when finished.
- Read `isAcquiring` while waiting for permission or the first track.
  `isAcquired` stays true for a muted microphone or a live camera preview.
- Use `localMonitorTrack` for a local level meter or a “you're muted”
  reminder. It can carry live audio while muted. `push` and `usePushedTrack`
  accept only a source's `broadcastTrack`, which follows the broadcast controls.
- `broadcastTrack` and `localMonitorTrack` are active only while they have a
  subscriber. A push is a subscriber.

**Breaking change for push inputs:** `push`, `pushStream` and `usePushedTrack`
now require a source's `broadcastTrack`. For example, replace `client.push(track)`
or `client.push(camera.localMonitorTrack)` with `client.push(camera.broadcastTrack)`.
Use `camera.localMonitorTrack` only for local previews. This keeps live video
out of the call when broadcasting is off.

When migrating device controls, replace `enable()` with `await acquire()` and
`disable()` with `await release()`. Remove the old `enabled` and `keepSourceAlive`
options. To unmute directly, `await mic.startBroadcasting()` is sufficient.
Screen sharing retains its existing controls.

### SFU server events

Use `onServerEvent` to connect before you have a track to push or pull.
You can also subscribe during a call. No camera or microphone is required.

```ts
const unsubscribe = client.onServerEvent(({ data }) => {
  // Check the payload before using it.
  if (typeof data === "string") console.log(data);
});

// When you no longer need server events:
unsubscribe();
```

Every session waits for the peer connection to connect and the `server-events`
DataChannel to open before it pushes or pulls a track. This also applies on
reconnect, even without listeners. If you use a custom proxy, allow
`POST /sessions/:id/datachannels/establish` and `PUT /sessions/:id/renegotiate`.
If setup fails, the session cannot start media.

Listeners share one channel per session and follow
reconnects. A listener keeps the session open. When the last listener leaves,
active pushes and pulls continue. Firefox still reserves a video section
without a track to prevent codec conflicts when a video pull precedes a push.

[Cloudflare documents the channel setup](https://developers.cloudflare.com/realtime/sfu/get-started/connection-patterns/#send-messages-between-two-endpoints)
but does not specify a message format. The library delivers the browser's
`MessageEvent<unknown>` without parsing `data`. Pass a second callback to
`onServerEvent` to handle terminal errors. Use `client.sessionState`
to check the connection. The channel can be open without receiving messages.

### Connection statistics

`onStats` gives a sample of the statistics of the open session every
2 seconds. Each count and each rate is for the time since the previous
sample. Nothing comes while no session is open, and `onStats` does not keep a
session open.

```ts
const stop = client.onStats((stats) => {
  // The round trip to the SFU, from the selected ICE candidate pair.
  console.log(stats.transport?.roundTripTimeMillis);
  // The packets of a pushed track that did not arrive at the SFU, from the
  // receiver reports of the SFU. One entry for each simulcast layer.
  for (const track of stats.sent) console.log(track.trackName, track.streams);
  // The packets of a pulled track that did not arrive from the SFU.
  for (const track of stats.received)
    console.log(track.metadata.sessionId, track.packetsLost);
});
```

A value that the browser does not give is `null`. For example, Firefox does
not give `availableOutgoingBitrate` and `qualityLimitationReason`, and no
browser gives `availableIncomingBitrate` for a connection to the SFU.

## React

```tsx
import {
  usePulledTrack,
  usePushedTrack,
  useReadable
} from "effect-cloudflare-webrtc/react";

function RemoteVideo({ metadata }: { metadata: TrackMetadata | undefined }) {
  const { track, state } = usePulledTrack(client, metadata, {
    preferredRid: "h"
  });
  return <Video track={track} />;
}

function MicButton() {
  const isBroadcasting = useReadable(mic.isBroadcasting);
  return (
    <button onClick={() => mic.toggleBroadcasting().catch(console.error)}>
      {isBroadcasting ? "Mute" : "Unmute"}
    </button>
  );
}
```

Make the client and the devices outside the components, or in a context.

## Effect API

On the server, mount the proxy on your Effect router. The JavaScript
`routeRealtimeRequest` wrapper runs the same implementation with Fetch.

```ts
import { FetchHttpClient, HttpRouter } from "effect/http";
import { Realtime } from "effect-cloudflare-webrtc/effect/server";

const RealtimeLive = Realtime.layer({
  appId: env.SFU_APP_ID,
  token: env.SFU_APP_TOKEN,
  turnServerAppId: env.TURN_SERVER_APP_ID,
  turnServerAppToken: env.TURN_SERVER_APP_TOKEN
}).pipe(HttpRouter.provideRequest(FetchHttpClient.layer));
```

Protect this route with your application's access checks. See the
[Effect server guide](./packages/effect-cloudflare-webrtc/docs/effect-api.md#server)
for custom handlers and HttpApi integration.

For an application that is built with Effect, use
`effect-cloudflare-webrtc/effect/client` instead of the plain client API.
The plain client API is a wrapper around it. The Effect API gives services,
layers, scopes and streams in place of callbacks and `Readable` values:

```ts
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { MicrophoneSource, RealtimeClient } from "effect-cloudflare-webrtc/effect/client";

const program = Effect.gen(function* () {
  const client = yield* RealtimeClient;
  const mic = yield* MicrophoneSource.make({ broadcasting: true });
  yield* mic.acquire;
  // The track is published while the scope is open.
  const pushed = yield* client.push(mic.broadcastTrack);
  yield* pushed.metadata.pipe(Stream.runForEach(sendToOtherUsers));
});

program.pipe(
  Effect.scoped,
  Effect.provide(RealtimeClient.layerBrowser({ prefix: "/realtime" })),
  Effect.runFork
);
```

The guide to the Effect API is
[`docs/effect-api.md`](./packages/effect-cloudflare-webrtc/docs/effect-api.md).
It tells about the layers and their options, push and pull, the states, the
microphone, the camera, the screen share, the audio sink, the statistics,
the typed errors, and how to replace the services in tests.

## This repository

This library is inspired by
[`partytracks`](https://github.com/cloudflare/partykit/tree/main/packages/partytracks).

| Folder                                                                     | What it is                                                                                                                                                              |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/effect-cloudflare-webrtc`](./packages/effect-cloudflare-webrtc) | The library. Its [`DEVELOPMENT.md`](./packages/effect-cloudflare-webrtc/DEVELOPMENT.md) tells how to develop and test it. Its `wiki/` has the design and the decisions. |
| [`apps/effect-cloudflare-realtime`](./apps/effect-cloudflare-realtime)     | A video call app that uses the library, as an example and a playground. Its README tells how to set it up and run it.                                                   |

From the repository root:

```sh
pnpm install
pnpm typecheck   # builds the library, then type-checks the library and the app
pnpm test        # the tests of the library and the app
pnpm build       # builds the library and the app
```
