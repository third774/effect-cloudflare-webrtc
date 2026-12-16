import { fakeBroadcast } from "../fakes/broadcast";
import { afterEach, describe, expect, it } from "vitest";

import { setLogLevel } from "../../client/logging";
import { writable } from "../../client/Readable";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { makePlainClient, sleep, until } from "./helpers";

import type { LogEntry } from "../../client/logging";
import type { RealtimeClient } from "../../client/RealtimeClient";
import type { TrackMetadata } from "../../client/types";

const audio = () => new FakeMediaStreamTrack("audio");
const remote = (trackName: string): TrackMetadata => ({
  sessionId: "publisher",
  trackName,
  location: "remote"
});

const clients: RealtimeClient[] = [];
const client = (...args: Parameters<typeof makePlainClient>) => {
  const made = makePlainClient(...args);
  clients.push(made.realtime);
  return made;
};
afterEach(async () => {
  await Promise.all(clients.splice(0).map((made) => made.dispose()));
  setLogLevel("warn");
});

describe("plain createRealtimeClient", () => {
  it("push gives the metadata as a Readable, and close closes the track", async () => {
    const { sfu, realtime } = client();
    const pushed = realtime.push(fakeBroadcast(audio()), { trackName: "mic" });
    expect(pushed.trackName).toBe("mic");
    expect(pushed.state.get()).toEqual({ _tag: "WaitingForTrack" });
    expect(pushed.metadata.get()).toBeUndefined();
    const seen: Array<TrackMetadata | undefined> = [];
    pushed.metadata.subscribe((metadata) => seen.push(metadata));

    await until(() => pushed.state.get()._tag === "Published");
    const metadata = {
      sessionId: "session-0",
      trackName: "mic",
      location: "remote"
    };
    expect(seen).toEqual([undefined, metadata]);
    expect(realtime.sessionState.get()).toMatchObject({
      _tag: "Open",
      sessionId: "session-0"
    });

    await pushed.close();
    await until(() => sfu.requestsTo("/tracks/close").length === 1);
    expect(pushed.state.get()).toEqual({ _tag: "Closed" });
    expect(pushed.metadata.get()).toBeUndefined();
  });

  it("push with a Readable waits for a track, and a new track replaces it with no negotiation", async () => {
    const { sfu, peerConnections, realtime } = client();
    const source = fakeBroadcast();
    const pushed = realtime.push(source);
    await sleep(20);
    expect(pushed.state.get()._tag).toBe("WaitingForTrack");
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(0);

    source.set(audio());
    await until(() => pushed.metadata.get());
    const next = audio();
    source.set(next);
    const { sender } = peerConnections.latest().transceiver("0");
    await until(() => sender.track === next);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);
  });

  it("a push that is closed immediately makes no request", async () => {
    const { sfu, realtime } = client();
    const pushed = realtime.push(fakeBroadcast(audio()));
    await pushed.close();
    await sleep(20);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(0);
    expect(pushed.state.get()).toEqual({ _tag: "Closed" });
  });

  it("pull gives the track as a Readable, and new metadata pulls again", async () => {
    const { sfu, realtime } = client();
    const metadata = writable<TrackMetadata | undefined>(undefined);
    const pulled = realtime.pull(metadata, { preferredRid: "h" });
    await sleep(20);
    expect(pulled.state.get()).toEqual({ _tag: "WaitingForMetadata" });

    metadata.set(remote("camera"));
    const first = await until(() => pulled.track.get());
    expect(sfu.requestsTo("/tracks/new")[0]?.body).toMatchObject({
      tracks: [{ trackName: "camera", simulcast: { preferredRid: "h" } }]
    });
    metadata.set(remote("screen"));
    const second = await until(() => {
      const track = pulled.track.get();
      return track !== first ? track : undefined;
    });
    expect(second).not.toBe(first);
    expect(pulled.state.get()).toMatchObject({
      _tag: "Live",
      metadata: { trackName: "screen" }
    });
  });

  it("PULL-09 setPreferredRid resolves, and rejects with the error of the SFU", async () => {
    const { sfu, realtime } = client();
    const pulled = realtime.pull(remote("camera"));
    await until(() => pulled.track.get());
    await pulled.setPreferredRid("q");
    expect(sfu.requestsTo("/tracks/update")).toHaveLength(1);

    sfu.respondOnce("/tracks/update", {
      status: 200,
      body: {
        tracks: [{ mid: "0", errorCode: "update_track_error" }]
      }
    });
    await expect(pulled.setPreferredRid("f")).rejects.toMatchObject({
      _tag: "TrackError",
      errorCode: "update_track_error"
    });
  });

  it("the API events, the history, and the transceivers are given", async () => {
    const { realtime } = client({ maxApiHistory: 3 });
    const events: string[] = [];
    const directions: string[] = [];
    const stopEvents = realtime.onApiEvent((entry) =>
      events.push(`${entry.type} ${entry.endpoint.split("/").at(-1)}`)
    );
    realtime.onTransceiver((event) => directions.push(event.direction));
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    expect(events).toContain("request new");
    expect(directions).toEqual(["send"]);
    expect(realtime.getApiHistory()).toHaveLength(3);

    stopEvents();
    const count = events.length;
    const pulled = realtime.pull(remote("camera"));
    await until(() => pulled.track.get());
    expect(events).toHaveLength(count);
    expect(directions).toEqual(["send", "receive"]);
  });

  it("onStats gives the statistics of the open session until it is stopped", async () => {
    const { realtime } = client();
    const sessions: string[] = [];
    const stop = realtime.onStats((stats) => sessions.push(stats.sessionId), {
      interval: 5
    });
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => sessions.length > 0);
    expect(pushed.metadata.get()?.sessionId).toBe(sessions[0]);

    stop();
    await sleep(20);
    const count = sessions.length;
    await sleep(20);
    expect(sessions).toHaveLength(count);
  });

  it("API-05 Q-12 onAuthRedirect is called for a redirect, and the request is tried again", async () => {
    let redirects = 0;
    const { sfu, realtime } = client({
      onAuthRedirect: () => redirects++,
      retry: { initialDelay: 5 }
    });
    sfu.respondOnce("/sessions/new", "redirect");
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    expect(redirects).toBe(1);
  });

  it("the retry option limits the attempts, and the state becomes Failed", async () => {
    const { sfu, realtime } = client({
      retry: { initialDelay: 1, maxAttempts: 2 }
    });
    sfu.respondAlways("/tracks/new", {
      status: 503,
      body: { errorCode: "temporarily_unavailable_error" }
    });
    const pushed = realtime.push(fakeBroadcast(audio()));
    const failed = await until(() => {
      const state = pushed.state.get();
      return state._tag === "Failed" ? state : undefined;
    });
    expect(failed.error).toMatchObject({ _tag: "ApiResponseError" });
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(3);
  });

  it("dispose closes the handles and the session", async () => {
    const { peerConnections, realtime } = makePlainClient();
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    await realtime.dispose();
    expect(pushed.state.get()).toEqual({ _tag: "Closed" });
    expect(peerConnections.latest().signalingState).toBe("closed");
  });

  it("BUG-52 a failed setSendEncodings is logged", async () => {
    const entries: LogEntry[] = [];
    const { peerConnections, realtime } = client({
      logger: (entry) => entries.push(entry)
    });
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    const { sender } = peerConnections.latest().transceiver("0");
    entries.length = 0;

    sender.failNext = new Error("setParameters failed");
    await expect(
      pushed.setSendEncodings([{ maxBitrate: 100 }])
    ).rejects.toMatchObject({ _tag: "SenderError" });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe("warn");
  });

  it("BUG-52 a failed setPreferredRid is logged", async () => {
    const entries: LogEntry[] = [];
    const { sfu, realtime } = client({
      logger: (entry) => entries.push(entry)
    });
    const pulled = realtime.pull(remote("camera"));
    await until(() => pulled.track.get());
    entries.length = 0;

    sfu.respondOnce("/tracks/update", {
      status: 200,
      body: {
        tracks: [{ mid: "0", errorCode: "update_track_error" }]
      }
    });
    await expect(pulled.setPreferredRid("l")).rejects.toMatchObject({
      _tag: "TrackError",
      errorCode: "update_track_error"
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe("warn");
  });

  it("LOG-01 LOG-02 Q-15 the logger option gets the logs of the level and above", async () => {
    const entries: LogEntry[] = [];
    const { sfu, realtime } = client({
      logLevel: "info",
      logger: (entry) => entries.push(entry),
      retry: { initialDelay: 1 }
    });
    sfu.respondOnce("/sessions/new", "network-error");
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    const levels = new Set(entries.map((entry) => entry.level));
    expect(levels.has("warn")).toBe(true);
    expect(levels.has("info")).toBe(true);
    expect(levels.has("debug")).toBe(false);
    expect(entries[0]?.date).toBeInstanceOf(Date);
  });

  it("LOG-01 setLogLevel is the level of a client with no logLevel option", async () => {
    const entries: LogEntry[] = [];
    setLogLevel("none");
    const { sfu, realtime } = client({
      logger: (entry) => entries.push(entry),
      retry: { initialDelay: 1 }
    });
    sfu.respondOnce("/sessions/new", "network-error");
    const pushed = realtime.push(fakeBroadcast(audio()));
    await until(() => pushed.metadata.get());
    expect(entries).toEqual([]);

    setLogLevel("warn");
    sfu.respondOnce("/tracks/new", "network-error");
    const second = realtime.push(fakeBroadcast(audio()));
    await until(() => second.metadata.get());
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.level !== "info")).toBe(true);
  });
});
