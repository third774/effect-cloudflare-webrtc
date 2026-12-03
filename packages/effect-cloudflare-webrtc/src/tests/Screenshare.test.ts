import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as Screenshare from "../effect/client/Screenshare";
import { FakeMediaBackend } from "./fakes/FakeMedia";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { advance, eventually, eventuallyEffect } from "./helpers";

import type { ScreenshareOptions } from "../effect/client/Screenshare";

const collect = <A>(stream: Stream.Stream<A>) =>
  Effect.gen(function* () {
    const seen: A[] = [];
    yield* stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => seen.push(value))),
      Effect.forkScoped
    );
    return seen;
  });

const labels = (tracks: ReadonlyArray<MediaStreamTrack>) =>
  tracks.map((track) => track.label);

const fallback = (label: string) =>
  Stream.concat(
    Stream.make(new FakeMediaStreamTrack("audio", label)),
    Stream.never
  );

const fallbackTracks = {
  audio: fallback("silence"),
  video: fallback("black")
};

const start = (options: ScreenshareOptions = {}) =>
  Effect.gen(function* () {
    const screenshare = yield* Screenshare.make({ fallbackTracks, ...options });
    const audio = yield* collect(screenshare.audio.broadcastTrack);
    const video = yield* collect(screenshare.video.broadcastTrack);
    yield* eventually(() => audio.length === 1 && video.length === 1);
    return { screenshare, audio, video };
  });

describe("Screenshare", () => {
  it.effect(
    "SS-01 SS-02 the audio and the video come from one request, which is made when the broadcast starts",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { screenshare, audio, video } = yield* start();
        yield* advance(5);
        expect(yield* screenshare.isSourceEnabled.get).toBe(false);
        expect(media.displayMediaCalls).toHaveLength(0);
        expect(labels(audio)).toEqual(["silence"]);
        expect(labels(video)).toEqual(["black"]);

        yield* screenshare.startBroadcasting;
        yield* eventually(() => audio.length === 2 && video.length === 2);
        expect(media.displayMediaCalls).toEqual([{ audio: {}, video: {} }]);
        expect(audio[1]?.kind).toBe("audio");
        expect(video[1]?.kind).toBe("video");
        expect(media.tracks).toEqual([video[1], audio[1]]);
        expect(yield* screenshare.isSourceEnabled.get).toBe(true);
        expect(yield* screenshare.isBroadcasting.get).toBe(true);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-02 an enabled source with no broadcast does not show the prompt",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        yield* start({ activateSource: true });
        yield* advance(5);
        expect(media.displayMediaCalls).toHaveLength(0);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-03 when one track of the screen share ends, the source is disabled and the two tracks stop",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { screenshare, audio, video } = yield* start();
        yield* screenshare.startBroadcasting;
        yield* eventually(() => audio.length === 2 && video.length === 2);
        media.tracks[0]?.end();
        yield* eventually(() => audio.length === 3 && video.length === 3);
        expect(labels(audio).at(-1)).toBe("silence");
        expect(labels(video).at(-1)).toBe("black");
        expect(yield* screenshare.isSourceEnabled.get).toBe(false);
        expect(yield* screenshare.isBroadcasting.get).toBe(false);
        yield* eventually(() => media.liveTracks().length === 0);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-04 when the user cancels the prompt, the source is disabled with no error",
    () => {
      const media = new FakeMediaBackend();
      media.display = { audio: true, errorName: "NotAllowedError" };
      return Effect.gen(function* () {
        const { screenshare, video } = yield* start();
        const errors = yield* collect(screenshare.video.errors);
        yield* screenshare.startBroadcasting;
        yield* eventually(() => media.displayMediaCalls.length === 1);
        yield* advance(5);
        expect(yield* screenshare.isSourceEnabled.get).toBe(false);
        expect(errors).toEqual([]);
        expect(labels(video)).toEqual(["black"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("a different error of the prompt is given", () => {
    const media = new FakeMediaBackend();
    media.display = { audio: true, errorName: "InvalidStateError" };
    return Effect.gen(function* () {
      const { screenshare } = yield* start();
      const errors = yield* collect(screenshare.video.errors);
      yield* screenshare.startBroadcasting;
      yield* eventually(() => errors.length === 1);
      expect(errors[0]).toMatchObject({ errorName: "InvalidStateError" });
      expect(yield* screenshare.isSourceEnabled.get).toBe(false);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "SS-05 a screen share with no audio sends the inaudible track",
    () => {
      const media = new FakeMediaBackend();
      media.display = { audio: false };
      return Effect.gen(function* () {
        const { screenshare, audio, video } = yield* start();
        yield* screenshare.startBroadcasting;
        yield* eventually(() => video.length === 2);
        yield* advance(5);
        expect(labels(audio)).toEqual(["silence"]);
        expect(yield* screenshare.video.isBroadcasting.get).toBe(true);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-49 a screen share with no audio disables the source when it ends",
    () => {
      const media = new FakeMediaBackend();
      media.display = { audio: false };
      return Effect.gen(function* () {
        const { screenshare, video } = yield* start();
        yield* screenshare.startBroadcasting;
        yield* eventually(() => video.length === 2);
        yield* screenshare.video.stopBroadcasting;
        yield* advance(5);
        expect(yield* screenshare.video.isBroadcasting.get).toBe(false);
        media.tracks[0]?.end();
        yield* eventuallyEffect(
          Effect.map(screenshare.isSourceEnabled.get, (enabled) => !enabled)
        );
        expect(yield* screenshare.isSourceEnabled.get).toBe(false);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-06 the broadcast of one track can stop, and the toggle stops the two tracks",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { screenshare, audio, video } = yield* start();
        yield* screenshare.startBroadcasting;
        yield* eventually(() => audio.length === 2 && video.length === 2);
        yield* screenshare.audio.stopBroadcasting;
        yield* eventually(() => audio.length === 3);
        expect(yield* screenshare.audio.isBroadcasting.get).toBe(false);
        expect(yield* screenshare.isBroadcasting.get).toBe(true);
        expect(media.liveTracks()).toHaveLength(2);

        yield* screenshare.toggleBroadcasting;
        yield* eventually(() => video.length === 3);
        expect(yield* screenshare.isBroadcasting.get).toBe(false);
        expect(yield* screenshare.isSourceEnabled.get).toBe(true);
        yield* eventually(() => media.liveTracks().length === 0);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-07 the options give the constraints and the first broadcast state",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { audio, video } = yield* start({
          activateSource: true,
          audio: false,
          video: { constraints: { frameRate: 5 }, broadcasting: true }
        });
        yield* eventually(() => video.length === 2);
        expect(media.displayMediaCalls).toEqual([
          { audio: undefined, video: { frameRate: 5 } }
        ]);
        yield* advance(5);
        expect(labels(audio)).toEqual(["silence"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-07 with retainIdleTracks, the screen share stays acquired while the broadcast is stopped",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { screenshare, video } = yield* start({ retainIdleTracks: true });
        yield* screenshare.startBroadcasting;
        yield* eventually(() => video.length === 2);
        yield* screenshare.stopBroadcasting;
        yield* eventually(() => video.length === 3);
        yield* advance(5);
        expect(media.liveTracks()).toHaveLength(2);
        yield* screenshare.disableSource;
        yield* eventually(() => media.liveTracks().length === 0);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SS-08 after the screen share ends, a new start shows the prompt again",
    () => {
      const media = new FakeMediaBackend();
      return Effect.gen(function* () {
        const { screenshare, video } = yield* start();
        yield* screenshare.startBroadcasting;
        yield* eventually(() => video.length === 2);
        media.tracks[0]?.end();
        yield* eventually(() => video.length === 3);
        yield* screenshare.startBroadcasting;
        yield* eventually(() => video.length === 4);
        expect(media.displayMediaCalls).toHaveLength(2);
        expect(video[3]).not.toBe(video[1]);
        expect(video[3]?.readyState).toBe("live");
      }).pipe(Effect.provide(media.layer));
    }
  );
});
