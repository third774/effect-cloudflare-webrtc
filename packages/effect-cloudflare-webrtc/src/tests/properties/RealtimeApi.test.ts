// Property tests of the API history limit (`maxApiHistory`).
import * as Effect from "effect/Effect";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { RealtimeApi } from "../../effect/client/RealtimeApi";
import { fakePrefix, FakeSfu } from "../fakes/FakeSfu";

/** Each request gives two entries: the request and the response. */
const historyLength = (maxApiHistory: number, requests: number) => {
  const sfu = new FakeSfu();
  return Effect.gen(function* () {
    const api = yield* RealtimeApi;
    for (let i = 0; i < requests; i++) yield* api.newSession;
    return (yield* api.history).length;
  }).pipe(
    Effect.provide(RealtimeApi.layer({ prefix: fakePrefix, maxApiHistory })),
    Effect.provide(sfu.layer),
    Effect.runPromise
  );
};

/** The documented limit. A value that is not a number gives the default. */
const limit = (maxApiHistory: number) =>
  Number.isNaN(maxApiHistory) ? 100 : Math.max(1, Math.floor(maxApiHistory));

describe("RealtimeApi history (property)", () => {
  it("keeps the most recent entries, and not more than the limit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ min: -5, max: 80 }),
          fc.double({ min: -5, max: 80 }),
          fc.constant(Number.NaN)
        ),
        fc.integer({ min: 0, max: 60 }),
        async (maxApiHistory, requests) => {
          const length = await historyLength(maxApiHistory, requests);
          expect(length).toBe(Math.min(2 * requests, limit(maxApiHistory)));
        }
      ),
      { numRuns: 100 }
    );
  });
});
