// The page of the live tests on the plain API. It has the same
// `window.live` functions as `page.ts`, which uses the Effect API.
import { fakeBroadcast } from "../src/tests/fakes/broadcast";
import { createRealtimeClient } from "../src/client/index";
import { writable } from "../src/client/Readable";

import type {
  ApiHistoryEntry,
  PulledTrack,
  PushedTrack,
  TrackMetadata,
  Writable
} from "../src/client/index";
import type { LiveApi, PlannedFailure } from "./api";

const realtime = createRealtimeClient({ prefix: "/realtime" });

const log: string[] = [];
const note = (message: string) => {
  log.push(`${(performance.now() / 1000).toFixed(2)}s ${message}`);
};

/** A value that the page can send to the runner. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

// Responses that the page gives in place of the server, one for each entry.
const plannedFailures: PlannedFailure[] = [];
const originalFetch = globalThis.fetch.bind(globalThis);

const requestUrl = (input: RequestInfo | URL) =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

const requestMethod = (input: RequestInfo | URL, init?: RequestInit) =>
  init?.method ??
  (typeof input === "string" || input instanceof URL ? "GET" : input.method);

globalThis.fetch = async (input, init) => {
  const url = requestUrl(input);
  const method = requestMethod(input, init);
  const index = plannedFailures.findIndex((failure) =>
    url.includes(failure.path)
  );
  const failure =
    index === -1 ? undefined : plannedFailures.splice(index, 1)[0];
  if (failure === undefined) return originalFetch(input, init);
  note(`fetch ${method} ${url}: the page answers ${failure.status}`);
  return new Response(JSON.stringify(failure.body), {
    status: failure.status,
    headers: { "content-type": "application/json" }
  });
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
const pushes = new Map<string, PushedTrack>();
const pulls = new Map<
  string,
  {
    readonly pulled: PulledTrack;
    readonly metadata: Writable<TrackMetadata | undefined>;
    readonly tracks: MediaStreamTrack[];
  }
>();

const describe = (state: { readonly _tag: string; readonly error?: unknown }) =>
  `${state._tag}${
    state._tag === "Retrying" || state._tag === "Failed"
      ? ` ${JSON.stringify(state.error)}`
      : ""
  }`;

async function receivedBytes(track: MediaStreamTrack): Promise<number> {
  const state = realtime.sessionState.get();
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
  messages: [],
  listen: () => {
    realtime.onServerEvent((event) => live.messages.push(event.data));
  },
  log,
  publishedMetadata,

  publish: async (trackName: string) => {
    const pushed = realtime.push(fakeBroadcast(canvasTrack()), { trackName });
    pushes.set(trackName, pushed);
    pushed.state.subscribe((state) => {
      note(`push ${trackName}: ${describe(state)}`);
      if (state._tag === "Published") publishedMetadata.push(state.metadata);
    });
  },

  unpublish: (trackName: string) =>
    pushes.get(trackName)?.close() ?? Promise.resolve(),

  unpublishMany: (trackNames: ReadonlyArray<string>) =>
    Promise.all(
      trackNames.map(
        (trackName) => pushes.get(trackName)?.close() ?? Promise.resolve()
      )
    ).then(() => undefined),

  pushState: (trackName: string) => {
    const state = pushes.get(trackName)?.state.get();
    if (state === undefined) return Promise.resolve(undefined);
    return Promise.resolve({
      tag: state._tag,
      error:
        state._tag === "Retrying" || state._tag === "Failed"
          ? plain(state.error)
          : undefined
    });
  },

  failNext: (failure: PlannedFailure) => {
    plannedFailures.push(failure);
  },

  subscribe: async (name: string, metadata: TrackMetadata) => {
    const target = writable<TrackMetadata | undefined>(metadata);
    const pulled = realtime.pull(target);
    const tracks: MediaStreamTrack[] = [];
    pulls.set(name, { pulled, metadata: target, tracks });
    const video = document.createElement("video");
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    document.body.appendChild(video);
    pulled.state.subscribe((state) => {
      note(`pull ${name}: ${describe(state)}`);
      if (state._tag === "Live") {
        tracks.push(state.track);
        video.srcObject = new MediaStream([state.track]);
      }
    });
  },

  update: async (name: string, metadata: TrackMetadata) => {
    const pull = pulls.get(name);
    pull?.metadata.set(metadata);
    return pull !== undefined;
  },

  unsubscribe: (name: string) =>
    pulls.get(name)?.pulled.close() ?? Promise.resolve(),

  received: async (name: string) => {
    const pull = pulls.get(name);
    const track = pull?.tracks.at(-1);
    return {
      tracks: pull?.tracks.length ?? 0,
      bytes: track === undefined ? 0 : await receivedBytes(track)
    };
  },

  pullState: async (name: string) => {
    const state = pulls.get(name)?.pulled.state.get();
    if (state === undefined) return undefined;
    const error: unknown =
      state._tag === "Retrying" || state._tag === "Failed"
        ? plain(state.error)
        : undefined;
    return { tag: state._tag, error };
  },

  setPreferredRid: (name: string, rid: string) => {
    const pull = pulls.get(name);
    return pull === undefined
      ? Promise.resolve("no pull")
      : pull.pulled.setPreferredRid(rid).then(
          () => "ok",
          (error: unknown) => JSON.stringify(error)
        );
  },

  stats: (interval: number) =>
    new Promise((resolve) => {
      const stop = realtime.onStats(
        (stats) => {
          stop();
          resolve(stats);
        },
        { interval }
      );
    }),

  session: async () => {
    const state = realtime.sessionState.get();
    return {
      tag: state._tag,
      sessionId: state._tag === "Open" ? state.sessionId : undefined,
      connectionState: state._tag === "Open" ? state.connectionState : undefined
    };
  },

  /**
   * Ends the current peer connection. The connection is really closed. A
   * browser sends no event for a local `close()`, so the event is made here.
   */
  killConnection: () => {
    const state = realtime.sessionState.get();
    if (state._tag !== "Open") return false;
    state.peerConnection.close();
    state.peerConnection.dispatchEvent(new Event("connectionstatechange"));
    return true;
  },

  history: async (): Promise<ReadonlyArray<ApiHistoryEntry>> =>
    realtime.getApiHistory()
};

window.live = live;
