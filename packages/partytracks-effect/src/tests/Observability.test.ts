import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import { PartyTracks } from "../effect/client/PartyTracks";
import { resilientTrack } from "../effect/client/ResilientTrack";
import { FakeMediaBackend, makeDevice } from "./fakes/FakeMedia";
import { FakeMediaStreamTrack } from "./fakes/FakeWebRtc";
import { eventually, makeTestEnvironment, waitForTag } from "./helpers";
import { makePlainClient, until } from "./plain/helpers";

import type { LogEntry } from "../client/logging";
import type { PartyTracks as PlainPartyTracks } from "../client/PartyTracks";
import type { TrackMetadata } from "../effect/client/TrackMetadata";

const audio = () => new FakeMediaStreamTrack("audio");

const remote = (trackName: string): TrackMetadata => ({
  sessionId: "publisher",
  trackName,
  location: "remote"
});

interface RecordedSpan {
  readonly name: string;
  readonly parent: string | undefined;
  readonly attributes: ReadonlyMap<string, unknown>;
}

/** Records each span that Effect makes. */
const makeRecordingTracer = () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    }
  });
  return {
    read: (): ReadonlyArray<RecordedSpan> =>
      spans.map((span) => ({
        name: span.name,
        parent: Option.match(span.parent, {
          onNone: () => undefined,
          onSome: (parent) => (parent._tag === "Span" ? parent.name : undefined)
        }),
        attributes: span.attributes
      })),
    layer: Layer.succeed(Tracer.Tracer, tracer)
  };
};

interface RecordedLog {
  readonly level: string;
  readonly message: ReadonlyArray<unknown>;
  readonly annotations: Readonly<Record<string, unknown>>;
}

/** Records each log line and its annotations. */
const makeLogRecorder = () => {
  const entries: Array<RecordedLog> = [];
  const logger = Logger.make<unknown, void>((options) => {
    entries.push({
      level: options.logLevel,
      message: Array.isArray(options.message)
        ? options.message
        : [options.message],
      annotations: {
        ...options.fiber.getRef(References.CurrentLogAnnotations)
      }
    });
  });
  return { entries, layer: Logger.layer([logger]) };
};

const isApiResponseError = (part: unknown) =>
  typeof part === "object" &&
  part !== null &&
  "_tag" in part &&
  part._tag === "ApiResponseError";

describe("Observability", () => {
  it.effect("BUG-55 a push makes the spans of 04", () => {
    const env = makeTestEnvironment();
    const tracer = makeRecordingTracer();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(Stream.make(audio()), {
        trackName: "mic"
      });
      yield* waitForTag(pushed.state.get, "Published");

      const spans = tracer.read();
      const session = spans.find((span) => span.name === "partytracks.session");
      const push = spans.find((span) => span.name === "partytracks.push");
      const negotiate = spans.find(
        (span) => span.name === "partytracks.negotiate"
      );

      expect(session).toBeDefined();
      expect(push).toBeDefined();
      expect(negotiate).toBeDefined();
      expect(negotiate?.parent).toBe("partytracks.push");
      expect(session?.attributes.get("sessionId")).toBe("session-0");
      expect(push?.attributes.get("sessionId")).toBe("session-0");
      expect(push?.attributes.get("trackName")).toBe("mic");
      expect(push?.attributes.get("mid")).toBe("0");
      expect(negotiate?.attributes.get("sessionId")).toBe("session-0");
      expect(negotiate?.attributes.get("trackName")).toBe("mic");
    }).pipe(Effect.provide(env.layer), Effect.provide(tracer.layer));
  });

  it.effect("BUG-55 the logs of a push have sessionId and trackName", () => {
    const env = makeTestEnvironment({
      trackRetry: Schedule.spaced("10 millis")
    });
    const logs = makeLogRecorder();
    return Effect.gen(function* () {
      env.sfu.respondOnce("/tracks/new", {
        status: 503,
        body: { errorCode: "temporarily_unavailable_error" }
      });
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(Stream.make(audio()), {
        trackName: "mic"
      });
      yield* waitForTag(pushed.state.get, "Published", 500);

      const open = logs.entries.find(
        (entry) => entry.message[0] === "The session is open"
      );
      expect(open?.annotations).toMatchObject({ sessionId: "session-0" });

      const retry = logs.entries.find(
        (entry) => entry.message[0] === "The push is tried again"
      );
      expect(retry?.annotations).toMatchObject({
        sessionId: "session-0",
        trackName: "mic"
      });
    }).pipe(Effect.provide(env.layer), Effect.provide(logs.layer));
  });

  it.effect("BUG-55 a pull makes the span of 04", () => {
    const env = makeTestEnvironment();
    const tracer = makeRecordingTracer();
    return Effect.gen(function* () {
      const partyTracks = yield* PartyTracks;
      const pulled = yield* partyTracks.pull(remote("camera"));
      yield* waitForTag(pulled.state.get, "Live");

      const spans = tracer.read();
      const pull = spans.find((span) => span.name === "partytracks.pull");
      const negotiate = spans.find(
        (span) => span.name === "partytracks.negotiate"
      );

      expect(spans.some((span) => span.name === "partytracks.session")).toBe(
        true
      );
      expect(pull?.attributes.get("trackName")).toBe("camera");
      expect(pull?.attributes.get("mid")).toBe("0");
      expect(negotiate?.parent).toBe("partytracks.pull");
    }).pipe(Effect.provide(env.layer), Effect.provide(tracer.layer));
  });

  it.effect("BUG-55 a device acquisition makes the span of 04", () => {
    const media = new FakeMediaBackend();
    const builtIn = makeDevice("audioinput", "Built-in");
    media.devices = [builtIn];
    const tracer = makeRecordingTracer();
    return Effect.gen(function* () {
      const tracks: MediaStreamTrack[] = [];
      yield* resilientTrack({ kind: "audioinput" }).pipe(
        Stream.runForEach((track) => Effect.sync(() => tracks.push(track))),
        Effect.forkScoped
      );
      yield* eventually(() => tracks.length === 1);

      const acquire = tracer
        .read()
        .find((span) => span.name === "partytracks.acquire");
      expect(acquire?.attributes.get("kind")).toBe("audioinput");
      expect(acquire?.attributes.get("deviceId")).toBe(builtIn.deviceId);
    }).pipe(Effect.provide(media.layer), Effect.provide(tracer.layer));
  });

  it.effect("BUG-55 a Retrying push logs its error", () => {
    const env = makeTestEnvironment({
      trackRetry: Schedule.spaced("10 millis")
    });
    const logs = makeLogRecorder();
    return Effect.gen(function* () {
      env.sfu.respondOnce("/tracks/new", {
        status: 503,
        body: { errorCode: "temporarily_unavailable_error" }
      });
      const partyTracks = yield* PartyTracks;
      const pushed = yield* partyTracks.push(Stream.make(audio()), {
        trackName: "mic"
      });
      yield* waitForTag(pushed.state.get, "Published", 500);

      const retry = logs.entries.find(
        (entry) => entry.message[0] === "The push is tried again"
      );
      expect(retry?.level).toBe("Info");
      expect(retry?.message.some(isApiResponseError)).toBe(true);
    }).pipe(Effect.provide(env.layer), Effect.provide(logs.layer));
  });
});

describe("BUG-55 Q-12", () => {
  const clients: PlainPartyTracks[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.dispose()));
  });

  it("BUG-55 Q-12 an auth redirect with no handler is logged", async () => {
    const entries: LogEntry[] = [];
    const { sfu, partyTracks } = makePlainClient({
      logger: (entry) => entries.push(entry),
      retry: { initialDelay: 5 }
    });
    clients.push(partyTracks);
    // Two redirects in a row are one series, so there is one error.
    sfu.respondOnce("/sessions/new", "redirect");
    sfu.respondOnce("/sessions/new", "redirect");
    const pushed = partyTracks.push(audio());
    await until(() => pushed.metadata.get());

    const errors = entries.filter((entry) => entry.level === "error");
    expect(errors).toHaveLength(1);
    expect(String(errors[0]?.message[0])).toContain("redirected");
  });
});
