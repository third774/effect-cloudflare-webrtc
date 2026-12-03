import { MediaStatus } from "#domain/Protocol"
import { Schema } from "effect"
import type { ConnectionStats, ReceivedTrackStats, SentStreamStats } from "effect-cloudflare-webrtc/effect/client"
import { describe, expect, it } from "vitest"
import {
  initialNetworkState,
  isPoor,
  type LinkSample,
  type NetworkState,
  nextNetworkState,
  summarize
} from "./networkQuality.ts"

const sentStream = (packetsSent: number, packetsLost: number | null): SentStreamStats => ({
  rid: null,
  bitrate: 0,
  packetsSent,
  framesPerSecond: null,
  qualityLimitationReason: null,
  remote: packetsLost === null
    ? null
    : { packetsLost, fractionLost: null, jitterMillis: null, roundTripTimeMillis: null }
})

const received = (sessionId: string, packetsReceived: number, packetsLost: number): ReceivedTrackStats => ({
  metadata: { sessionId, trackName: "track", location: "remote" },
  kind: "video",
  bitrate: 0,
  packetsReceived,
  packetsLost,
  jitterMillis: null,
  framesPerSecond: null,
  freezeCount: null,
  concealedFraction: null
})

const stats = (overrides: Partial<ConnectionStats>): ConnectionStats => ({
  sessionId: "self",
  transport: null,
  sent: [],
  received: [],
  ...overrides
})

const sample = (overrides: Partial<LinkSample>): LinkSample => ({
  roundTripTimeMillis: 20,
  uplinkLoss: 0,
  downlinkLoss: [],
  ...overrides
})

const none: ReadonlySet<string> = new Set()

describe("network quality", () => {
  it("adds the loss of all sent streams that the SFU reported", () => {
    const summary = summarize(stats({
      sent: [
        { trackName: "mic", kind: "audio", streams: [sentStream(50, 5)] },
        { trackName: "camera", kind: "video", streams: [sentStream(150, 5), sentStream(100, null)] }
      ]
    }))
    expect(summary.uplinkLoss).toBe(0.05)
  })

  it("gives the loss for each sender, and none for too few packets", () => {
    const summary = summarize(stats({
      transport: { roundTripTimeMillis: 30, availableOutgoingBitrate: null, availableIncomingBitrate: null },
      received: [received("a", 90, 5), received("a", 0, 5), received("b", 10, 0)]
    }))
    expect(summary).toEqual({ roundTripTimeMillis: 30, uplinkLoss: null, downlinkLoss: [{ sessionId: "a", loss: 0.1 }] })
  })

  it("is poor for a long round trip or a loss on the way to the SFU", () => {
    expect(isPoor(sample({}), none)).toBe(false)
    expect(isPoor(sample({ roundTripTimeMillis: 400 }), none)).toBe(true)
    expect(isPoor(sample({ uplinkLoss: 0.05 }), none)).toBe(true)
  })

  it("is poor for a loss from the SFU only when the media of every sender has it", () => {
    const oneLossy = sample({ downlinkLoss: [{ sessionId: "a", loss: 0.2 }, { sessionId: "b", loss: 0 }] })
    const allLossy = sample({ downlinkLoss: [{ sessionId: "a", loss: 0.2 }, { sessionId: "b", loss: 0.1 }] })
    expect(isPoor(oneLossy, none)).toBe(false)
    expect(isPoor(allLossy, none)).toBe(true)
  })

  it("does not count the media of a sender whose own connection is poor", () => {
    const lossy = sample({ downlinkLoss: [{ sessionId: "a", loss: 0.2 }] })
    expect(isPoor(lossy, none)).toBe(true)
    expect(isPoor(lossy, new Set(["a"]))).toBe(false)
  })

  it("becomes poor after 2 poor samples and good after 3 good samples", () => {
    const run = (samples: ReadonlyArray<boolean>) =>
      samples.reduce<ReadonlyArray<NetworkState>>(
        (states, poor) => [...states, nextNetworkState(states.at(-1) ?? initialNetworkState, poor)],
        []
      ).map((state) => state.quality)
    expect(run([true, false, true, true, false, false, true, false, false, false])).toEqual([
      "Good",
      "Good",
      "Good",
      "Poor",
      "Poor",
      "Poor",
      "Poor",
      "Poor",
      "Poor",
      "Good"
    ])
  })

  it("decodes a status without network as good", () => {
    const status = Schema.decodeUnknownSync(MediaStatus)({
      audioEnabled: true,
      videoEnabled: false,
      screensharing: false,
      handRaised: false
    })
    expect(status.network).toBe("Good")
  })
})
