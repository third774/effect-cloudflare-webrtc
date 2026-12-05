// Property tests of the functions that have no effects: the error table,
// the device order, and the statistics comparison.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { compareSamples } from "../../effect/client/ConnectionStats";
import {
  ApiAuthRedirect,
  ApiInvalidResponse,
  ApiResponseError,
  ApiTransportError,
  NegotiationOutcomeUnknown,
  PeerConnectionFailed,
  TrackError,
  TransceiverNotFound
} from "../../effect/client/Errors";
import { sortByPriority } from "../../effect/client/internal/devicePriority";
import { errorAction } from "../../effect/client/internal/errorAction";
import { makeDevice } from "../fakes/FakeMedia";

import type { Sample } from "../../effect/client/ConnectionStats";
import type { DeviceReference } from "../../effect/client/internal/devicePriority";

const actions = ["Retry", "Fail", "ReplaceSession"];

const errorCode = fc.oneof(
  fc.string(),
  fc.constantFrom(
    "session_error",
    "invalid_session_description",
    "not_found_track_error",
    "unauthorized",
    "close_track_error"
  )
);

const otherError = fc.constantFrom(
  new ApiTransportError({ endpoint: "/x", cause: "x" }),
  new ApiInvalidResponse({ endpoint: "/x", status: 200, message: "x" }),
  new ApiAuthRedirect({ endpoint: "/x" }),
  new NegotiationOutcomeUnknown({ step: "x", cause: "x" }),
  new PeerConnectionFailed({ reason: "ice-failed" }),
  new TransceiverNotFound({ trackName: "x" })
);

describe("errorAction (property)", () => {
  it("gives one of the three actions for each error code of the SFU", () => {
    fc.assert(
      fc.property(
        errorCode,
        fc.integer({ min: 0, max: 599 }),
        (errorCode, status) => {
          expect(actions).toContain(errorAction(new TrackError({ errorCode })));
          expect(actions).toContain(
            errorAction(
              new ApiResponseError({ endpoint: "/x", status, errorCode })
            )
          );
        }
      ),
      { numRuns: 2000 }
    );
  });

  it("gives one of the three actions for each error with no error code", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          otherError,
          fc
            .integer({ min: 0, max: 599 })
            .map((status) => new ApiResponseError({ endpoint: "/x", status }))
        ),
        (error) => {
          expect(actions).toContain(errorAction(error));
        }
      )
    );
  });

  it("does not depend on the status when the error code is known", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "unauthorized",
          "not_found_track_error",
          "invalid_session_description"
        ),
        fc.integer({ min: 0, max: 599 }),
        fc.integer({ min: 0, max: 599 }),
        (errorCode, a, b) => {
          const action = (status: number) =>
            errorAction(
              new ApiResponseError({ endpoint: "/x", status, errorCode })
            );
          expect(action(a)).toBe(action(b));
        }
      )
    );
  });
});

// --- Device order -----------------------------------------------------------

const kind = fc.constantFrom<MediaDeviceKind>("audioinput", "videoinput");
const label = fc.oneof(
  fc.constantFrom(
    "",
    "Built-in",
    "USB",
    "Virtual MicrophoneSource",
    "iPhone Microphone"
  ),
  fc.string({ maxLength: 6 })
);
const device = fc
  .record({ kind, label })
  .map(({ kind, label }) => makeDevice(kind, label));
const reference: fc.Arbitrary<DeviceReference> = fc.record({ kind, label });

const isUnlikely = (device: MediaDeviceInfo) => {
  const lower = device.label.toLowerCase();
  return lower.includes("virtual") || lower.includes("iphone microphone");
};
const matches = (reference: DeviceReference, device: MediaDeviceInfo) =>
  reference.kind === device.kind && reference.label === device.label;

describe("sortByPriority (property)", () => {
  const input = fc.record({
    devices: fc.array(device, { maxLength: 8 }),
    preferred: fc.option(reference, { nil: undefined }),
    deprioritized: fc.array(reference, { maxLength: 4 })
  });

  it("gives each device once", () => {
    fc.assert(
      fc.property(input, ({ devices, preferred, deprioritized }) => {
        const sorted = sortByPriority(devices, preferred, deprioritized);
        expect(sorted).toHaveLength(devices.length);
        expect(new Set(sorted)).toEqual(new Set(devices));
      })
    );
  });

  it("puts the groups in the documented sequence, and keeps the sequence in a group", () => {
    // The documented sequence: the preferred device, the other devices, the
    // deprioritized devices, the virtual devices. A deprioritized device is
    // never first because it is preferred.
    const group = (
      device: MediaDeviceInfo,
      preferred: DeviceReference | undefined,
      deprioritized: ReadonlyArray<DeviceReference>
    ) => {
      const isDeprioritized = deprioritized.some((item) =>
        matches(item, device)
      );
      if (
        !isDeprioritized &&
        preferred !== undefined &&
        matches(preferred, device)
      )
        return 0;
      if (isUnlikely(device)) return 3;
      return isDeprioritized ? 2 : 1;
    };
    fc.assert(
      fc.property(input, ({ devices, preferred, deprioritized }) => {
        const sorted = sortByPriority(devices, preferred, deprioritized);
        const unique = (r: DeviceReference) =>
          !!r.label && devices.filter((d) => matches(r, d)).length === 1;
        const groups = sorted.map((d) =>
          group(
            d,
            preferred && unique(preferred) ? preferred : undefined,
            deprioritized.filter(unique)
          )
        );
        expect(groups).toEqual([...groups].sort((a, b) => a - b));
        for (let i = 1; i < sorted.length; i++) {
          const before = sorted[i - 1];
          const after = sorted[i];
          if (before === undefined || after === undefined) continue;
          if (groups[i - 1] === groups[i]) {
            expect(devices.indexOf(before)).toBeLessThan(
              devices.indexOf(after)
            );
          }
        }
      })
    );
  });
});

// --- Statistics ---------------------------------------------------------------

const counters = fc.record({
  bytes: fc.nat(),
  packets: fc.nat(),
  lost: fc.nat(),
  concealed: fc.nat(),
  samples: fc.nat(),
  freezes: fc.nat()
});
type Counters = typeof counters extends fc.Arbitrary<infer A> ? A : never;

const metadata = {
  sessionId: "publisher",
  trackName: "camera",
  location: "remote"
} as const;

const sampleOf = (
  timestamp: number,
  out: Counters,
  remoteLost: number | undefined,
  inbound: Counters
): Sample => ({
  transport: null,
  sent: [
    {
      trackName: "mic",
      outbound: [
        {
          type: "outbound-rtp",
          id: "out",
          timestamp,
          kind: "audio",
          bytesSent: out.bytes,
          packetsSent: out.packets
        }
      ],
      remote:
        remoteLost === undefined
          ? []
          : [
              {
                type: "remote-inbound-rtp",
                id: "remote",
                localId: "out",
                packetsLost: remoteLost
              }
            ]
    }
  ],
  received: [
    {
      metadata,
      inbound: [
        {
          type: "inbound-rtp",
          id: "in",
          timestamp,
          kind: "video",
          bytesReceived: inbound.bytes,
          packetsReceived: inbound.packets,
          packetsLost: inbound.lost,
          freezeCount: inbound.freezes,
          concealedSamples: inbound.concealed,
          totalSamplesReceived: inbound.samples
        }
      ]
    }
  ]
});

describe("compareSamples (property)", () => {
  // A statistics timestamp is in milliseconds, with microsecond precision.
  const timestamp = fc
    .integer({ min: 0, max: 1e12 })
    .map((microseconds) => microseconds / 1000);
  const pair = fc.record({
    t0: timestamp,
    t1: timestamp,
    out0: counters,
    out1: counters,
    remote0: fc.option(fc.nat(), { nil: undefined }),
    remote1: fc.option(fc.nat(), { nil: undefined }),
    in0: counters,
    in1: counters
  });

  it("gives counts and rates that are finite and not negative, also when a counter goes down", () => {
    fc.assert(
      fc.property(pair, (p) => {
        const stats = compareSamples(
          "s",
          sampleOf(p.t0, p.out0, p.remote0, p.in0),
          sampleOf(p.t1, p.out1, p.remote1, p.in1)
        );
        const [sent] = stats.sent;
        const [stream] = sent?.streams ?? [];
        const [received] = stats.received;
        if (stream === undefined || received === undefined) {
          throw new Error("A stream that is in both samples is missing");
        }
        for (const value of [
          stream.bitrate,
          stream.packetsSent,
          stream.remote?.packetsLost ?? 0,
          received.bitrate,
          received.packetsReceived,
          received.packetsLost,
          received.freezeCount ?? 0
        ]) {
          expect(Number.isFinite(value)).toBe(true);
          expect(value).toBeGreaterThanOrEqual(0);
        }
        if (received.concealedFraction !== null) {
          expect(received.concealedFraction).toBeGreaterThanOrEqual(0);
          expect(received.concealedFraction).toBeLessThanOrEqual(1);
        }
      })
    );
  });

  it("gives the increase of each counter when the counters go up", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1e9, noNaN: true }),
        fc.integer({ min: 1, max: 100_000 }),
        counters,
        counters,
        (t0, elapsed, before, delta) => {
          const add = (a: Counters, b: Counters): Counters => ({
            bytes: a.bytes + b.bytes,
            packets: a.packets + b.packets,
            lost: a.lost + b.lost,
            concealed: a.concealed + b.concealed,
            samples: a.samples + b.samples,
            freezes: a.freezes + b.freezes
          });
          const after = add(before, delta);
          const stats = compareSamples(
            "s",
            sampleOf(t0, before, before.lost, before),
            sampleOf(t0 + elapsed, after, after.lost, after)
          );
          const stream = stats.sent[0]?.streams[0];
          const received = stats.received[0];
          expect(stream?.packetsSent).toBe(delta.packets);
          expect(stream?.remote?.packetsLost).toBe(delta.lost);
          expect(stream?.bitrate).toBeCloseTo(
            (delta.bytes * 8 * 1000) / (t0 + elapsed - t0)
          );
          expect(received?.packetsReceived).toBe(delta.packets);
          expect(received?.packetsLost).toBe(delta.lost);
          expect(received?.freezeCount).toBe(delta.freezes);
        }
      )
    );
  });
});
