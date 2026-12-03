// The page of the live tests (checkpoint A). It runs the Effect API of
// partytracks against a real Realtime SFU app, through the server of
// `run.ts`. The runner calls the functions of `window.live`.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import {
  PartyTracks,
  PeerConnections,
  RealtimeApi
} from "../src/effect/client/index";

import type {
  ApiHistoryEntry,
  PulledTrack,
  TrackMetadata
} from "../src/effect/client/index";
import type { LiveApi } from "./api";

const config = { prefix: "/partytracks" };

// The real peer connections, so that the runner can end one.
const peerConnections: RTCPeerConnection[] = [];

const layer = PartyTracks.layer(config).pipe(
  Layer.provide(
    Layer.succeed(
      PeerConnections,
      PeerConnections.of({
        make: (configuration) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const peerConnection = new RTCPeerConnection(configuration);
              peerConnections.push(peerConnection);
              return peerConnection;
            }),
            (peerConnection) => Effect.sync(() => peerConnection.close())
          )
      })
    )
  ),
  Layer.provide(RealtimeApi.layer(config)),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })
  )
);

const runtime = ManagedRuntime.make(layer);

const log: string[] = [];
const note = (message: string) => {
  log.push(`${(performance.now() / 1000).toFixed(2)}s ${message}`);
};

/** A video track that changes each frame, so that it always sends data. */
function canvasTrack(): MediaStreamTrack {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  const context = canvas.getContext("2d");
  let frame = 0;
  setInterval(() => {
    if (context === null) return;
    context.fillStyle = `hsl(${frame++ % 360} 80% 50%)`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "40px sans-serif";
    context.fillText(String(frame), 20, 130);
  }, 50);
  const [track] = canvas.captureStream(20).getVideoTracks();
  if (track === undefined) throw new Error("The canvas gave no video track");
  return track;
}

const publishedMetadata: TrackMetadata[] = [];
const publishScopes = new Map<string, Scope.Closeable>();

const pulls = new Map<
  string,
  {
    readonly pulled: PulledTrack<never>;
    readonly metadata: Queue.Queue<TrackMetadata>;
    readonly tracks: MediaStreamTrack[];
    readonly scope: Scope.Closeable;
  }
>();

async function receivedBytes(track: MediaStreamTrack): Promise<number> {
  const state = await runtime.runPromise(
    Effect.flatMap(PartyTracks, (partyTracks) => partyTracks.session.get)
  );
  if (state._tag !== "Open") return 0;
  const receiver = state.peerConnection
    .getReceivers()
    .find((r) => r.track === track);
  if (receiver === undefined) return 0;
  let bytes = 0;
  const report = await receiver.getStats();
  report.forEach((stat: unknown) => {
    if (
      typeof stat === "object" &&
      stat !== null &&
      "type" in stat &&
      stat.type === "inbound-rtp" &&
      "bytesReceived" in stat &&
      typeof stat.bytesReceived === "number"
    ) {
      bytes += stat.bytesReceived;
    }
  });
  return bytes;
}

const live: LiveApi = {
  log,
  publishedMetadata,

  /** Pushes a canvas track. The metadata arrives in `publishedMetadata`. */
  publish: (trackName: string) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const scope = yield* Scope.make();
        publishScopes.set(trackName, scope);
        const pushed = yield* partyTracks
          .push(Stream.make(canvasTrack()), { trackName })
          .pipe(Scope.provide(scope));
        yield* pushed.state.changes.pipe(
          Stream.runForEach((state) =>
            Effect.sync(() => {
              note(
                `push ${trackName}: ${state._tag}${
                  state._tag === "Retrying" || state._tag === "Failed"
                    ? ` ${JSON.stringify(state.error)}`
                    : ""
                }`
              );
              if (state._tag === "Published") {
                publishedMetadata.push(state.metadata);
              }
            })
          ),
          Effect.forkIn(scope)
        );
      })
    ),

  unpublish: (trackName: string) => {
    const scope = publishScopes.get(trackName);
    return scope === undefined
      ? Promise.resolve()
      : runtime.runPromise(Scope.close(scope, Exit.void));
  },

  /** Pulls a track into a video element. `update` gives it new metadata. */
  subscribe: (name: string, metadata: TrackMetadata) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const partyTracks = yield* PartyTracks;
        const scope = yield* Scope.make();
        const queue = yield* Queue.unbounded<TrackMetadata>();
        yield* Queue.offer(queue, metadata);
        const pulled = yield* partyTracks
          .pull(Stream.fromQueue(queue))
          .pipe(Scope.provide(scope));
        const tracks: MediaStreamTrack[] = [];
        pulls.set(name, { pulled, metadata: queue, tracks, scope });
        const video = document.createElement("video");
        video.muted = true;
        video.autoplay = true;
        video.playsInline = true;
        document.body.appendChild(video);
        yield* pulled.state.changes.pipe(
          Stream.runForEach((state) =>
            Effect.sync(() => {
              note(
                `pull ${name}: ${state._tag}${
                  state._tag === "Retrying" || state._tag === "Failed"
                    ? ` ${JSON.stringify(state.error)}`
                    : ""
                }`
              );
              if (state._tag === "Live") {
                tracks.push(state.track);
                video.srcObject = new MediaStream([state.track]);
              }
            })
          ),
          Effect.forkIn(scope)
        );
      })
    ),

  update: (name: string, metadata: TrackMetadata) => {
    const pull = pulls.get(name);
    return pull === undefined
      ? Promise.resolve(false)
      : runtime.runPromise(Queue.offer(pull.metadata, metadata));
  },

  unsubscribe: (name: string) => {
    const pull = pulls.get(name);
    return pull === undefined
      ? Promise.resolve()
      : runtime.runPromise(Scope.close(pull.scope, Exit.void));
  },

  /** How many tracks the pull gave, and the bytes that the last one received. */
  received: async (name: string) => {
    const pull = pulls.get(name);
    const track = pull?.tracks.at(-1);
    return {
      tracks: pull?.tracks.length ?? 0,
      bytes: track === undefined ? 0 : await receivedBytes(track)
    };
  },

  pullState: (name: string) => {
    const pull = pulls.get(name);
    return pull === undefined
      ? Promise.resolve(undefined)
      : runtime.runPromise(
          Effect.map(pull.pulled.state.get, (state) => ({
            tag: state._tag,
            error:
              state._tag === "Retrying" || state._tag === "Failed"
                ? JSON.parse(JSON.stringify(state.error))
                : undefined
          }))
        );
  },

  setPreferredRid: (name: string, rid: string) => {
    const pull = pulls.get(name);
    return pull === undefined
      ? Promise.resolve("no pull")
      : runtime.runPromise(
          pull.pulled.setPreferredRid(rid).pipe(
            Effect.match({
              onSuccess: () => "ok",
              onFailure: (error) => JSON.stringify(error)
            })
          )
        );
  },

  session: () =>
    runtime.runPromise(
      Effect.map(
        Effect.flatMap(PartyTracks, (partyTracks) => partyTracks.session.get),
        (state) => ({
          tag: state._tag,
          sessionId: state._tag === "Open" ? state.sessionId : undefined,
          connectionState:
            state._tag === "Open" ? state.connectionState : undefined
        })
      )
    ),

  /**
   * Ends the current peer connection. The connection is really closed. A
   * browser sends no event for a local `close()`, so the event is made here.
   */
  killConnection: () => {
    const peerConnection = peerConnections.at(-1);
    if (peerConnection === undefined) return false;
    peerConnection.close();
    peerConnection.dispatchEvent(new Event("connectionstatechange"));
    return true;
  },

  history: (): Promise<ReadonlyArray<ApiHistoryEntry>> =>
    runtime.runPromise(
      Effect.flatMap(PartyTracks, (partyTracks) => partyTracks.history)
    )
};

window.live = live;
