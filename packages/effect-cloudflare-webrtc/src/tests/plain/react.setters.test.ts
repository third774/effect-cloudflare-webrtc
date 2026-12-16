// @vitest-environment jsdom
import { fakeBroadcast } from "../fakes/broadcast";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { usePulledTrack, usePushedTrack } from "../../react/index";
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

describe("React setters during negotiation", () => {
  it("BUG-40 usePushedTrack and usePulledTrack apply a change during negotiation", async () => {
    {
      const { sfu, peerConnections, realtime } = client();
      // The response waits, so that the push stays in `Negotiating` while the
      // encodings change.
      sfu.respondOnce("/tracks/new", {
        status: 200,
        body: {
          requiresImmediateRenegotiation: false,
          sessionDescription: { type: "answer", sdp: "{}" },
          tracks: [{ trackName: "mic", mid: "0" }]
        },
        holdBody: true
      });
      const track = fakeBroadcast(new FakeMediaStreamTrack("audio"));
      const { result, rerender } = renderHook(
        ({ maxBitrate }) =>
          usePushedTrack(realtime, track, {
            sendEncodings: [{ maxBitrate }]
          }),
        { initialProps: { maxBitrate: 1000 } }
      );
      await settle(() => sfu.requestsTo("/tracks/new").length === 1);
      rerender({ maxBitrate: 500 });
      await act(() => sleep(20));
      expect(result.current.state._tag).toBe("Negotiating");
      sfu.releaseBody();
      await settle(() => result.current.state._tag === "Published");
      const { sender } = peerConnections.latest().transceiver("0");
      expect(sender.getParameters().encodings).toEqual([{ maxBitrate: 500 }]);
    }

    {
      const { sfu, realtime } = client();
      // The response waits, so that the pull stays in `Negotiating` while the
      // layer changes.
      sfu.respondOnce("/tracks/new", {
        status: 200,
        body: {
          requiresImmediateRenegotiation: true,
          sessionDescription: {
            type: "offer",
            sdp: JSON.stringify({ receive: [{ mid: "0", kind: "video" }] })
          },
          tracks: [{ trackName: "camera", sessionId: "publisher", mid: "0" }]
        },
        holdBody: true
      });
      const { result, rerender } = renderHook(
        ({ preferredRid }) =>
          usePulledTrack(realtime, remote("camera"), { preferredRid }),
        { initialProps: { preferredRid: "h" } }
      );
      await settle(() => sfu.requestsTo("/tracks/new").length === 1);
      rerender({ preferredRid: "l" });
      await act(() => sleep(20));
      expect(result.current.state._tag).toBe("Negotiating");
      sfu.releaseBody();
      await settle(() => result.current.state._tag === "Live");
      expect(sfu.requestsTo("/tracks/update").map((r) => r.body)).toEqual([
        {
          tracks: [
            {
              location: "remote",
              sessionId: "publisher",
              trackName: "camera",
              mid: "0",
              simulcast: { preferredRid: "l" }
            }
          ]
        }
      ]);
    }
  });
});
