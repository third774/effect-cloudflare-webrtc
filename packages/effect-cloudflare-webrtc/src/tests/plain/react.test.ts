// @vitest-environment jsdom
import { fakeBroadcast } from "../fakes/broadcast";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createElement, StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { writable } from "../../client/Readable";
import { usePulledTrack, usePushedTrack, useReadable } from "../../react/index";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { makePlainClient, sleep, until } from "./helpers";

import type { RealtimeClient } from "../../client/RealtimeClient";
import type { TrackMetadata } from "../../client/types";

const clients: RealtimeClient[] = [];
const client = () => {
  const made = makePlainClient();
  clients.push(made.realtime);
  return made;
};
afterEach(async () => {
  cleanup();
  await Promise.all(clients.splice(0).map((made) => made.dispose()));
});

const remote = (trackName: string): TrackMetadata => ({
  sessionId: "publisher",
  trackName,
  location: "remote"
});

/** Waits, and lets React apply the state changes. */
const settle = (check: () => unknown) => act(() => until(check));

describe("React hooks", () => {
  it("REACT-01 useReadable gives the current value and each change", () => {
    const first = writable(1);
    const second = writable(10);
    const { result, rerender } = renderHook(
      ({ readable }) => useReadable(readable),
      { initialProps: { readable: first } }
    );
    expect(result.current).toBe(1);
    act(() => first.set(2));
    expect(result.current).toBe(2);
    rerender({ readable: second });
    expect(result.current).toBe(10);
    act(() => first.set(3));
    expect(result.current).toBe(10);
  });

  it("REACT-02 REACT-03 usePushedTrack pushes while the component is mounted, and follows the source and the encodings", async () => {
    const { sfu, peerConnections, realtime } = client();
    const track = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    const { result, rerender, unmount } = renderHook(
      ({ source, maxBitrate }) =>
        usePushedTrack(realtime, source, {
          sendEncodings: [{ maxBitrate }]
        }),
      { initialProps: { source: track, maxBitrate: 1000 } }
    );
    expect(result.current).toEqual({
      metadata: undefined,
      state: { _tag: "WaitingForTrack" }
    });
    await settle(() => result.current.metadata);
    expect(result.current.state._tag).toBe("Published");
    const { sender } = peerConnections.latest().transceiver("0");
    expect(sender.getParameters().encodings).toEqual([{ maxBitrate: 1000 }]);

    const next = new FakeMediaStreamTrack("audio");
    rerender({ source: fakeBroadcast(next), maxBitrate: 500 });
    await settle(() => sender.track === next);
    await settle(() => sender.getParameters().encodings[0]?.maxBitrate === 500);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);

    unmount();
    await until(() => sfu.requestsTo("/tracks/close").length === 1);
  });

  it("BUG-40 usePushedTrack sends a new value after a failed call", async () => {
    const { peerConnections, realtime } = client();
    const track = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    const { result, rerender } = renderHook(
      ({ maxBitrate }) =>
        usePushedTrack(realtime, track, { sendEncodings: [{ maxBitrate }] }),
      { initialProps: { maxBitrate: 1000 } }
    );
    await settle(() => result.current.metadata);
    const { sender } = peerConnections.latest().transceiver("0");
    sender.failNext = new Error("setParameters failed");
    rerender({ maxBitrate: 500 });
    await settle(() => sender.failNext === undefined);

    rerender({ maxBitrate: 600 });
    await settle(() => sender.getParameters().encodings[0]?.maxBitrate === 600);
    expect(sender.parametersSet).toEqual([[{ maxBitrate: 600 }]]);
  });

  it("BUG-40 usePushedTrack keeps the value before a failed call as applied", async () => {
    const { peerConnections, realtime } = client();
    const track = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    const { result, rerender } = renderHook(
      ({ maxBitrate }) =>
        usePushedTrack(realtime, track, { sendEncodings: [{ maxBitrate }] }),
      { initialProps: { maxBitrate: 1000 } }
    );
    await settle(() => result.current.metadata);
    const { sender } = peerConnections.latest().transceiver("0");
    sender.failNext = new Error("setParameters failed");
    rerender({ maxBitrate: 500 });
    await settle(() => sender.failNext === undefined);

    rerender({ maxBitrate: 1000 });
    await sleep(20);
    expect(sender.parametersSet).toEqual([]);
    expect(sender.getParameters().encodings).toEqual([{ maxBitrate: 1000 }]);
  });

  it("BUG-53 usePulledTrack clears preferredRid", async () => {
    const { sfu, realtime } = client();
    const initial: { preferredRid: string | undefined } = {
      preferredRid: "h"
    };
    const { result, rerender } = renderHook(
      ({ preferredRid }: { preferredRid: string | undefined }) =>
        usePulledTrack(realtime, remote("camera"), { preferredRid }),
      { initialProps: initial }
    );
    await settle(() => result.current.track);
    expect(sfu.requestsTo("/tracks/new")[0]?.body).toMatchObject({
      tracks: [{ simulcast: { preferredRid: "h" } }]
    });

    rerender({ preferredRid: undefined });
    await settle(() => sfu.requestsTo("/tracks/update").length === 1);
    expect(sfu.requestsTo("/tracks/update")[0]?.body).toMatchObject({
      tracks: [{ simulcast: { preferredRid: "" } }]
    });
  });

  it("BUG-53 usePulledTrack sends nothing when preferredRid starts undefined", async () => {
    const { sfu, realtime } = client();
    const { result } = renderHook(() =>
      usePulledTrack(realtime, remote("camera"))
    );
    await settle(() => result.current.track);
    await sleep(20);
    expect(sfu.requestsTo("/tracks/update")).toHaveLength(0);
  });

  it("usePulledTrack pulls while the component is mounted, and follows the metadata and the preferred rid", async () => {
    const { sfu, realtime } = client();
    const noMetadata: {
      metadata: TrackMetadata | undefined;
      preferredRid: string;
    } = { metadata: undefined, preferredRid: "h" };
    const { result, rerender, unmount } = renderHook(
      ({ metadata, preferredRid }) =>
        usePulledTrack(realtime, metadata, { preferredRid }),
      { initialProps: noMetadata }
    );
    expect(result.current.track).toBeUndefined();
    rerender({ metadata: remote("camera"), preferredRid: "h" });
    await settle(() => result.current.track);
    const first = result.current.track;

    // An equal metadata object does not pull again.
    rerender({ metadata: remote("camera"), preferredRid: "q" });
    await settle(() => sfu.requestsTo("/tracks/update").length === 1);
    expect(result.current.track).toBe(first);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);

    rerender({ metadata: remote("screen"), preferredRid: "q" });
    await settle(
      () => result.current.track !== undefined && result.current.track !== first
    );
    unmount();
    await until(() => sfu.requestsTo("/tracks/close").length === 2);
  });

  it("BUG-42 React Strict Mode on an open session sends one track", async () => {
    const { sfu, realtime } = client();
    const first = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    const opened = renderHook(() => usePushedTrack(realtime, first));
    await settle(() => opened.result.current.metadata);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);

    const second = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    function Publisher() {
      usePushedTrack(realtime, second);
      return null;
    }
    render(createElement(StrictMode, null, createElement(Publisher)));
    await act(() => sleep(50));
    const requests = sfu.requestsTo("/tracks/new");
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toMatchObject({
      tracks: [{ location: "local" }]
    });
    expect(sfu.requestsTo("/tracks/close")).toHaveLength(0);
  });

  it("Q-04 React Strict Mode causes one negotiation and no close", async () => {
    const { sfu, realtime } = client();
    const track = fakeBroadcast(new FakeMediaStreamTrack("audio"));
    const states: string[] = [];
    function Publisher() {
      const { state } = usePushedTrack(realtime, track);
      states.push(state._tag);
      return null;
    }
    render(createElement(StrictMode, null, createElement(Publisher)));
    await settle(() => states.at(-1) === "Published");
    await act(() => sleep(30));
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);
    expect(sfu.requestsTo("/tracks/close")).toHaveLength(0);
    expect(sfu.requestsTo("/sessions/new")).toHaveLength(1);
  });
});
