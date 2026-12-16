import { afterEach, describe, expect, it } from "vitest";

import { writable } from "../../client/Readable";
import { FakeMediaStream, makeDevice } from "../fakes/FakeMedia";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { makePlainClient, makePlainSources, sleep, until } from "./helpers";

import type { AudioSinkElement } from "../../effect/client/AudioSink";
import type { SourceError } from "../../client/types";

const runtimes: Array<{ dispose: () => Promise<void> }> = [];
function setup() {
  const sources = makePlainSources();
  runtimes.push(sources.runtime);
  const builtIn = makeDevice("audioinput", "Built-in");
  const headset = makeDevice("audioinput", "Headset");
  const camera = makeDevice("videoinput", "Camera");
  sources.media.devices = [camera, builtIn, headset];
  return { ...sources, builtIn, headset, camera };
}
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
});

const collect = <A>(readable: {
  subscribe: (listener: (value: A) => void) => () => void;
}) => {
  const seen: A[] = [];
  const stop = readable.subscribe((value) => seen.push(value));
  return { seen, stop };
};

const labels = (tracks: ReadonlyArray<MediaStreamTrack | undefined>) =>
  tracks.map((track) => track?.label);

class FakeAudioElement extends EventTarget implements AudioSinkElement {
  srcObject: MediaProvider | null = null;
  sinkIds: string[] = [];
  play(): Promise<void> {
    this.dispatchEvent(new Event("playing"));
    return Promise.resolve();
  }
  setSinkId(sinkId: string): Promise<void> {
    this.sinkIds.push(sinkId);
    return Promise.resolve();
  }
}

const playing = (element: FakeAudioElement): string[] =>
  element.srcObject instanceof FakeMediaStream
    ? element.srcObject.getTracks().map((track) => track.label)
    : [];

describe("plain media sources", () => {
  it("toggling on requests only the microphone and reuses it after mute", async () => {
    const { media, createMediaSources } = setup();
    const pair = createMediaSources({ microphone: { broadcasting: true } });
    const mic = pair.microphone;
    await mic.toggleBroadcasting();
    expect(media.userMediaCalls).toHaveLength(1);
    expect(media.userMediaCalls[0]?.video).toBeUndefined();
    await mic.toggleBroadcasting();
    const tracks = collect(mic.broadcastTrack);
    await until(() => tracks.seen.at(-1)?.label === "fallback audio");
    await mic.toggleBroadcasting();
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    expect(media.userMediaCalls).toHaveLength(1);
    await pair.dispose();
  });
  it("rejects broadcast commands when capture is denied", async () => {
    const { media, builtIn, createMicrophoneSource } = setup();
    media.fail(builtIn, "NotAllowedError");
    const mic = createMicrophoneSource();
    await expect(mic.startBroadcasting()).rejects.toBeDefined();
    await expect(mic.toggleBroadcasting()).rejects.toBeDefined();
    await mic.dispose();
  });

  it("distinguishes pending permission from acquired and released capture", async () => {
    const { media, createMicrophoneSource } = setup();
    media.hold();
    const mic = createMicrophoneSource();
    const request = mic.acquire();
    await until(
      () => media.userMediaCalls.length === 1 && mic.isAcquiring.get()
    );
    expect(mic.isAcquired.get()).toBe(false);
    media.release();
    await request;
    await until(() => mic.isAcquired.get() && !mic.isAcquiring.get());
    await mic.release();
    await until(() => !mic.isAcquired.get());
    expect(mic.isAcquiring.get()).toBe(false);
    await mic.dispose();
  });
  it("reports a denied joint request without prompting again", async () => {
    const { media, camera, createMediaSources } = setup();
    media.fail(camera, "NotAllowedError");
    const pair = createMediaSources();
    await expect(pair.acquire()).rejects.toBeDefined();
    expect(media.userMediaCalls).toHaveLength(1);
    expect(media.liveTracks()).toEqual([]);
    await pair.dispose();
  });
  it("stops both late tracks when cancelled during the prompt", async () => {
    const { media, createMediaSources } = setup();
    media.hold();
    const pair = createMediaSources();
    const rejected = expect(pair.acquire()).rejects.toBeDefined();
    await until(() => media.userMediaCalls.length === 1);
    await pair.release();
    media.release();
    await rejected;
    await until(
      () => media.tracks.length === 2 && media.liveTracks().length === 0
    );
    await pair.dispose();
  });

  it("shares one request and releases each device independently", async () => {
    const { media, createMediaSources } = setup();
    const pair = createMediaSources();
    collect(pair.camera.localMonitorTrack);

    await sleep(10);
    expect(media.userMediaCalls).toEqual([]);
    await Promise.all([pair.acquire(), pair.acquire()]);
    expect(media.userMediaCalls).toHaveLength(1);
    expect(media.liveTracks()).toHaveLength(2);
    await pair.camera.release();
    await until(() => media.liveTracks().length === 1);
    expect(media.liveTracks()[0]?.kind).toBe("audio");
    await pair.dispose();
    expect(media.liveTracks()).toEqual([]);
  });

  it("DEV-03 createMicrophoneSource does not read from the browser until a value has a subscriber", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource();
    await sleep(10);
    expect(media.enumerateCalls).toBe(0);
    expect(mic.availableDevices.get()).toEqual([]);
    expect(mic.permissionState.get()).toBe("unknown");
    expect(mic.isAcquired.get()).toBe(false);
    expect(mic.isBroadcasting.get()).toBe(false);
    expect(mic.broadcastTrack.get()).toBeUndefined();

    const devices = collect(mic.availableDevices);
    await until(() => devices.seen.at(-1)?.length === 2);
    // After the first subscriber, each value follows the browser.
    await until(() => mic.permissionState.get() === "prompt");
    expect(media.userMediaCalls).toHaveLength(0);
  });

  it("release frees the device and acquire opens it again", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const first = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => first.seen.at(-1)?.label === "Built-in");
    expect(labels(first.seen)).toEqual([
      undefined,
      "fallback audio",
      "Built-in"
    ]);
    expect(mic.broadcastTrack.get()?.label).toBe("Built-in");
    const state = collect(mic.isBroadcasting);
    await until(() => state.seen.at(-1) === true);

    first.stop();
    expect(mic.broadcastTrack.get()).toBeUndefined();
    await mic.release();
    await until(() => media.liveTracks().length === 0);

    const second = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => second.seen.at(-1)?.label === "Built-in");
    expect(media.userMediaCalls).toHaveLength(2);
  });

  it("a command runs synchronously after the source is made", async () => {
    const { createCameraSource } = setup();
    const camera = createCameraSource();
    const tracks = collect(camera.broadcastTrack);
    const broadcasting = collect(camera.isBroadcasting);
    const enabled = collect(camera.isAcquired);
    await until(() => tracks.seen.at(-1)?.label === "fallback video");

    await camera.startBroadcasting();
    await until(() => tracks.seen.at(-1)?.label === "Camera");
    await until(() => broadcasting.seen.at(-1) === true);
    await camera.release();
    await until(() => tracks.seen.at(-1)?.label === "fallback video");
    await until(() => enabled.seen.at(-1) === false);
    expect(broadcasting.seen).toEqual([false, true, false]);
    await camera.acquire();
    await until(() => tracks.seen.at(-1)?.label === "Camera");
    camera.stopBroadcasting();
    await until(() => enabled.seen.at(-1) === false);
  });

  it("only an automatically released camera resumes for a new preview", async () => {
    const { media, createCameraSource } = setup();
    media.permissions.camera.set("granted");
    const camera = createCameraSource();
    const outgoing = collect(camera.broadcastTrack);
    const initial = collect(camera.localMonitorTrack);
    await until(() => initial.seen.at(-1)?.label === "fallback video");
    expect(media.userMediaCalls).toHaveLength(0);
    initial.stop();
    await camera.startBroadcasting();
    await until(() => outgoing.seen.at(-1)?.label === "Camera");
    camera.stopBroadcasting();
    await until(() => media.liveTracks().length === 0);
    const first = collect(camera.localMonitorTrack);
    await until(() => first.seen.at(-1)?.label === "Camera");
    expect(outgoing.seen.at(-1)?.label).toBe("fallback video");
    await camera.acquire();
    expect(media.userMediaCalls).toHaveLength(2);
    first.stop();
    await until(() => media.liveTracks().length === 0);
    const second = collect(camera.localMonitorTrack);
    await until(() => second.seen.at(-1)?.label === "Camera");
    second.stop();
    await until(() => media.liveTracks().length === 0);
    await camera.release();
    const afterRelease = collect(camera.localMonitorTrack);
    await until(() => afterRelease.seen.at(-1)?.label === "fallback video");
    expect(media.userMediaCalls).toHaveLength(3);
    await camera.dispose();
  });

  it("a preview cannot request camera permission after automatic release", async () => {
    const { media, createCameraSource } = setup();
    media.permissions.camera.set("granted");
    const camera = createCameraSource();
    await camera.startBroadcasting();
    camera.stopBroadcasting();
    await until(() => media.liveTracks().length === 0);
    const permission = collect(camera.permissionState);
    media.permissions.camera.set("prompt");
    await until(() => permission.seen.at(-1) === "prompt");
    const preview = collect(camera.localMonitorTrack);
    await until(() => preview.seen.at(-1)?.label === "fallback video");
    expect(media.userMediaCalls).toHaveLength(1);
    await camera.dispose();
  });

  it("camera off keeps the preview live and sends black video on the same sender", async () => {
    const { media, createCameraSource } = setup();
    const camera = createCameraSource();
    const preview = collect(camera.localMonitorTrack);
    const { realtime, peerConnections, sfu } = makePlainClient();
    try {
      // @ts-expect-error A local preview bypasses the broadcast control.
      expect(() => realtime.push(camera.localMonitorTrack)).toThrow(TypeError);
      await camera.startBroadcasting();
      const first = await until(() => media.liveTracks()[0]);
      // @ts-expect-error A single track cannot follow camera changes.
      expect(() => realtime.push(first)).toThrow(TypeError);
      const push = realtime.push(camera.broadcastTrack);
      await until(() => push.metadata.get());
      const { sender } = peerConnections.latest().transceiver("0");
      await until(() => sender.track === first);
      await until(() => preview.seen.at(-1) === first);
      await camera.toggleBroadcasting();
      await until(() => sender.track?.label === "fallback video");
      expect(preview.seen.at(-1)).toBe(first);
      expect(first.readyState).toBe("live");
      await camera.toggleBroadcasting();
      await until(() => sender.track === first);
      expect(media.userMediaCalls).toHaveLength(1);
      camera.stopBroadcasting();
      await until(() => sender.track?.label === "fallback video");
      expect(first.readyState).toBe("live");
      preview.stop();
      await until(
        () =>
          media.liveTracks().length === 0 &&
          sender.track?.label === "fallback video"
      );
      await camera.acquire();
      expect(sender.track?.label).toBe("fallback video");
      await camera.startBroadcasting();
      await until(() => sender.track === media.liveTracks()[0]);
      await camera.toggleBroadcasting();
      await until(() => media.liveTracks().length === 0);
      expect(sfu.requestsTo("/tracks/new")).toHaveLength(1);
    } finally {
      preview.stop();
      await realtime.dispose();
      await camera.dispose();
    }
  });

  it("a command before the first subscriber is applied", async () => {
    const { createCameraSource } = setup();
    const camera = createCameraSource();
    await camera.startBroadcasting();
    const tracks = collect(camera.broadcastTrack);
    await until(() => tracks.seen.at(-1)?.label === "Camera");
  });

  it("onError gives the source error, and onDeviceFailure gives the device", async () => {
    const { media, builtIn, headset, createMicrophoneSource } = setup();
    media.unhealthy(builtIn);
    media.fail(headset, "NotAllowedError");
    const mic = createMicrophoneSource({ broadcasting: true });
    const errors: SourceError[] = [];
    const failures: string[] = [];
    mic.onError((error) => errors.push(error));
    mic.onDeviceFailure((device) => failures.push(device.label));
    const tracks = collect(mic.broadcastTrack);
    await expect(mic.acquire()).rejects.toBeDefined();
    await until(() => errors.length === 1);
    expect(errors[0]).toMatchObject({
      _tag: "MediaAccessError",
      errorName: "NotAllowedError"
    });
    expect(failures).toEqual(["Built-in"]);
    expect(labels(tracks.seen).at(-1)).toBe("fallback audio");
  });

  it("PREF-01 setPreferredDevice changes the device, and activeDevice follows", async () => {
    const { headset, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const tracks = collect(mic.broadcastTrack);
    await mic.acquire();
    const active = collect(mic.activeDevice);
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    mic.setPreferredDevice(headset);
    await until(() => tracks.seen.at(-1)?.label === "Headset");
    await until(() => active.seen.at(-1) === headset);
  });

  it("Q-10 a transformation gets a signal that aborts when it is removed", async () => {
    const { createMicrophoneSource } = setup();
    const signals: AbortSignal[] = [];
    const mic = createMicrophoneSource({
      broadcasting: true,
      transforms: [
        (track) => new FakeMediaStreamTrack("audio", `gain(${track.label})`)
      ]
    });
    const tracks = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => tracks.seen.at(-1)?.label === "gain(Built-in)");
    const remove = mic.addTransform(async (track, { signal }) => {
      signals.push(signal);
      return new FakeMediaStreamTrack("audio", `blur(${track.label})`);
    });
    await until(() => tracks.seen.at(-1)?.label === "blur(gain(Built-in))");
    expect(signals[0]?.aborted).toBe(false);
    remove();
    await until(() => tracks.seen.at(-1)?.label === "gain(Built-in)");
    expect(signals[0]?.aborted).toBe(true);
  });

  it("a transformation that rejects gives a TransformFailed error", async () => {
    const { createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const errors: SourceError[] = [];
    mic.onError((error) => errors.push(error));
    const tracks = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    mic.addTransform(() => Promise.reject(new Error("no model")));
    await until(() => errors.length === 1);
    expect(errors[0]?._tag).toBe("TransformFailed");
    // A value is correct also with no subscriber.
    await until(() => !mic.isAcquired.get());
  });

  it("dispose releases the hardware", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const tracks = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    await mic.dispose();
    expect(media.liveTracks()).toEqual([]);
  });

  it("SS-01 SS-06 the screen share starts the two tracks and stops them", async () => {
    const { media, createScreenShareSource } = setup();
    const screenshare = createScreenShareSource();
    const video = collect(screenshare.video.broadcastTrack);
    const audio = collect(screenshare.audio.broadcastTrack);
    const broadcasting = collect(screenshare.isBroadcasting);
    await until(() => video.seen.length === 2 && audio.seen.length === 2);
    expect(screenshare.isEnabled.get()).toBe(false);
    expect(media.displayMediaCalls).toHaveLength(0);

    screenshare.startBroadcasting();
    await until(() => video.seen.at(-1)?.label === "video");
    await until(() => broadcasting.seen.at(-1) === true);
    expect(media.displayMediaCalls).toHaveLength(1);
    screenshare.toggleBroadcasting();
    await until(() => video.seen.at(-1)?.label === "fallback video");
    await until(() => media.liveTracks().length === 0);
    await screenshare.dispose();
  });

  it("SINK-01 SINK-02 the audio sink plays the track of a Readable until it is removed", async () => {
    const { createAudioSink } = setup();
    const element = new FakeAudioElement();
    const sink = createAudioSink({ audioElement: element });
    expect(sink.isSinkIdSupported).toBe(true);
    const track = writable<MediaStreamTrack | undefined>(undefined);
    const detach = sink.attach(track);
    track.set(new FakeMediaStreamTrack("audio", "first"));
    await until(() => playing(element)[0] === "first");
    track.set(new FakeMediaStreamTrack("audio", "second"));
    await until(() => playing(element)[0] === "second");
    expect(playing(element)).toEqual(["second"]);

    await sink.setSinkId("speaker");
    expect(element.sinkIds).toEqual(["speaker"]);
    detach();
    await until(() => playing(element).length === 0);
    await sink.dispose();
    expect(element.srcObject).toBeNull();
  });

  it("BUG-51 dispose closes the attachments", async () => {
    const { createAudioSink } = setup();
    const element = new FakeAudioElement();
    const sink = createAudioSink({ audioElement: element });
    const track = writable<MediaStreamTrack | undefined>(undefined);
    sink.attach(track);
    track.set(new FakeMediaStreamTrack("audio", "A"));
    await until(() => playing(element)[0] === "A");

    await sink.dispose();
    expect(element.srcObject).toBeNull();
    track.set(new FakeMediaStreamTrack("audio", "B"));
    await sleep(10);
    expect(element.srcObject).toBeNull();
  });

  it("BUG-51 detach after dispose does not change the element", async () => {
    const { createAudioSink } = setup();
    const element = new FakeAudioElement();
    const sink = createAudioSink({ audioElement: element });
    const track = writable<MediaStreamTrack | undefined>(undefined);
    const detach = sink.attach(track);
    track.set(new FakeMediaStreamTrack("audio", "A"));
    await until(() => playing(element)[0] === "A");

    await sink.dispose();
    detach();
    await sleep(10);
    expect(element.srcObject).toBeNull();
  });

  it("BUG-51 attach after dispose does nothing", async () => {
    const { createAudioSink } = setup();
    const element = new FakeAudioElement();
    const sink = createAudioSink({ audioElement: element });
    await sink.dispose();

    const track = writable<MediaStreamTrack | undefined>(undefined);
    const detach = sink.attach(track);
    track.set(new FakeMediaStreamTrack("audio", "A"));
    await sleep(10);
    expect(element.srcObject).toBeNull();
    detach();
    await sleep(10);
    expect(element.srcObject).toBeNull();
  });

  it("BUG-51 attach and dispose before the handle is ready do nothing", async () => {
    const { createAudioSink } = setup();
    const element = new FakeAudioElement();
    const sink = createAudioSink({ audioElement: element });
    const disposing = sink.dispose();

    const track = writable<MediaStreamTrack | undefined>(undefined);
    const detach = sink.attach(track);
    track.set(new FakeMediaStreamTrack("audio", "A"));
    await disposing;
    await sleep(10);
    expect(element.srcObject).toBeNull();
    detach();
    await sleep(10);
    expect(element.srcObject).toBeNull();
  });

  it("BUG-51 dispose closes the transforms", async () => {
    const { createMicrophoneSource } = setup();
    const signals: AbortSignal[] = [];
    const mic = createMicrophoneSource({ broadcasting: true });
    const tracks = collect(mic.broadcastTrack);
    await mic.acquire();
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    mic.addTransform(async (track, { signal }) => {
      signals.push(signal);
      return new FakeMediaStreamTrack("audio", `blur(${track.label})`);
    });
    await until(() => tracks.seen.at(-1)?.label === "blur(Built-in)");

    await mic.dispose();
    await until(() => signals[0]?.aborted === true);
  });
});
