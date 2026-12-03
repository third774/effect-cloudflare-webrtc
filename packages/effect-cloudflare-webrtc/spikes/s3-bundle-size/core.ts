// The core modules that the design uses, in code that a bundler cannot
// remove. The imports are deep (`effect/Effect`), not from the `effect`
// barrel: see import-style.mjs.
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as RcRef from "effect/RcRef";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export class NegotiationError extends Data.TaggedError("NegotiationError")<{
  readonly step: string;
}> {}

class PushTrack extends Request.TaggedClass("PushTrack")<
  { readonly trackName: string },
  string,
  NegotiationError
> {}

export class Session extends Context.Service<
  Session,
  {
    readonly state: SubscriptionRef.SubscriptionRef<string>;
    readonly push: (
      source: Stream.Stream<MediaStreamTrack>
    ) => Effect.Effect<Stream.Stream<string>, never, Scope.Scope>;
  }
>()("spike/Session") {}

export const SessionLive = Layer.effect(
  Session,
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make("Idle");
    const queue = yield* Semaphore.make(1);
    const peerConnection = yield* RcRef.make({
      acquire: Effect.acquireRelease(
        Effect.sync(() => new RTCPeerConnection()),
        (pc) => Effect.sync(() => pc.close())
      ),
      idleTimeToLive: "5 seconds"
    });
    const resolver = RequestResolver.make<PushTrack>((entries) =>
      queue.withPermit(
        Effect.gen(function* () {
          const pc = yield* RcRef.get(peerConnection);
          yield* Effect.tryPromise({
            try: () => pc.createOffer(),
            catch: () => new NegotiationError({ step: "createOffer" })
          });
          for (const entry of entries) {
            entry.completeUnsafe(Exit.succeed(entry.request.trackName));
          }
        }).pipe(Effect.scoped)
      )
    ).pipe(RequestResolver.batchN(32), RequestResolver.setDelay(1));

    return {
      state,
      push: (source) =>
        Effect.gen(function* () {
          const published = yield* Deferred.make<string>();
          yield* source.pipe(
            Stream.changes,
            Stream.switchMap(() =>
              Stream.fromEffect(
                Effect.request(
                  new PushTrack({ trackName: crypto.randomUUID() }),
                  resolver
                ).pipe(
                  Effect.retry(
                    Schedule.exponential("250 millis").pipe(Schedule.jittered)
                  ),
                  Effect.timeout("5 seconds"),
                  Effect.orDie
                )
              )
            ),
            Stream.runForEach((name) => Deferred.succeed(published, name)),
            Effect.forkScoped
          );
          yield* Effect.log("pushed");
          return Stream.zipLatest(
            SubscriptionRef.changes(state),
            Stream.fromEffect(Deferred.await(published))
          ).pipe(Stream.map(([, name]) => name));
        })
    };
  })
);

export const makeRuntime = () => ManagedRuntime.make(SessionLive);
