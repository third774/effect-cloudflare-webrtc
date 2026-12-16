// A fake of the parts of WebRTC that this package uses. It has no media. It
// keeps the state machines that the code depends on: signaling state,
// transceivers and their `mid` values, connection state events, and sender
// statistics.
//
// The SDP of this fake is JSON. An offer from the fake SFU lists the
// transceivers that it adds: `{"receive":[{"mid":"3","kind":"video"}]}`.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { PeerConnections } from "../../effect/client/PeerConnections";

const notImplemented = (name: string): never => {
  throw new Error(`FakeWebRtc: ${name} is not implemented`);
};

let nextTrackId = 0;

export class FakeMediaStreamTrack
  extends EventTarget
  implements MediaStreamTrack
{
  contentHint = "";
  enabled = true;
  readonly id = `track-${nextTrackId++}`;
  readonly label: string;
  muted = false;
  onended: MediaStreamTrack["onended"] = null;
  onmute: MediaStreamTrack["onmute"] = null;
  onunmute: MediaStreamTrack["onunmute"] = null;
  readyState: MediaStreamTrackState = "live";

  constructor(
    readonly kind: "audio" | "video",
    label: string = kind
  ) {
    super();
    this.label = label;
  }

  applyConstraints(): Promise<void> {
    return Promise.resolve();
  }
  clone(): MediaStreamTrack {
    return new FakeMediaStreamTrack(this.kind, this.label);
  }
  getCapabilities(): MediaTrackCapabilities {
    return {};
  }
  getConstraints(): MediaTrackConstraints {
    return {};
  }
  settings: MediaTrackSettings = {};
  getSettings(): MediaTrackSettings {
    return this.settings;
  }
  stop(): void {
    this.readyState = "ended";
  }
  /** The source of the track goes away, for example a disconnected device. */
  end(): void {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.dispatchEvent(new Event(muted ? "mute" : "unmute"));
  }
}

export class FakeSender implements RTCRtpSender {
  readonly dtmf = null;
  transform: RTCRtpSender["transform"] = null;
  /** `null` until the first negotiation completes, as in a browser. */
  transport: RTCDtlsTransport | null = null;
  /** Set to `false` to simulate a track that sends no data. */
  sendsData = true;
  /** Tracks given to `replaceTrack`, in order. */
  readonly replacedTracks: Array<MediaStreamTrack | null> = [];
  /** Encodings given to `setParameters`, in order. */
  readonly parametersSet: Array<RTCRtpEncodingParameters[]> = [];
  /** Set to make the next `replaceTrack` or `setParameters` reject. */
  failNext: Error | undefined = undefined;
  /** Set to make the next `replaceTrack` never end. */
  hangNextReplaceTrack = false;
  /** The number of `getStats` calls. */
  statsCalls = 0;
  /** More statistics for `getStats`. */
  stats: ReadonlyArray<{ readonly id: string }> = [];
  private encodings: RTCRtpEncodingParameters[];

  constructor(
    public track: MediaStreamTrack | null,
    encodings: RTCRtpEncodingParameters[]
  ) {
    this.encodings = encodings;
  }

  private takeFailure(): Error | undefined {
    const failure = this.failNext;
    this.failNext = undefined;
    return failure;
  }

  getParameters(): RTCRtpSendParameters {
    return {
      codecs: [],
      encodings: this.encodings,
      headerExtensions: [],
      rtcp: {},
      transactionId: "fake"
    };
  }
  getStats(): Promise<RTCStatsReport> {
    this.statsCalls++;
    const report = new Map<string, unknown>();
    report.set("outbound", {
      type: "outbound-rtp",
      bytesSent: this.sendsData && this.track !== null ? 1200 : 0
    });
    for (const stat of this.stats) report.set(stat.id, stat);
    return Promise.resolve(report);
  }
  beforeReplace?: (track: MediaStreamTrack | null) => Promise<void>;
  async replaceTrack(withTrack: MediaStreamTrack | null): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return Promise.reject(failure);
    if (this.hangNextReplaceTrack) {
      this.hangNextReplaceTrack = false;
      return new Promise(() => {});
    }
    if (this.beforeReplace) await this.beforeReplace(withTrack);
    this.track = withTrack;
    this.replacedTracks.push(withTrack);
    return Promise.resolve();
  }
  setParameters(parameters: RTCRtpSendParameters): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return Promise.reject(failure);
    this.encodings = parameters.encodings;
    this.parametersSet.push(parameters.encodings);
    return Promise.resolve();
  }
  setStreams(): void {}
}

export class FakeReceiver implements RTCRtpReceiver {
  jitterBufferTarget: number | null = null;
  transform: RTCRtpReceiver["transform"] = null;
  readonly transport = null;
  readonly track: FakeMediaStreamTrack;
  /** The statistics of `getStats`. */
  stats: ReadonlyArray<{ readonly id: string }> = [];

  constructor(kind: "audio" | "video") {
    this.track = new FakeMediaStreamTrack(kind, `remote ${kind}`);
  }

  getContributingSources(): RTCRtpContributingSource[] {
    return [];
  }
  getParameters(): RTCRtpReceiveParameters {
    return { codecs: [], headerExtensions: [], rtcp: {} };
  }
  getStats(): Promise<RTCStatsReport> {
    return Promise.resolve(new Map(this.stats.map((stat) => [stat.id, stat])));
  }
  getSynchronizationSources(): RTCRtpSynchronizationSource[] {
    return [];
  }
}

export class FakeTransceiver implements RTCRtpTransceiver {
  currentDirection: RTCRtpTransceiverDirection | null = null;
  mid: string | null = null;
  stopped = false;
  /** Called at each `stop`, for tests that record the order. */
  onStop: (() => void) | undefined = undefined;
  readonly receiver: FakeReceiver;
  readonly sender: FakeSender;

  constructor(
    public direction: RTCRtpTransceiverDirection,
    kind: "audio" | "video",
    track: MediaStreamTrack | null,
    encodings: RTCRtpEncodingParameters[]
  ) {
    this.sender = new FakeSender(track, encodings);
    this.receiver = new FakeReceiver(kind);
  }

  setCodecPreferences(): void {}
  stop(): void {
    this.onStop?.();
    this.stopped = true;
    this.direction = "stopped";
  }
}

type FailableOperation =
  | "createOffer"
  | "createAnswer"
  | "setLocalDescription"
  | "setRemoteDescription";

interface FakeOffer {
  readonly receive?: ReadonlyArray<{
    readonly mid: string;
    readonly kind: "audio" | "video";
  }>;
}

function parseFakeOffer(sdp: string | undefined): FakeOffer {
  if (sdp === undefined) return {};
  const parsed: unknown = JSON.parse(sdp);
  if (typeof parsed !== "object" || parsed === null) return {};
  if (!("receive" in parsed) || !Array.isArray(parsed.receive)) return {};
  const receive = [];
  for (const item of parsed.receive) {
    if (typeof item !== "object" || item === null) continue;
    if (!("mid" in item) || typeof item.mid !== "string") continue;
    const kind = "kind" in item && item.kind === "audio" ? "audio" : "video";
    receive.push({ mid: item.mid, kind } as const);
  }
  return { receive };
}

class FakeDataChannel extends EventTarget implements RTCDataChannel {
  binaryType: BinaryType = "arraybuffer";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  maxPacketLifeTime = null;
  maxRetransmits = null;
  onbufferedamountlow = null;
  onclose = null;
  onclosing = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  ordered = true;
  protocol = "";
  readyState: RTCDataChannelState = "connecting";
  constructor(
    readonly label: string,
    readonly id: number | null,
    readonly negotiated: boolean
  ) {
    super();
  }
  open() {
    this.readyState = "open";
    this.dispatchEvent(new Event("open"));
  }
  close() {
    this.readyState = "closed";
    this.dispatchEvent(new Event("close"));
  }
  send(): void {
    notImplemented("send");
  }
}

export class FakePeerConnection
  extends EventTarget
  implements RTCPeerConnection
{
  readonly canTrickleIceCandidates = null;
  connectionState: RTCPeerConnectionState = "new";
  currentLocalDescription: RTCSessionDescription | null = null;
  currentRemoteDescription: RTCSessionDescription | null = null;
  iceConnectionState: RTCIceConnectionState = "new";
  readonly iceGatheringState: RTCIceGatheringState = "complete";
  get localDescription() {
    return this.pendingLocalDescription ?? this.currentLocalDescription;
  }
  pendingLocalDescription: RTCSessionDescription | null = null;
  pendingRemoteDescription: RTCSessionDescription | null = null;
  get remoteDescription() {
    return this.pendingRemoteDescription ?? this.currentRemoteDescription;
  }
  readonly sctp = null;
  signalingState: RTCSignalingState = "stable";
  onconnectionstatechange: RTCPeerConnection["onconnectionstatechange"] = null;
  ondatachannel: RTCPeerConnection["ondatachannel"] = null;
  onicecandidate: RTCPeerConnection["onicecandidate"] = null;
  onicecandidateerror: RTCPeerConnection["onicecandidateerror"] = null;
  oniceconnectionstatechange: RTCPeerConnection["oniceconnectionstatechange"] =
    null;
  onicegatheringstatechange: RTCPeerConnection["onicegatheringstatechange"] =
    null;
  onnegotiationneeded: RTCPeerConnection["onnegotiationneeded"] = null;
  onsignalingstatechange: RTCPeerConnection["onsignalingstatechange"] = null;
  ontrack: RTCPeerConnection["ontrack"] = null;

  /** Each call that changes the negotiation state, in order. */
  readonly operations: string[] = [];
  /**
   * When `true`, the connection becomes `connected` after the first
   * completed negotiation. Set to `false` to control the state by hand.
   */
  autoConnect = true;
  /**
   * When `false`, an answer does not make the signaling state `stable`. Use
   * it to test the wait for a stable state.
   */
  stabilizes = true;
  private transceivers: FakeTransceiver[] = [];
  private nextMid = 0;
  private midsOfPendingOffer: FakeTransceiver[] = [];
  private failures = new Map<FailableOperation, Error>();
  private hangs = new Set<FailableOperation>();

  /** Called at each `createOffer`, before the offer is made. */
  onCreateOffer: () => void = () => {};
  /** Called at each `stop` of a transceiver of this connection. */
  onTransceiverStop: () => void = () => {};
  /** The `sendsData` value of each new sender. */
  sendersSendData = true;

  constructor(readonly configuration: RTCConfiguration) {
    super();
  }

  // --- Test controls ------------------------------------------------------

  /** Makes the next call of the operation reject. */
  failNext(operation: FailableOperation, error = new Error(operation)): void {
    this.failures.set(operation, error);
  }

  /** Makes the next call of the operation never end. */
  hangNext(operation: FailableOperation): void {
    this.hangs.add(operation);
  }

  setConnectionState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.dispatchEvent(new Event("connectionstatechange"));
  }

  setIceConnectionState(state: RTCIceConnectionState): void {
    this.iceConnectionState = state;
    this.dispatchEvent(new Event("iceconnectionstatechange"));
  }

  /** All transceivers, also the stopped ones. */
  get allTransceivers(): FakeTransceiver[] {
    return [...this.transceivers];
  }

  /** The transceiver with this `mid`. It throws when there is none. */
  transceiver(mid: string): FakeTransceiver {
    const found = this.transceivers.find((t) => t.mid === mid);
    if (found === undefined) throw new Error(`No transceiver with mid ${mid}`);
    return found;
  }

  private fail(operation: FailableOperation): Promise<never> | undefined {
    const failure = this.failures.get(operation);
    if (failure === undefined) return undefined;
    this.failures.delete(operation);
    return Promise.reject(failure);
  }

  private hang(operation: FailableOperation): Promise<never> | undefined {
    if (!this.hangs.delete(operation)) return undefined;
    return new Promise(() => {});
  }

  private setSignalingState(state: RTCSignalingState): void {
    if (this.signalingState === state) return;
    this.signalingState = state;
    this.dispatchEvent(new Event("signalingstatechange"));
  }

  private negotiationCompleted(): void {
    for (const transceiver of this.transceivers) {
      if (transceiver.mid === null) continue;
      transceiver.currentDirection = transceiver.direction;
      if (!transceiver.stopped) {
        // Only the fact that it is not null matters.
        transceiver.sender.transport = fakeDtlsTransport;
      }
    }
    if (this.autoConnect && this.connectionState === "new") {
      this.setIceConnectionState("connected");
      this.setConnectionState("connected");
    }
  }

  // Pause after earlier signaling operations settle, before applying this one.
  beforeOperation: (operation: FailableOperation) => Promise<void> | undefined =
    () => undefined;
  private tail: Promise<void> = Promise.resolve();
  private invalid() {
    return new DOMException(
      "Invalid operation in " + this.signalingState,
      "InvalidStateError"
    );
  }
  private enqueue<T>(
    name: FailableOperation,
    run: () => Promise<T>
  ): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.signalingState === "closed") throw this.invalid();
      await this.beforeOperation(name);
      this.ensureOpen();
      return run();
    });
    this.tail = result.then(
      () => {},
      () => {}
    );
    return result;
  }
  private ensureOpen() {
    if (this.signalingState === "closed") throw this.invalid();
  }
  private description(
    d: RTCLocalSessionDescriptionInit
  ): RTCSessionDescription {
    if (!d.type) throw new TypeError("Missing description type");
    const type = d.type,
      sdp = d.sdp ?? "";
    return { type, sdp, toJSON: () => ({ type, sdp }) };
  }
  private rollback() {
    for (const t of this.midsOfPendingOffer) t.mid = null;
    this.midsOfPendingOffer = [];
    this.pendingLocalDescription = null;
    this.pendingRemoteDescription = null;
    this.setSignalingState("stable");
  }
  private commit() {
    this.currentLocalDescription = this.pendingLocalDescription;
    this.currentRemoteDescription = this.pendingRemoteDescription;
    this.pendingLocalDescription = null;
    this.pendingRemoteDescription = null;
    this.midsOfPendingOffer = [];
  }
  // --- RTCPeerConnection --------------------------------------------------

  addTransceiver(
    trackOrKind: MediaStreamTrack | string,
    init: RTCRtpTransceiverInit = {}
  ): RTCRtpTransceiver {
    this.ensureOpen();
    const track = typeof trackOrKind === "string" ? null : trackOrKind;
    const kind =
      (typeof trackOrKind === "string" ? trackOrKind : trackOrKind.kind) ===
      "audio"
        ? "audio"
        : "video";
    const transceiver = new FakeTransceiver(
      init.direction ?? "sendrecv",
      kind,
      track,
      init.sendEncodings ?? []
    );
    transceiver.sender.sendsData = this.sendersSendData;
    transceiver.onStop = () => this.onTransceiverStop();
    this.transceivers.push(transceiver);
    this.operations.push("addTransceiver");
    return transceiver;
  }

  getTransceivers(): RTCRtpTransceiver[] {
    return [...this.transceivers];
  }

  createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit>;
  createOffer(
    successCallback: RTCSessionDescriptionCallback,
    failureCallback: RTCPeerConnectionErrorCallback,
    options?: RTCOfferOptions
  ): Promise<void>;
  createOffer(): Promise<RTCSessionDescriptionInit | void> {
    return this.enqueue("createOffer", () => {
      this.operations.push("createOffer");
      this.onCreateOffer();
      return (
        this.hang("createOffer") ??
        this.fail("createOffer") ??
        Promise.resolve({ type: "offer", sdp: "{}" })
      );
    });
  }

  createAnswer(options?: RTCAnswerOptions): Promise<RTCSessionDescriptionInit>;
  createAnswer(
    successCallback: RTCSessionDescriptionCallback,
    failureCallback: RTCPeerConnectionErrorCallback
  ): Promise<void>;
  createAnswer(): Promise<RTCSessionDescriptionInit | void> {
    return this.enqueue("createAnswer", () => {
      if (this.signalingState !== "have-remote-offer") throw this.invalid();
      this.operations.push("createAnswer");
      return (
        this.fail("createAnswer") ??
        Promise.resolve({ type: "answer", sdp: "{}" })
      );
    });
  }

  setLocalDescription(
    description?: RTCLocalSessionDescriptionInit
  ): Promise<void> {
    return this.enqueue("setLocalDescription", () => {
      this.operations.push(`setLocalDescription:${description?.type}`);
      const failure = this.fail("setLocalDescription");
      if (failure) return failure;
      switch (description?.type) {
        case "offer":
          if (
            this.signalingState !== "stable" &&
            this.signalingState !== "have-local-offer"
          )
            throw this.invalid();
          // A real browser rejects an offer with no active media section.
          if (
            this.transceivers.length > 0 &&
            this.transceivers.every((t) => t.stopped)
          ) {
            return Promise.reject(
              new DOMException(
                "max-bundle configured but session description has no BUNDLE group",
                "OperationError"
              )
            );
          }
          this.pendingLocalDescription = this.description(description);
          this.midsOfPendingOffer.push(
            ...this.transceivers.filter((t) => t.mid === null && !t.stopped)
          );
          for (const transceiver of this.midsOfPendingOffer) {
            transceiver.mid ??= String(this.nextMid++);
          }
          this.setSignalingState("have-local-offer");
          break;
        case "answer":
          if (this.signalingState !== "have-remote-offer") throw this.invalid();
          this.pendingLocalDescription = this.description(description);
          this.commit();
          this.setSignalingState("stable");
          this.negotiationCompleted();
          break;
        case "rollback":
          if (this.signalingState !== "have-local-offer") throw this.invalid();
          this.rollback();
          break;
        default:
          return Promise.reject(new Error("FakeWebRtc: no description"));
      }
      return Promise.resolve();
    });
  }

  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    return this.enqueue("setRemoteDescription", () => {
      this.operations.push(`setRemoteDescription:${description.type}`);
      const failure = this.fail("setRemoteDescription");
      if (failure) return failure;
      if (description.type === "answer") {
        if (this.signalingState !== "have-local-offer") {
          throw this.invalid();
        }
        this.pendingRemoteDescription = this.description(description);
        this.commit();
        if (this.stabilizes) {
          this.setSignalingState("stable");
          this.negotiationCompleted();
        }
        return Promise.resolve();
      }
      if (description.type !== "offer") throw this.invalid();
      if (this.signalingState === "have-local-offer") this.rollback();
      this.pendingRemoteDescription = this.description(description);
      for (const { mid, kind } of parseFakeOffer(description.sdp).receive ??
        []) {
        if (this.transceivers.some((t) => t.mid === mid)) continue;
        const transceiver = new FakeTransceiver("recvonly", kind, null, []);
        transceiver.mid = mid;
        this.nextMid = Math.max(this.nextMid, Number(mid) + 1);
        this.transceivers.push(transceiver);
      }
      this.setSignalingState("have-remote-offer");
      return Promise.resolve();
    });
  }

  close(): void {
    this.operations.push("close");
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
    this.signalingState = "closed";
  }

  // --- Not used by this package -------------------------------------------

  addIceCandidate(): Promise<void> {
    return Promise.resolve();
  }
  addTrack(): RTCRtpSender {
    return notImplemented("addTrack");
  }
  autoOpen = true;
  channel?: FakeDataChannel;
  createDataChannel(
    label: string,
    options?: RTCDataChannelInit
  ): RTCDataChannel {
    this.channel = new FakeDataChannel(
      label,
      options?.id ?? null,
      options?.negotiated ?? false
    );
    if (this.autoOpen) this.channel.open();
    return this.channel;
  }
  getConfiguration(): RTCConfiguration {
    return this.configuration;
  }
  getReceivers(): RTCRtpReceiver[] {
    return this.transceivers.map((t) => t.receiver);
  }
  getSenders(): RTCRtpSender[] {
    return this.transceivers.map((t) => t.sender);
  }
  /** The statistics of `getStats`. */
  stats: ReadonlyArray<{ readonly id: string }> = [];
  getStats(): Promise<RTCStatsReport> {
    return Promise.resolve(new Map(this.stats.map((stat) => [stat.id, stat])));
  }
  removeTrack(): void {}
  restartIce(): void {}
  setConfiguration(): void {}
}

const fakeDtlsTransport: RTCDtlsTransport = Object.assign(new EventTarget(), {
  iceTransport: Object.assign(new EventTarget(), {
    gatheringState: "complete",
    state: "connected",
    ongatheringstatechange: null,
    onselectedcandidatepairchange: null,
    onstatechange: null,
    getSelectedCandidatePair: () => null
  } satisfies Omit<RTCIceTransport, keyof EventTarget>),
  state: "connected",
  onerror: null,
  onstatechange: null,
  getRemoteCertificates: () => []
} satisfies Omit<RTCDtlsTransport, keyof EventTarget>);

/** The peer connections that the code under test made, in order. */
export interface FakePeerConnectionsControl {
  readonly created: FakePeerConnection[];
  /** Applied to each new peer connection before it is used. */
  configure: (peerConnection: FakePeerConnection) => void;
  /** The last one. It throws when there is none. */
  readonly latest: () => FakePeerConnection;
}

export function makeFakePeerConnections(): {
  readonly control: FakePeerConnectionsControl;
  readonly layer: Layer.Layer<PeerConnections>;
} {
  const created: FakePeerConnection[] = [];
  const control: FakePeerConnectionsControl = {
    created,
    configure: () => {},
    latest: () => {
      const latest = created.at(-1);
      if (latest === undefined) throw new Error("No peer connection yet");
      return latest;
    }
  };
  return {
    control,
    layer: Layer.succeed(
      PeerConnections,
      PeerConnections.of({
        make: (configuration) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const peerConnection = new FakePeerConnection(configuration);
              control.configure(peerConnection);
              created.push(peerConnection);
              return peerConnection;
            }),
            (peerConnection) => Effect.sync(() => peerConnection.close())
          )
      })
    )
  };
}
