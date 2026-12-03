// Browser tests of the fallback tracks (FB-01 to FB-06). The code under test
// is only browser API calls, so it has no unit test.
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import {
  blackVideoTrack,
  inaudibleAudioTrack
} from "../src/effect/client/FallbackTracks";

import type { BrowserTestResult } from "./run";

declare global {
  interface Window {
    runTests: () => Promise<BrowserTestResult[]>;
    /** Supplied by the runner: a real click on the page. */
    userClick: () => Promise<void>;
  }
}

const contexts: AudioContext[] = [];
window.AudioContext = class extends AudioContext {
  constructor(options?: AudioContextOptions) {
    super(options);
    contexts.push(this);
  }
};

function consume(stream: Stream.Stream<MediaStreamTrack>) {
  const tracks: MediaStreamTrack[] = [];
  const fiber = Effect.runFork(
    Stream.runForEach(stream, (track) => Effect.sync(() => tracks.push(track)))
  );
  return {
    tracks,
    stop: () => Effect.runPromise(Fiber.interrupt(fiber))
  };
}

const sleep = (millis: number) =>
  new Promise((resolve) => setTimeout(resolve, millis));

async function until(check: () => boolean, timeout = 3000): Promise<boolean> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}

window.runTests = async () => {
  const results: BrowserTestResult[] = [];
  const test = (name: string, ok: boolean, detail = "") => {
    results.push({ name, ok, detail, skipped: false });
  };
  const skip = (name: string, detail: string) => {
    results.push({ name, ok: true, detail, skipped: true });
  };

  // --- Audio ---------------------------------------------------------------
  const first = consume(inaudibleAudioTrack);
  await until(() => first.tracks.length === 1);
  const [audio] = first.tracks;
  const [context] = contexts;
  test(
    "FB-01 the audio fallback is a live audio track from one audio context",
    audio?.kind === "audio" &&
      audio.readyState === "live" &&
      contexts.length === 1
  );
  const stateBeforeGesture = context?.state;
  await window.userClick();
  // The Firefox of Playwright cannot start an audio context at all.
  const control = new AudioContext();
  contexts.pop();
  // The promise of `resume` does not settle in a browser that cannot start.
  control.resume().catch(() => {});
  const canRun = await until(() => control.state === "running", 1000);
  control.close().catch(() => {});
  const noAudio = "This browser cannot start an audio context";
  if (canRun) {
    test(
      "FB-02 the audio context runs after the first user gesture",
      await until(() => context?.state === "running"),
      `before the gesture: ${stateBeforeGesture}, after: ${context?.state}`
    );
    await context?.suspend();
    test(
      "FB-03 a suspended audio context is resumed",
      await until(() => context?.state === "running"),
      `state: ${context?.state}`
    );
  } else {
    skip("FB-02 the audio context runs after the first user gesture", noAudio);
    skip("FB-03 a suspended audio context is resumed", noAudio);
  }

  const second = consume(inaudibleAudioTrack);
  await until(() => second.tracks.length === 1);
  test(
    "FB-06 two consumers share one audio track",
    second.tracks[0] === audio && contexts.length === 1
  );
  await first.stop();
  test(
    "FB-06 the audio track stays while one consumer is left",
    audio?.readyState === "live"
  );
  await second.stop();
  test(
    "FB-06 the audio track is released with the last consumer",
    audio?.readyState === "ended" &&
      (await until(() => context?.state === "closed")),
    `track: ${audio?.readyState}, context: ${context?.state}`
  );

  const third = consume(inaudibleAudioTrack);
  await until(() => third.tracks.length === 1);
  const nextContext = contexts[1];
  if (canRun) {
    test(
      "FB-04 a later audio context starts with no gesture",
      third.tracks[0] !== audio &&
        (await until(() => nextContext?.state === "running")),
      `state: ${nextContext?.state}`
    );
  } else {
    skip("FB-04 a later audio context starts with no gesture", noAudio);
  }
  await third.stop();

  // --- Video ---------------------------------------------------------------
  const videoFirst = consume(blackVideoTrack);
  const videoSecond = consume(blackVideoTrack);
  await until(
    () => videoFirst.tracks.length === 1 && videoSecond.tracks.length === 1
  );
  const [video] = videoFirst.tracks;
  const element = document.createElement("video");
  element.muted = true;
  element.playsInline = true;
  document.body.append(element);
  if (video !== undefined) element.srcObject = new MediaStream([video]);
  await element.play().catch(() => {});
  const hasSize = await until(() => element.videoWidth === 1280, 5000);
  test(
    "FB-05 the video fallback is a live 1280x720 video track",
    video?.kind === "video" && video.readyState === "live" && hasSize,
    `${element.videoWidth}x${element.videoHeight}`
  );
  let frames = 0;
  const countFrame = () => {
    frames++;
    element.requestVideoFrameCallback(countFrame);
  };
  element.requestVideoFrameCallback(countFrame);
  await sleep(2500);
  test(
    "FB-05 the video fallback continues to give frames",
    frames >= 2,
    `${frames} frames in 2.5 s`
  );
  test(
    "FB-06 two consumers share one video track",
    videoSecond.tracks[0] === video
  );
  await videoFirst.stop();
  const stateWithOne = video?.readyState;
  await videoSecond.stop();
  const stateWithNone = video?.readyState;
  test(
    "FB-06 the video track is released with the last consumer",
    stateWithOne === "live" && stateWithNone === "ended",
    `one consumer: ${stateWithOne}, no consumer: ${stateWithNone}`
  );
  const videoThird = consume(blackVideoTrack);
  await until(() => videoThird.tracks.length === 1);
  test(
    "FB-06 a new consumer gets a new video track",
    videoThird.tracks[0] !== video &&
      videoThird.tracks[0]?.readyState === "live"
  );
  await videoThird.stop();

  return results;
};
