import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { AudioSink } from "../effect/client/index";
import {
  FakeMediaBackend,
  FakeMediaStream,
  makeDevice
} from "./fakes/FakeMedia";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { advance, eventually, eventuallyEffect } from "./helpers";

import type { AudioSinkElement } from "../effect/client/index";

globalThis.MediaStream = FakeMediaStream;

class FakeAudioElement extends EventTarget implements AudioSinkElement {
  /** Each assignment of `srcObject`. */
  assignments = 0;
  playCalls = 0;
  playFails = false;
  sinkIds: string[] = [];
  private source: MediaProvider | null = null;

  get srcObject(): MediaProvider | null {
    return this.source;
  }
  set srcObject(value: MediaProvider | null) {
    this.source = value;
    this.assignments++;
    // A browser sends `canplay` when the element has data.
    if (value !== null)
      queueMicrotask(() => this.dispatchEvent(new Event("canplay")));
  }
  play(): Promise<void> {
    this.playCalls++;
    if (this.playFails) return Promise.reject(new Error("NotAllowedError"));
    this.dispatchEvent(new Event("playing"));
    return Promise.resolve();
  }
  setSinkId(sinkId: string): Promise<void> {
    this.sinkIds.push(sinkId);
    return sinkId === "missing"
      ? Promise.reject(new Error("NotFoundError"))
      : Promise.resolve();
  }
  tracks(): string[] {
    return this.source instanceof FakeMediaStream
      ? this.source.getTracks().map((track) => track.label)
      : [];
  }
}

/** Safari: no `setSinkId`. */
class FakeSafariAudioElement extends EventTarget implements AudioSinkElement {
  srcObject: MediaProvider | null = null;
  play(): Promise<void> {
    return Promise.resolve();
  }
}

const audio = (label: string) => new FakeMediaStreamTrack("audio", label);

describe("AudioSink", () => {
  it.effect(
    "SINK-01 SINK-02 all attached tracks play in one media stream, and a closed scope removes its track",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      return Effect.gen(function* () {
        const sink: AudioSink = yield* AudioSink.make({
          audioElement: element
        });
        yield* sink.attach(
          Stream.concat(Stream.make(audio("a")), Stream.never)
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* sink.attach(Stream.make(audio("b")));
            yield* eventually(() => element.tracks().length === 2);
            expect(element.tracks()).toEqual(["a", "b"]);
          })
        );
        expect(element.tracks()).toEqual(["a"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SINK-02 BUG-29 a new track of a stream replaces the track before it",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      return Effect.gen(function* () {
        const sink = yield* AudioSink.make({ audioElement: element });
        const queue = yield* Queue.unbounded<MediaStreamTrack>();
        yield* sink.attach(Stream.fromQueue(queue));
        yield* Queue.offer(queue, audio("first"));
        yield* eventually(() => element.tracks().length === 1);
        yield* Queue.offer(queue, audio("second"));
        yield* eventually(() => element.tracks()[0] === "second");
        expect(element.tracks()).toEqual(["second"]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "SINK-03 after each change the element gets the media stream again and plays",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      return Effect.gen(function* () {
        const sink = yield* AudioSink.make({ audioElement: element });
        yield* eventually(() => element.playCalls === 1);
        const before = element.assignments;
        yield* sink.attach(Stream.make(audio("a")));
        yield* eventually(() => element.assignments === before + 1);
        yield* eventually(() => element.playCalls === 2);
        expect(yield* sink.isPlaying.get).toBe(true);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-29 a play that the browser blocks gives isPlaying false, with no failure",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      element.playFails = true;
      return Effect.gen(function* () {
        const sink = yield* AudioSink.make({ audioElement: element });
        yield* sink.attach(Stream.make(audio("a")));
        yield* eventually(() => element.playCalls >= 2);
        expect(yield* sink.isPlaying.get).toBe(false);
        // The application calls `play` from a user gesture.
        element.playFails = false;
        yield* Effect.promise(() => element.play());
        yield* eventuallyEffect(sink.isPlaying.get);
        element.dispatchEvent(new Event("pause"));
        yield* eventuallyEffect(
          Effect.map(sink.isPlaying.get, (playing) => !playing)
        );
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("SINK-04 the audio output device is selected", () => {
    const media = new FakeMediaBackend();
    const element = new FakeAudioElement();
    return Effect.gen(function* () {
      const sink = yield* AudioSink.make({
        audioElement: element,
        sinkId: "speaker"
      });
      expect(sink.isSinkIdSupported).toBe(true);
      yield* sink.setSinkId("headphones");
      expect(element.sinkIds).toEqual(["speaker", "headphones"]);
      expect(yield* Effect.flip(sink.setSinkId("missing"))).toMatchObject({
        _tag: "SinkError",
        reason: "rejected"
      });
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "SINK-04 a browser with no setSinkId gives an error, and the sink works",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeSafariAudioElement();
      return Effect.gen(function* () {
        const sink = yield* AudioSink.make({
          audioElement: element,
          sinkId: "speaker"
        });
        expect(sink.isSinkIdSupported).toBe(false);
        expect(yield* Effect.flip(sink.setSinkId("speaker"))).toMatchObject({
          _tag: "SinkError",
          reason: "not-supported"
        });
        expect(element.srcObject).not.toBeNull();
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect("SINK-05 the audio output devices are given", () => {
    const media = new FakeMediaBackend();
    const speaker = makeDevice("audiooutput", "Speaker");
    media.devices = [makeDevice("audioinput", "Mic"), speaker];
    return Effect.gen(function* () {
      const sink = yield* AudioSink.make({
        audioElement: new FakeAudioElement()
      });
      yield* eventuallyEffect(
        Effect.map(sink.availableDevices.get, (list) => list.length === 1)
      );
      expect(yield* sink.availableDevices.get).toEqual([speaker]);
    }).pipe(Effect.provide(media.layer));
  });

  it.effect(
    "SINK-06 closing the scope of the sink removes all tracks and clears the element",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      return Effect.gen(function* () {
        const seen: { stream: MediaProvider | null } = { stream: null };
        yield* Effect.scoped(
          Effect.gen(function* () {
            const sink = yield* AudioSink.make({ audioElement: element });
            yield* sink.attach(
              Stream.concat(Stream.make(audio("a")), Stream.never)
            );
            yield* eventually(() => element.tracks().length === 1);
            seen.stream = element.srcObject;
          })
        );
        yield* advance(2);
        expect(element.srcObject).toBeNull();
        expect(
          seen.stream instanceof FakeMediaStream
            ? seen.stream.getTracks()
            : undefined
        ).toEqual([]);
      }).pipe(Effect.provide(media.layer));
    }
  );

  it.effect(
    "BUG-51 the Effect AudioSink does not write to the element after its scope closes",
    () => {
      const media = new FakeMediaBackend();
      const element = new FakeAudioElement();
      return Effect.gen(function* () {
        const queue = yield* Queue.unbounded<MediaStreamTrack>();
        const sinkScope = yield* Scope.make();
        const attachScope = yield* Scope.make();
        const sink = yield* AudioSink.make({ audioElement: element }).pipe(
          Scope.provide(sinkScope)
        );
        yield* sink
          .attach(Stream.fromQueue(queue))
          .pipe(Scope.provide(attachScope));
        yield* Queue.offer(queue, audio("a"));
        yield* eventually(() => element.tracks()[0] === "a");

        yield* Scope.close(sinkScope, Exit.void);
        expect(element.srcObject).toBeNull();
        const assignments = element.assignments;

        // The attach scope lives longer than the sink.
        yield* Queue.offer(queue, audio("b"));
        yield* advance(2);
        expect(element.assignments).toBe(assignments);
        expect(element.srcObject).toBeNull();

        yield* Scope.close(attachScope, Exit.void);
        expect(element.assignments).toBe(assignments);
        expect(element.srcObject).toBeNull();
      }).pipe(Effect.provide(media.layer));
    }
  );
});
