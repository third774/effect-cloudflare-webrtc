import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { TrackMetadata } from "./TrackMetadata";

/**
 * One sample of the statistics of a session. Each count and each rate is for
 * the time since the previous sample of the same RTP stream.
 */
export interface ConnectionStats {
  readonly sessionId: string;
  /** The selected ICE candidate pair. `null` while no pair is selected. */
  readonly transport: TransportStats | null;
  /** The pushed tracks. A track shows from its second sample. */
  readonly sent: ReadonlyArray<SentTrackStats>;
  /** The pulled tracks. A track shows from its second sample. */
  readonly received: ReadonlyArray<ReceivedTrackStats>;
}

export interface TransportStats {
  /** The round-trip time to the SFU, from the last STUN check. */
  readonly roundTripTimeMillis: number | null;
  /** The estimate of the browser, in bits per second. */
  readonly availableOutgoingBitrate: number | null;
  /** The estimate of the browser, in bits per second. */
  readonly availableIncomingBitrate: number | null;
}

export interface SentTrackStats {
  readonly trackName: string;
  readonly kind: "audio" | "video";
  /** One entry for each RTP stream: a simulcast track has one per layer. */
  readonly streams: ReadonlyArray<SentStreamStats>;
}

export interface SentStreamStats {
  /** The simulcast layer. `null` for a track without simulcast. */
  readonly rid: string | null;
  /** Bits per second. */
  readonly bitrate: number;
  readonly packetsSent: number;
  readonly framesPerSecond: number | null;
  /** Why the browser sends less than the source gives. Video only. */
  readonly qualityLimitationReason: QualityLimitationReason | null;
  /**
   * From the receiver reports of the SFU, which tell what arrived there.
   * `null` until the first report.
   */
  readonly remote: RemoteReceptionStats | null;
}

export type QualityLimitationReason = "none" | "cpu" | "bandwidth" | "other";

export interface RemoteReceptionStats {
  /** The packets that did not arrive at the SFU. */
  readonly packetsLost: number;
  /** The part of the packets that was lost, from 0 to 1, in the last report. */
  readonly fractionLost: number | null;
  readonly jitterMillis: number | null;
  readonly roundTripTimeMillis: number | null;
}

export interface ReceivedTrackStats {
  readonly metadata: TrackMetadata;
  readonly kind: "audio" | "video";
  /** Bits per second. */
  readonly bitrate: number;
  readonly packetsReceived: number;
  /** The packets that did not arrive from the SFU. */
  readonly packetsLost: number;
  readonly jitterMillis: number | null;
  readonly framesPerSecond: number | null;
  /** The number of video freezes. */
  readonly freezeCount: number | null;
  /**
   * The part of the audio samples that the browser made up to hide lost
   * packets, from 0 to 1.
   */
  readonly concealedFraction: number | null;
}

export interface StatsOptions {
  /** The time between two samples. Default: 2 seconds. */
  readonly interval?: Duration.Input;
}

export const defaultStatsInterval = Duration.seconds(2);

/** A transceiver of a push or a pull, and what it carries. */
export type StatsTarget =
  | {
      readonly direction: "send";
      readonly transceiver: RTCRtpTransceiver;
      readonly trackName: string;
    }
  | {
      readonly direction: "receive";
      readonly transceiver: RTCRtpTransceiver;
      readonly metadata: TrackMetadata;
    };

// --- The statistics that are used, as the browser gives them ---------------

const Kind = Schema.Literals(["audio", "video"]);
const OptionalNumber = Schema.optional(Schema.Number);

const OutboundRtp = Schema.Struct({
  type: Schema.Literal("outbound-rtp"),
  id: Schema.String,
  timestamp: Schema.Number,
  kind: Kind,
  rid: Schema.optional(Schema.String),
  bytesSent: Schema.Number,
  packetsSent: Schema.Number,
  framesPerSecond: OptionalNumber,
  qualityLimitationReason: Schema.optional(
    Schema.Literals(["none", "cpu", "bandwidth", "other"])
  )
});
type OutboundRtp = typeof OutboundRtp.Type;

const RemoteInboundRtp = Schema.Struct({
  type: Schema.Literal("remote-inbound-rtp"),
  id: Schema.String,
  localId: Schema.String,
  packetsLost: Schema.Number,
  fractionLost: OptionalNumber,
  jitter: OptionalNumber,
  roundTripTime: OptionalNumber
});
type RemoteInboundRtp = typeof RemoteInboundRtp.Type;

const InboundRtp = Schema.Struct({
  type: Schema.Literal("inbound-rtp"),
  id: Schema.String,
  timestamp: Schema.Number,
  kind: Kind,
  bytesReceived: Schema.Number,
  packetsReceived: Schema.Number,
  packetsLost: Schema.Number,
  jitter: OptionalNumber,
  framesPerSecond: OptionalNumber,
  freezeCount: OptionalNumber,
  concealedSamples: OptionalNumber,
  totalSamplesReceived: OptionalNumber
});
type InboundRtp = typeof InboundRtp.Type;

const Transport = Schema.Struct({
  type: Schema.Literal("transport"),
  selectedCandidatePairId: Schema.optional(Schema.String)
});

const CandidatePair = Schema.Struct({
  type: Schema.Literal("candidate-pair"),
  id: Schema.String,
  state: Schema.optional(Schema.String),
  nominated: Schema.optional(Schema.Boolean),
  // Firefox marks the selected pair here. It has no `transport` statistic.
  selected: Schema.optional(Schema.Boolean),
  currentRoundTripTime: OptionalNumber,
  availableOutgoingBitrate: OptionalNumber,
  availableIncomingBitrate: OptionalNumber
});
type CandidatePair = typeof CandidatePair.Type;

const KnownStat = Schema.Union([
  OutboundRtp,
  RemoteInboundRtp,
  InboundRtp,
  Transport,
  CandidatePair
]);
type KnownStat = typeof KnownStat.Type;

const decodeStat = Schema.decodeUnknownOption(KnownStat);

const knownStats = (report: RTCStatsReport): ReadonlyArray<KnownStat> => {
  const stats: KnownStat[] = [];
  report.forEach((value: unknown) => {
    const stat = decodeStat(value);
    if (Option.isSome(stat)) stats.push(stat.value);
  });
  return stats;
};

// --- Samples ----------------------------------------------------------------

/** The statistics of one session at one time, before the comparison. */
export interface Sample {
  readonly transport: TransportStats | null;
  readonly sent: ReadonlyArray<{
    readonly trackName: string;
    readonly outbound: ReadonlyArray<OutboundRtp>;
    readonly remote: ReadonlyArray<RemoteInboundRtp>;
  }>;
  readonly received: ReadonlyArray<{
    readonly metadata: TrackMetadata;
    readonly inbound: ReadonlyArray<InboundRtp>;
  }>;
}

const millis = (seconds: number | undefined) =>
  seconds === undefined ? null : seconds * 1000;

const selectedPair = (
  stats: ReadonlyArray<KnownStat>
): CandidatePair | undefined => {
  const pairs = stats.filter((stat) => stat.type === "candidate-pair");
  const selectedId = stats.find(
    (stat) => stat.type === "transport"
  )?.selectedCandidatePairId;
  return (
    pairs.find((pair) => pair.id === selectedId) ??
    pairs.find((pair) => pair.selected === true) ??
    pairs.find((pair) => pair.nominated === true && pair.state === "succeeded")
  );
};

const transportOf = (
  stats: ReadonlyArray<KnownStat>
): TransportStats | null => {
  const pair = selectedPair(stats);
  return pair === undefined
    ? null
    : {
        roundTripTimeMillis: millis(pair.currentRoundTripTime),
        availableOutgoingBitrate: pair.availableOutgoingBitrate ?? null,
        availableIncomingBitrate: pair.availableIncomingBitrate ?? null
      };
};

/**
 * Reads the statistics of the session and of each target. It fails when
 * the browser rejects a call.
 */
export const takeSample = (
  peerConnection: RTCPeerConnection,
  targets: ReadonlyArray<StatsTarget>
): Effect.Effect<Sample, unknown> =>
  Effect.gen(function* () {
    const read = (load: () => Promise<RTCStatsReport>) =>
      Effect.tryPromise({ try: load, catch: (cause) => cause }).pipe(
        Effect.map(knownStats)
      );
    const [session, ...perTarget] = yield* Effect.all(
      [
        read(() => peerConnection.getStats()),
        ...targets.map((target) =>
          read(() =>
            target.direction === "send"
              ? target.transceiver.sender.getStats()
              : target.transceiver.receiver.getStats()
          )
        )
      ],
      { concurrency: "unbounded" }
    );
    const sent: Array<Sample["sent"][number]> = [];
    const received: Array<Sample["received"][number]> = [];
    targets.forEach((target, index) => {
      const stats = perTarget[index] ?? [];
      if (target.direction === "send") {
        sent.push({
          trackName: target.trackName,
          outbound: stats.filter((stat) => stat.type === "outbound-rtp"),
          remote: stats.filter((stat) => stat.type === "remote-inbound-rtp")
        });
      } else {
        received.push({
          metadata: target.metadata,
          inbound: stats.filter((stat) => stat.type === "inbound-rtp")
        });
      }
    });
    return { transport: transportOf(session ?? []), sent, received };
  });

/** A counter can go down, for example `packetsLost` after duplicates. */
const increase = (current: number, previous: number) =>
  Math.max(0, current - previous);

const bitrate = (
  bytes: number,
  previousBytes: number,
  timestamp: number,
  previousTimestamp: number
) =>
  timestamp > previousTimestamp
    ? (increase(bytes, previousBytes) * 8 * 1000) /
      (timestamp - previousTimestamp)
    : 0;

const optionalIncrease = (
  current: number | undefined,
  previous: number | undefined
) =>
  current === undefined || previous === undefined
    ? null
    : increase(current, previous);

const sentStream = (
  outbound: OutboundRtp,
  previous: OutboundRtp,
  remote: RemoteInboundRtp | undefined,
  previousRemote: RemoteInboundRtp | undefined
): SentStreamStats => ({
  rid: outbound.rid ?? null,
  bitrate: bitrate(
    outbound.bytesSent,
    previous.bytesSent,
    outbound.timestamp,
    previous.timestamp
  ),
  packetsSent: increase(outbound.packetsSent, previous.packetsSent),
  framesPerSecond: outbound.framesPerSecond ?? null,
  qualityLimitationReason: outbound.qualityLimitationReason ?? null,
  remote:
    remote === undefined
      ? null
      : {
          packetsLost: increase(
            remote.packetsLost,
            previousRemote?.packetsLost ?? 0
          ),
          fractionLost: remote.fractionLost ?? null,
          jitterMillis: millis(remote.jitter),
          roundTripTimeMillis: millis(remote.roundTripTime)
        }
});

const receivedTrack = (
  metadata: TrackMetadata,
  inbound: InboundRtp,
  previous: InboundRtp
): ReceivedTrackStats => {
  const concealed = optionalIncrease(
    inbound.concealedSamples,
    previous.concealedSamples
  );
  const samples = optionalIncrease(
    inbound.totalSamplesReceived,
    previous.totalSamplesReceived
  );
  return {
    metadata,
    kind: inbound.kind,
    bitrate: bitrate(
      inbound.bytesReceived,
      previous.bytesReceived,
      inbound.timestamp,
      previous.timestamp
    ),
    packetsReceived: increase(
      inbound.packetsReceived,
      previous.packetsReceived
    ),
    packetsLost: increase(inbound.packetsLost, previous.packetsLost),
    jitterMillis: millis(inbound.jitter),
    framesPerSecond: inbound.framesPerSecond ?? null,
    freezeCount: optionalIncrease(inbound.freezeCount, previous.freezeCount),
    concealedFraction:
      concealed === null || samples === null || samples === 0
        ? null
        : Math.min(1, concealed / samples)
  };
};

const byId = <A extends { readonly id: string }>(
  stats: ReadonlyArray<A>
): ReadonlyMap<string, A> => new Map(stats.map((stat) => [stat.id, stat]));

/**
 * The difference between two samples of a session. An RTP stream that is
 * not in the previous sample is left out.
 */
export const compareSamples = (
  sessionId: string,
  previous: Sample,
  current: Sample
): ConnectionStats => {
  const previousOutbound = byId(previous.sent.flatMap((t) => t.outbound));
  const previousRemote = byId(previous.sent.flatMap((t) => t.remote));
  const previousInbound = byId(previous.received.flatMap((t) => t.inbound));

  const sent = current.sent.flatMap((track): ReadonlyArray<SentTrackStats> => {
    const streams = track.outbound.flatMap((outbound) => {
      const before = previousOutbound.get(outbound.id);
      if (before === undefined) return [];
      const remote = track.remote.find((r) => r.localId === outbound.id);
      return [
        sentStream(
          outbound,
          before,
          remote,
          remote === undefined ? undefined : previousRemote.get(remote.id)
        )
      ];
    });
    const kind = track.outbound[0]?.kind;
    return kind === undefined || streams.length === 0
      ? []
      : [{ trackName: track.trackName, kind, streams }];
  });

  const received = current.received.flatMap(
    (track): ReadonlyArray<ReceivedTrackStats> =>
      track.inbound.flatMap((inbound) => {
        const before = previousInbound.get(inbound.id);
        return before === undefined
          ? []
          : [receivedTrack(track.metadata, inbound, before)];
      })
  );

  return { sessionId, transport: current.transport, sent, received };
};

/**
 * Samples one session at each interval. The first sample is the base of the
 * second, so the first value comes after one interval. A sample that the
 * browser cannot give is skipped.
 */
export const sampleSession = (
  session: {
    readonly sessionId: string;
    readonly peerConnection: RTCPeerConnection;
  },
  targets: Effect.Effect<ReadonlyArray<StatsTarget>>,
  options: StatsOptions = {}
): Stream.Stream<ConnectionStats> =>
  Stream.tick(options.interval ?? defaultStatsInterval).pipe(
    Stream.mapAccumEffect(
      () => Option.none<Sample>(),
      (previous) =>
        targets.pipe(
          Effect.flatMap((current) =>
            takeSample(session.peerConnection, current)
          ),
          Effect.map(
            (sample): readonly [Option.Option<Sample>, ConnectionStats[]] => [
              Option.some(sample),
              Option.isSome(previous)
                ? [compareSamples(session.sessionId, previous.value, sample)]
                : []
            ]
          ),
          Effect.catch(() =>
            Effect.succeed<readonly [Option.Option<Sample>, ConnectionStats[]]>(
              [previous, []]
            )
          )
        )
    )
  );
