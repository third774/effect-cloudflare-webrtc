import { fakeStream } from "./fakes/broadcast";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { compareSamples } from "../effect/client/ConnectionStats";
import { RealtimeClient } from "../effect/client/RealtimeClient";
import { FakeMediaStreamTrack, FakeTransceiver } from "./fakes/FakeWebRtc";
import {
  advance,
  eventually,
  makeTestEnvironment,
  waitForTag
} from "./helpers";

import type { ConnectionStats, Sample } from "../effect/client/ConnectionStats";
import type { TrackMetadata } from "../effect/client/TrackMetadata";

const camera: TrackMetadata = {
  sessionId: "publisher",
  trackName: "camera",
  location: "remote"
};

const outbound = (packetsSent: number, timestamp: number) => ({
  type: "outbound-rtp",
  id: "out",
  timestamp,
  kind: "audio",
  bytesSent: packetsSent * 100,
  packetsSent
});

const remoteInbound = (packetsLost: number) => ({
  type: "remote-inbound-rtp",
  id: "remote-in",
  localId: "out",
  packetsLost,
  fractionLost: 0.25,
  jitter: 0.02,
  roundTripTime: 0.15
});

const inbound = (
  packetsReceived: number,
  packetsLost: number,
  timestamp: number
) => ({
  type: "inbound-rtp",
  id: "in",
  timestamp,
  kind: "video",
  bytesReceived: packetsReceived * 1000,
  packetsReceived,
  packetsLost,
  jitter: 0.01,
  framesPerSecond: 24,
  freezeCount: packetsLost === 0 ? 0 : 1
});

const transport = [
  { type: "transport", id: "t", selectedCandidatePairId: "pair" },
  {
    type: "candidate-pair",
    id: "pair",
    currentRoundTripTime: 0.08,
    availableOutgoingBitrate: 1_000_000
  }
];

const asTransceiver = (transceiver: RTCRtpTransceiver) => {
  if (!(transceiver instanceof FakeTransceiver)) {
    throw new Error("The transceiver is not a fake");
  }
  return transceiver;
};

describe("Connection statistics", () => {
  it.effect(
    "stats gives the change of each pushed and pulled track, with its name",
    () => {
      const env = makeTestEnvironment();
      return Effect.gen(function* () {
        const realtime = yield* RealtimeClient;
        const pushed = yield* realtime.push(
          fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
          { trackName: "mic" }
        );
        const pulled = yield* realtime.pull(camera);
        const sender = asTransceiver(
          (yield* waitForTag(pushed.state.get, "Published")).transceiver
        ).sender;
        const receiver = asTransceiver(
          (yield* waitForTag(pulled.state.get, "Live")).transceiver
        ).receiver;
        env.peerConnections.latest().stats = transport;
        sender.stats = [outbound(100, 0), remoteInbound(2)];
        receiver.stats = [inbound(500, 0, 0)];

        const seen: ConnectionStats[] = [];
        yield* realtime.stats({ interval: "100 millis" }).pipe(
          Stream.runForEach((stats) => Effect.sync(() => seen.push(stats))),
          Effect.forkScoped
        );
        yield* advance(1);
        sender.stats = [outbound(150, 1000), remoteInbound(7)];
        receiver.stats = [inbound(800, 10, 1000)];
        yield* advance(100);

        expect(seen).toEqual([
          {
            sessionId: "session-0",
            transport: {
              roundTripTimeMillis: 80,
              availableOutgoingBitrate: 1_000_000,
              availableIncomingBitrate: null
            },
            sent: [
              {
                trackName: "mic",
                kind: "audio",
                streams: [
                  {
                    rid: null,
                    bitrate: 40_000,
                    packetsSent: 50,
                    framesPerSecond: null,
                    qualityLimitationReason: null,
                    remote: {
                      packetsLost: 5,
                      fractionLost: 0.25,
                      jitterMillis: 20,
                      roundTripTimeMillis: 150
                    }
                  }
                ]
              }
            ],
            received: [
              {
                metadata: camera,
                kind: "video",
                bitrate: 2_400_000,
                packetsReceived: 300,
                packetsLost: 10,
                jitterMillis: 10,
                framesPerSecond: 24,
                freezeCount: 1,
                concealedFraction: null
              }
            ]
          }
        ]);
      }).pipe(Effect.scoped, Effect.provide(env.layer));
    }
  );

  it.effect("stats follows the session to the next one", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const pushed = yield* realtime.push(
        fakeStream(Stream.make(new FakeMediaStreamTrack("audio"))),
        { trackName: "mic" }
      );
      yield* waitForTag(pushed.state.get, "Published");
      const sessions: string[] = [];
      yield* realtime.stats({ interval: "10 millis" }).pipe(
        Stream.runForEach((stats) =>
          Effect.sync(() => sessions.push(stats.sessionId))
        ),
        Effect.forkScoped
      );
      yield* eventually(() => sessions.includes("session-0"));
      env.peerConnections.latest().setConnectionState("failed");
      yield* waitForTag(pushed.state.get, "Published", 2000);
      yield* eventually(() => sessions.at(-1) === "session-1", 2000);
    }).pipe(Effect.scoped, Effect.provide(env.layer));
  });

  it.effect("stats gives nothing while no session is open", () => {
    const env = makeTestEnvironment();
    return Effect.gen(function* () {
      const realtime = yield* RealtimeClient;
      const seen: ConnectionStats[] = [];
      yield* realtime.stats({ interval: "10 millis" }).pipe(
        Stream.runForEach((stats) => Effect.sync(() => seen.push(stats))),
        Effect.forkScoped
      );
      yield* advance(50);
      expect(seen).toEqual([]);
      expect(env.peerConnections.created).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(env.layer));
  });

  describe("compareSamples", () => {
    const sample = (
      received: Sample["received"][number]["inbound"]
    ): Sample => ({
      transport: null,
      sent: [],
      received: [{ metadata: camera, inbound: received }]
    });
    const audio = (
      id: string,
      counters: {
        readonly packetsLost: number;
        readonly concealedSamples: number;
        readonly totalSamplesReceived: number;
      }
    ) => ({
      type: "inbound-rtp" as const,
      id,
      timestamp: 0,
      kind: "audio" as const,
      bytesReceived: 0,
      packetsReceived: 0,
      ...counters
    });

    it("leaves out a stream that has no previous value", () => {
      const before = sample([]);
      const after = sample([
        audio("new", {
          packetsLost: 3,
          concealedSamples: 0,
          totalSamplesReceived: 0
        })
      ]);
      expect(compareSamples("s", before, after).received).toEqual([]);
    });

    it("gives the concealed part of the audio, and no negative loss", () => {
      const before = sample([
        audio("a", {
          packetsLost: 5,
          concealedSamples: 100,
          totalSamplesReceived: 1000
        })
      ]);
      const after = sample([
        audio("a", {
          packetsLost: 4,
          concealedSamples: 300,
          totalSamplesReceived: 2000
        })
      ]);
      expect(compareSamples("s", before, after).received).toMatchObject([
        { packetsLost: 0, concealedFraction: 0.2 }
      ]);
    });
  });
});
