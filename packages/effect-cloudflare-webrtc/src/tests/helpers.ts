import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { RealtimeClient } from "../effect/client/RealtimeClient";
import { RealtimeApi } from "../effect/client/RealtimeApi";
import { fakePrefix, FakeSfu } from "./fakes/FakeSfu";
import { makeFakePeerConnections } from "./fakes/FakeWebRtc";

import type { RealtimeConfig } from "../effect/client/Config";
import type { FakePeerConnectionsControl } from "./fakes/FakeWebRtc";

export interface TestEnvironment {
  readonly sfu: FakeSfu;
  readonly peerConnections: FakePeerConnectionsControl;
  readonly layer: Layer.Layer<RealtimeClient | RealtimeApi>;
}

/** `RealtimeClient` on the fake SFU and the fake peer connections. */
export function makeTestEnvironment(
  config: RealtimeConfig = {}
): TestEnvironment {
  const sfu = new FakeSfu();
  const fake = makeFakePeerConnections();
  const options = { prefix: fakePrefix, ...config };
  const api = RealtimeApi.layer(options).pipe(Layer.provide(sfu.layer));
  return {
    sfu,
    peerConnections: fake.control,
    layer: Layer.merge(
      RealtimeClient.layer(options).pipe(
        Layer.provide(fake.layer),
        Layer.provide(api)
      ),
      api
    )
  };
}

/** Lets promises and timers of the JavaScript runtime run. */
const realTurn = Effect.promise<void>(
  () => new Promise((resolve) => setImmediate(resolve))
);

/**
 * Moves the test clock by `millis` in steps of 1 ms, and lets the real event
 * loop run between the steps. The code under test mixes the test clock
 * (sleep, timeout) with real promises (the fake browser APIs).
 */
export const advance = (millis: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < millis; i++) {
      yield* TestClock.adjust("1 millis");
      yield* realTurn;
    }
    yield* realTurn;
  });

/**
 * Waits until the check passes. It moves the test clock by 1 ms for each
 * attempt. It fails after `limit` milliseconds of test time.
 */
export const eventually = <A>(
  check: () => A | undefined | false,
  limit = 200
): Effect.Effect<A> =>
  Effect.gen(function* () {
    for (let i = 0; i < limit; i++) {
      const result = check();
      if (result !== undefined && result !== false) return result;
      yield* TestClock.adjust("1 millis");
      yield* realTurn;
    }
    const result = check();
    if (result !== undefined && result !== false) return result;
    return yield* Effect.die(
      new Error(`The condition did not become true in ${limit} ms of test time`)
    );
  });

/** The same as `eventually`, for a check that is an effect. */
export const eventuallyEffect = <A>(
  check: Effect.Effect<A | undefined | false>,
  limit = 200
): Effect.Effect<A> =>
  Effect.gen(function* () {
    for (let i = 0; i <= limit; i++) {
      const result = yield* check;
      if (result !== undefined && result !== false) return result;
      yield* TestClock.adjust("1 millis");
      yield* realTurn;
    }
    return yield* Effect.die(
      new Error(`The condition did not become true in ${limit} ms of test time`)
    );
  });

/** Waits until the state has the tag, and returns the state. */
export const waitForTag = <
  S extends { readonly _tag: string },
  Tag extends S["_tag"]
>(
  get: Effect.Effect<S>,
  tag: Tag,
  limit?: number
): Effect.Effect<Extract<S, { readonly _tag: Tag }>> => {
  const hasTag = (state: S): state is Extract<S, { readonly _tag: Tag }> =>
    state._tag === tag;
  return eventuallyEffect(
    Effect.map(get, (state) => (hasTag(state) ? state : undefined)),
    limit
  );
};

// Keep retired sessions visible. Closing a peer does not prove that the SFU
// has reclaimed its tracks. Caller-owned push sources are outside this ledger.
export function resources(input: {
  env?: TestEnvironment;
  media?: import("./fakes/FakeMedia").FakeMediaBackend;
  controls: import("./fakes/ControlledOperations").ControlledOperations;
}) {
  const { env, media, controls } = input;
  return {
    operations: controls.pending.map(({ id, name }) => ({ id, name })),
    captures: media?.liveTracks().map((t) => t.id) ?? [],
    peers:
      env?.peerConnections.created.flatMap((p, i) =>
        p.connectionState === "closed" ? [] : [i]
      ) ?? [],
    allocations: env
      ? [...env.sfu.sessions.keys()].flatMap((sessionId) => {
          const { pulls, pushes } = env.sfu.openTracks(sessionId);
          return [...pulls, ...pushes].map(([mid]) => ({ sessionId, mid }));
        })
      : []
  };
}
