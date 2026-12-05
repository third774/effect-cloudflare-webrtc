import { afterEach, describe, expect, it } from "vitest";

import { writable } from "../../client/Readable";
import { FakeMediaStream, makeDevice } from "../fakes/FakeMedia";
import { FakeMediaStreamTrack } from "../fakes/FakeWebRtc";
import { makePlainSources, sleep, until } from "./helpers";

import type { AudioSinkElement } from "../../effect/client/AudioSink";
import type { SourceError } from "../../client/types";

globalThis.MediaStream = FakeMediaStream;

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
  it("DEV-03 createMicrophoneSource does not read from the browser until a value has a subscriber", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource();
    await sleep(10);
    expect(media.enumerateCalls).toBe(0);
    expect(mic.availableDevices.get()).toEqual([]);
    expect(mic.permissionState.get()).toBe("unknown");
    expect(mic.isEnabled.get()).toBe(true);
    expect(mic.isBroadcasting.get()).toBe(false);
    expect(mic.broadcastTrack.get()).toBeUndefined();

    const devices = collect(mic.availableDevices);
    await until(() => devices.seen.at(-1)?.length === 2);
    // After the first subscriber, each value follows the browser.
    await until(() => mic.permissionState.get() === "prompt");
    expect(media.userMediaCalls).toHaveLength(0);
  });

  it("the track is active only while it has a subscriber, and the hardware is released after", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const first = collect(mic.broadcastTrack);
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
    await until(() => media.liveTracks().length === 0);

    const second = collect(mic.broadcastTrack);
    await until(() => second.seen.at(-1)?.label === "Built-in");
    expect(media.userMediaCalls).toHaveLength(2);
  });

  it("a command runs synchronously after the source is made", async () => {
    const { createCameraSource } = setup();
    const camera = createCameraSource();
    const tracks = collect(camera.broadcastTrack);
    const broadcasting = collect(camera.isBroadcasting);
    const enabled = collect(camera.isEnabled);
    await until(() => tracks.seen.at(-1)?.label === "fallback video");

    camera.startBroadcasting();
    await until(() => tracks.seen.at(-1)?.label === "Camera");
    await until(() => broadcasting.seen.at(-1) === true);
    camera.toggleEnabled();
    await until(() => tracks.seen.at(-1)?.label === "fallback video");
    await until(() => enabled.seen.at(-1) === false);
    expect(broadcasting.seen).toEqual([false, true, false]);
    camera.enable();
    camera.toggleBroadcasting();
    await until(() => tracks.seen.at(-1)?.label === "Camera");
    camera.stopBroadcasting();
    camera.disable();
    await until(() => enabled.seen.at(-1) === false);
  });

  it("a command before the first subscriber is applied", async () => {
    const { createCameraSource } = setup();
    const camera = createCameraSource();
    camera.startBroadcasting();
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
    await until(() => tracks.seen.at(-1)?.label === "Built-in");
    mic.addTransform(() => Promise.reject(new Error("no model")));
    await until(() => errors.length === 1);
    expect(errors[0]?._tag).toBe("TransformFailed");
    // A value is correct also with no subscriber.
    await until(() => !mic.isEnabled.get());
  });

  it("dispose releases the hardware", async () => {
    const { media, createMicrophoneSource } = setup();
    const mic = createMicrophoneSource({ broadcasting: true });
    const tracks = collect(mic.broadcastTrack);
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
