import { NetworkQuality } from "#domain/Protocol"
import { Schema } from "effect"
import type { ConnectionStats } from "effect-cloudflare-webrtc/effect/client"

// A connection is poor when one of these limits is reached.
export const limits = {
  // The part of the packets that did not arrive.
  loss: 0.05,
  // The round trip to the SFU.
  roundTripTimeMillis: 400,
  // A loss is measured only on at least this number of packets.
  minPackets: 20
} as const

// The quality changes only after this number of samples in a row that
// disagree with it, so that one bad sample does not show an indicator.
export const poorAfterSamples = 2
export const goodAfterSamples = 3

// The parts of one statistics sample that tell the quality.
export const LinkSample = Schema.Struct({
  roundTripTimeMillis: Schema.NullOr(Schema.Number),
  // The loss from the tab to the SFU, from the SFU's receiver reports.
  uplinkLoss: Schema.NullOr(Schema.Number),
  // The loss from the SFU to the tab, for each participant that sends media.
  downlinkLoss: Schema.Array(Schema.Struct({ sessionId: Schema.String, loss: Schema.Number }))
})
export type LinkSample = typeof LinkSample.Type

const lossOf = (lost: number, packets: number) => packets >= limits.minPackets ? lost / packets : null

export const summarize = (stats: ConnectionStats): LinkSample => {
  const streams = stats.sent.flatMap((track) => track.streams)
  const reported = streams.flatMap((stream) => stream.remote === null ? [] : [{ stream, remote: stream.remote }])
  const uplinkLoss = lossOf(
    reported.reduce((sum, { remote }) => sum + remote.packetsLost, 0),
    reported.reduce((sum, { stream }) => sum + stream.packetsSent, 0)
  )
  const bySender = new Map<string, { lost: number; packets: number }>()
  for (const track of stats.received) {
    const total = bySender.get(track.metadata.sessionId) ?? { lost: 0, packets: 0 }
    bySender.set(track.metadata.sessionId, {
      lost: total.lost + track.packetsLost,
      packets: total.packets + track.packetsLost + track.packetsReceived
    })
  }
  const downlinkLoss = Array.from(bySender, ([sessionId, { lost, packets }]) => {
    const loss = lossOf(lost, packets)
    return loss === null ? [] : [{ sessionId, loss }]
  }).flat()
  return { roundTripTimeMillis: stats.transport?.roundTripTimeMillis ?? null, uplinkLoss, downlinkLoss }
}

// The tab's own connection is poor when its round trip is long, when the SFU
// misses its packets, or when it misses packets from every sender.
//
// A sender whose own connection is poor can also lose packets on the way to
// the SFU. So the media of such a sender (`poorSenders`, SFU session ids) does
// not count against the tab.
export const isPoor = (sample: LinkSample, poorSenders: ReadonlySet<string>): boolean => {
  const downlink = sample.downlinkLoss.filter((sender) => !poorSenders.has(sender.sessionId))
  return (sample.roundTripTimeMillis !== null && sample.roundTripTimeMillis >= limits.roundTripTimeMillis) ||
    (sample.uplinkLoss !== null && sample.uplinkLoss >= limits.loss) ||
    (downlink.length > 0 && downlink.every((sender) => sender.loss >= limits.loss))
}

// `streak` counts the samples in a row that disagree with `quality`.
export const NetworkState = Schema.Struct({ quality: NetworkQuality, streak: Schema.Number })
export type NetworkState = typeof NetworkState.Type

export const initialNetworkState: NetworkState = { quality: "Good", streak: 0 }

export const nextNetworkState = (state: NetworkState, poor: boolean): NetworkState => {
  if (poor === (state.quality === "Poor")) return { quality: state.quality, streak: 0 }
  const streak = state.streak + 1
  const needed = state.quality === "Good" ? poorAfterSamples : goodAfterSamples
  return streak < needed ? { quality: state.quality, streak } : { quality: poor ? "Poor" : "Good", streak: 0 }
}
