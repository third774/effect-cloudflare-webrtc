function equal(actual: unknown, expected: unknown) {
  if (actual !== expected)
    throw new Error(`Expected ${expected}, received ${actual}`);
}
async function invalid(action: () => unknown) {
  try {
    await action();
  } catch (error) {
    if (error instanceof DOMException && error.name === "InvalidStateError")
      return;
    throw error;
  }
  throw new Error("Expected InvalidStateError");
}
type Scenario = (a: RTCPeerConnection, b: RTCPeerConnection) => Promise<void>;
async function offer(a: RTCPeerConnection) {
  a.addTransceiver("audio");
  const offer = await a.createOffer();
  await a.setLocalDescription(offer);
  return offer;
}
const scenarios: Record<string, Scenario> = {
  "creating an offer does not assign a MID": async (a) => {
    const t = a.addTransceiver("audio");
    await a.createOffer();
    equal(t.mid, null);
    equal(a.signalingState, "stable");
  },
  "stopping a transceiver twice is safe": async (a) => {
    const t = a.addTransceiver("audio");
    t.stop();
    t.stop();
    equal(t.direction, "stopped");
  },
  "local description changes asynchronously": async (a) => {
    a.addTransceiver("audio");
    const sdp = await a.createOffer();
    const pending = a.setLocalDescription(sdp);
    equal(a.signalingState, "stable");
    await pending;
    equal(a.signalingState, "have-local-offer");
  },
  "closed local description fails": async (a) => {
    const sdp = await offer(a);
    a.close();
    await invalid(() => a.setLocalDescription(sdp));
  },
  "answer requires an offer": (a) => invalid(() => a.createAnswer()),
  "stable rollback fails": (a) =>
    invalid(() => a.setLocalDescription({ type: "rollback" })),
  "closed offer fails": (a) => {
    a.close();
    return invalid(() => a.createOffer());
  },
  "closed answer fails": (a) => {
    a.close();
    return invalid(() => a.createAnswer());
  },
  "closed transceiver fails": (a) => {
    a.close();
    return invalid(() => a.addTransceiver("audio"));
  },
  "close is terminal": async (a) => {
    await offer(a);
    a.close();
    a.close();
    equal(a.signalingState, "closed");
  },
  "rollback clears pending MID": async (a) => {
    await offer(a);
    const t = a.getTransceivers()[0];
    if (!t) throw new Error("Missing local transceiver");
    equal(t.mid === null, false);
    await a.setLocalDescription({ type: "rollback" });
    equal(t.mid, null);
    equal(a.localDescription, null);
    equal(a.signalingState, "stable");
  },
  "queued answer observes remote offer": async (a, b) => {
    const sdp = await offer(a);
    await Promise.all([b.setRemoteDescription(sdp), b.createAnswer()]);
    equal(b.signalingState, "have-remote-offer");
  },
  "failed operation releases queue": async (a) => {
    await Promise.all([invalid(() => a.createAnswer()), offer(a)]);
    equal(a.signalingState, "have-local-offer");
  },
  "offer collision replaces pending local offer": async (a, b) => {
    await offer(a);
    await a.setRemoteDescription(await offer(b));
    equal(a.pendingLocalDescription, null);
    equal(a.signalingState, "have-remote-offer");
  },
  "negotiation commits both descriptions and preserves them across rollback":
    async (a, b) => {
      const sdp = await offer(a);
      equal(a.pendingLocalDescription?.type, "offer");
      equal(a.currentLocalDescription, null);
      await b.setRemoteDescription(sdp);
      equal(b.pendingRemoteDescription?.type, "offer");
      const answer = await b.createAnswer();
      await b.setLocalDescription(answer);
      await a.setRemoteDescription(answer);
      for (const pc of [a, b]) {
        equal(pc.signalingState, "stable");
        equal(pc.pendingLocalDescription, null);
        equal(pc.pendingRemoteDescription, null);
      }
      equal(a.currentRemoteDescription?.type, "answer");
      equal(b.currentLocalDescription?.type, "answer");
      equal(b.currentRemoteDescription?.type, "offer");
      const mid = a.getTransceivers()[0]?.mid;
      await offer(a);
      await a.setLocalDescription({ type: "rollback" });
      equal(a.currentLocalDescription?.type, "offer");
      equal(a.getTransceivers()[0]?.mid, mid);
      await invalid(() => a.setRemoteDescription(answer));
      await invalid(() => b.setLocalDescription(answer));
    }
};
export const contracts = Object.entries(scenarios).map(([name, test]) => ({
  name,
  run: async (make: () => RTCPeerConnection) => {
    const a = make(),
      b = make();
    try {
      await test(a, b);
    } finally {
      a.close();
      b.close();
    }
  }
}));
