# effect-cloudflare-webrtc

The next version of
[`partytracks`](https://github.com/cloudflare/partykit/tree/main/packages/partytracks), built on
[Effect](https://effect.website). It is in development and it is not
published. When it is approved, it replaces `partytracks`, and the import
paths below lose the `-effect` part.

`partytracks` pushes and pulls media tracks with the
[Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/).
It does the WebRTC negotiation, the reconnects, the device selection, and
the mute behavior.

| Entry point                              | For                                              |
| ---------------------------------------- | ------------------------------------------------ |
| `effect-cloudflare-webrtc/client`        | Applications that do not use Effect.             |
| `effect-cloudflare-webrtc/react`         | React hooks for the client above.                |
| `effect-cloudflare-webrtc/server`        | The route that adds the SFU app token.           |
| `effect-cloudflare-webrtc/effect/client` | Applications that use Effect. All logic is here. |

`effect` (version 4) is a peer dependency of each client entry point.

The design, the behavior list, and the decisions are in [`wiki/`](./wiki).

## Server

The browser must not have the SFU app token. The client sends each request
to a route of your server, and the route adds the token.

```ts
import { Hono } from "hono";
import { routePartyTracksRequest } from "effect-cloudflare-webrtc/server";

const app = new Hono();

app.all("/partytracks/*", (c) =>
  routePartyTracksRequest({
    appId: c.env.REALTIME_SFU_APP_ID,
    token: c.env.REALTIME_SFU_APP_TOKEN,
    request: c.req.raw
  })
);
```

- Only the browser that made a session can change it
  (`lockSessionToInitiator`, on by default). The response of `sessions/new`
  has a `sessionToken`, and the client sends it in the
  `X-PartyTracks-Session-Token` header. There is no cookie.
- Only `Content-Type` and `Accept` go to the Realtime API. Add more with
  `forwardHeaders`.
- With `turnServerAppId` and `turnServerAppToken`, the client gets TURN
  servers.
- With a `prefix` on a different origin, your CORS configuration must permit
  the `X-PartyTracks-Session-Token` and `Content-Type` headers.

## Client

```ts
import {
  createAudioSink,
  createPartyTracks,
  getCamera,
  getMic,
  writable
} from "effect-cloudflare-webrtc/client";

const partyTracks = createPartyTracks(); // prefix: "/partytracks"
const mic = getMic();
const camera = getCamera();

// The buttons
micButton.onclick = () => mic.toggleBroadcasting();
mic.isBroadcasting.subscribe((isBroadcasting) => {
  micButton.innerText = isBroadcasting ? "Mute" : "Unmute";
});
mic.onError((error) => console.error(error));

// Push. The track is published until `close()`.
const pushedMic = partyTracks.push(mic.broadcastTrack);
const pushedCamera = partyTracks.push(camera.broadcastTrack);

// Send the metadata to the other users, for example with a WebSocket.
pushedMic.metadata.subscribe((metadata) => {
  if (metadata) websocket.send(JSON.stringify({ type: "mic", metadata }));
});

// Pull, on the computer of a different user.
const remoteCamera = writable<TrackMetadata | undefined>(undefined);
websocket.onmessage = (event) =>
  remoteCamera.set(JSON.parse(event.data).metadata);

const pulledCamera = partyTracks.pull(remoteCamera, { preferredRid: "h" });
pulledCamera.track.subscribe((track) => {
  video.srcObject = track ? new MediaStream([track]) : null;
});

// Audio of all remote users in one element
const sink = createAudioSink({ audioElement });
const detach = sink.attach(partyTracks.pull(remoteMic).track);

// Later
await pushedCamera.close();
await partyTracks.dispose();
```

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

`partyTracks.session`, `pushed.state`, and `pulled.state` are tagged unions.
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
audio track of `getMic()` sends no data before the first click or key press
of the user, because the browser does not start an audio context earlier.

### Mute, and the camera light

`getMic()`, `getCamera()`, and `getScreenshare()` give a `broadcastTrack`
that changes between the content track and a fallback track (silence, or
black video). The change uses `replaceTrack`, so other users do not pull
again.

- `startBroadcasting()` / `stopBroadcasting()`: unmute and mute.
- `enableSource()` / `disableSource()`: when the source is disabled, the
  device is not acquired.
- The microphone stays acquired while it is muted, so that the unmute is
  immediate (`retainIdleTrack`). The camera is released when it stops, so
  that the camera light goes off.
- `localMonitorTrack` is the content also while muted, for a "you talk while
  you are muted" message.
- `broadcastTrack` and `localMonitorTrack` are active only while they have a
  subscriber. A push is a subscriber.

## React

```tsx
import {
  usePulledTrack,
  usePushedTrack,
  useReadable
} from "effect-cloudflare-webrtc/react";

function RemoteVideo({ metadata }: { metadata: TrackMetadata | undefined }) {
  const { track, state } = usePulledTrack(partyTracks, metadata, {
    preferredRid: "h"
  });
  return <Video track={track} />;
}

function MicButton() {
  const isBroadcasting = useReadable(mic.isBroadcasting);
  return (
    <button onClick={() => mic.toggleBroadcasting()}>
      {isBroadcasting ? "Mute" : "Unmute"}
    </button>
  );
}
```

Make the client and the devices outside the components, or in a context.

## Effect API

```ts
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Mic, PartyTracks } from "effect-cloudflare-webrtc/effect/client";

const program = Effect.gen(function* () {
  const partyTracks = yield* PartyTracks;
  const mic = yield* Mic.make();
  // The track is published while the scope is open.
  const pushed = yield* partyTracks.push(mic.broadcastTrack);
  yield* pushed.metadata.pipe(Stream.runForEach(sendToOtherUsers));
});

program.pipe(
  Effect.scoped,
  Effect.provide(PartyTracks.layerBrowser({ prefix: "/partytracks" })),
  Effect.runFork
);
```

The services `RealtimeApi`, `PeerConnections`, `MediaDevices`, and
`DevicePreferences` can be replaced, for example in tests. See
[wiki/04-api-effect.md](./wiki/04-api-effect.md).

## Migration from `partytracks` 0.0.x (RxJS)

| RxJS API                                                               | Plain API                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `new PartyTracks(config)`                                              | `createPartyTracks(config)`                             |
| `partyTracks.push(track$)` + `subscribe`                               | `partyTracks.push(source).metadata.subscribe(...)`      |
| `subscription.unsubscribe()`                                           | `await handle.close()`                                  |
| `partyTracks.pull(metadata$, { simulcast })`                           | `partyTracks.pull(metadata, { preferredRid }).track`    |
| `preferredRid$`, `sendEncodings$`                                      | `handle.setPreferredRid()`, `handle.setSendEncodings()` |
| `session$`, `peerConnection$`, `peerConnectionState$`, `sessionError$` | `partyTracks.session`                                   |
| `transceiver$`                                                         | `partyTracks.onTransceiver(...)`                        |
| `history`                                                              | `getApiHistory()`, `onApiEvent(...)`                    |
| `mic.isBroadcasting$`, `mic.devices$`, ...                             | `mic.isBroadcasting`, `mic.devices`, ... (`Readable`)   |
| `mic.error$`                                                           | `mic.onError(...)`                                      |
| `onDeviceFailure` option                                               | `mic.onDeviceFailure(...)`                              |
| `addTransform` / `removeTransform`                                     | `const remove = addTransform(...)`                      |
| `audioSink.cleanup()`                                                  | `await audioSink.dispose()`                             |
| `setLogLevel(level)`                                                   | The same. Also `createPartyTracks({ logLevel })`.       |
| `useObservableAsValue(x$)`                                             | `useReadable(x)`                                        |
| `of(value)`, `useValueAsObservable(value)`                             | Give the value directly.                                |
| `devices$`, `resilientTrack$`, `makeBroadcastTrack`                    | Only in the Effect API. Use `getMic()` / `getCamera()`. |

Other changes:

- A transformation is `(track, { signal }) => track` (or a promise of a
  track). `signal` aborts when the track must be released.
- A redirect of a request (for example an expired Cloudflare Access login)
  calls `onAuthRedirect`. There is no `alert()` and no page reload.
- The server sets no cookie, and `lockSessionToInitiator` is on in all
  environments. Update the server and the client together.
- `rxjs` is not a dependency. `effect` is a peer dependency.

## Development

Run these commands in this folder:

```sh
pnpm build              # dist/, which the app in apps/ imports
pnpm test               # unit tests
pnpm typecheck
pnpm check:format       # oxfmt; `pnpm format` corrects the files
pnpm check:lint         # oxlint
pnpm check:browser      # tests that need a real browser (Playwright)
pnpm live               # push and pull on a real SFU app (needs live/.env)
pnpm size               # the bundle size of each entry point
```
