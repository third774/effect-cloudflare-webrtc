// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createElement, StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { writable } from "../../client/Readable";
import { usePulledTrack, usePushedTrack, useReadable } from "../../react/index";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { makePlainClient, sleep, until } from "./helpers";

import type { PartyTracks } from "../../client/PartyTracks";
import type { TrackMetadata } from "../../client/types";

const clients: PartyTracks[] = [];
const client = () => {
  const made = makePlainClient();
  clients.push(made.partyTracks);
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
    const { sfu, peerConnections, partyTracks } = client();
    const track = new FakeMediaStreamTrack("audio");
    const { result, rerender, unmount } = renderHook(
      ({ source, maxBitrate }) =>
        usePushedTrack(partyTracks, source, {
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
    rerender({ source: next, maxBitrate: 500 });
    await settle(() => sender.track === next);
    await settle(() => sender.getParameters().encodings[0]?.maxBitrate === 500);
    expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);

    unmount();
    await until(() => sfu.requestsTo("/tracks/close").length === 1);
  });

  it("usePulledTrack pulls while the component is mounted, and follows the metadata and the preferred rid", async () => {
    const { sfu, partyTracks } = client();
    const noMetadata: {
      metadata: TrackMetadata | undefined;
      preferredRid: string;
    } = { metadata: undefined, preferredRid: "h" };
    const { result, rerender, unmount } = renderHook(
      ({ metadata, preferredRid }) =>
        usePulledTrack(partyTracks, metadata, { preferredRid }),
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

  it("Q-04 React Strict Mode causes one negotiation and no close", async () => {
    const { sfu, partyTracks } = client();
    const track = new FakeMediaStreamTrack("audio");
    const states: string[] = [];
    function Publisher() {
      const { state } = usePushedTrack(partyTracks, track);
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
