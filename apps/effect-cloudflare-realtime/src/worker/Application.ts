import { CloudflareCluster, CloudflareDurableObjects } from "@effect/platform-cloudflare"
import { exports } from "cloudflare:workers"
import { type Context, Effect, Layer, ManagedRuntime } from "effect"
import { Room } from "./room/RoomEntity.ts"
import { PresenceChecks, RoomHandlers, type RoomResources, RoomHosts } from "./room/RoomHandlers.ts"
import { TracingLive } from "./Tracing.ts"

// The rooms whose Durable Objects run in this isolate. Each object instance
// adds its room when it starts, so the room's handlers can reach its
// sockets and storage. The instance holds its resources, so an entry goes
// away with the instance, and a new instance of the room replaces it.
const rooms = new Map<string, WeakRef<RoomResources>>()

export const registerRoom = (roomId: string, resources: RoomResources): void => {
  rooms.set(roomId, new WeakRef(resources))
}

const RoomHostsLive = Layer.succeed(
  RoomHosts,
  RoomHosts.of({
    resources: (roomId) =>
      Effect.suspend(() => {
        const resources = rooms.get(roomId)?.deref()
        if (resources !== undefined) return Effect.succeed(resources)
        rooms.delete(roomId)
        return Effect.die(new Error(`Room ${roomId} is not hosted in this isolate`))
      })
  })
)

const makeApplication = () =>
  ManagedRuntime.make(
    RoomHandlers.pipe(
      Layer.provide(PresenceChecks.layer),
      Layer.provide(RoomHostsLive),
      Layer.provideMerge(CloudflareCluster.layer({
        entities: [Room],
        entityNamespace: exports.ClusterEntity,
        workflowNamespace: exports.ClusterWorkflow,
        queueNamespace: exports.ClusterDurableQueue,
        singletonNamespace: exports.ClusterSingleton
      })),
      Layer.provideMerge(TracingLive)
    )
  )

type ApplicationContext = Context.Context<ManagedRuntime.ManagedRuntime.Services<ReturnType<typeof makeApplication>>>

type Build =
  | { readonly _tag: "Running"; readonly startedAt: number }
  | { readonly _tag: "Done"; readonly context: ApplicationContext }
  | { readonly _tag: "Failed"; readonly error: unknown }

// A build that has not finished after this long is given up, and the next
// caller starts a new one.
const staleBuildMillis = 15_000
const pollMillis = 20

let build: { state: Build } | undefined

const start = () => {
  const current: { state: Build } = { state: { _tag: "Running", startedAt: Date.now() } }
  build = current
  const runtime = makeApplication()
  runtime.context().then(
    (context) => {
      current.state = { _tag: "Done", context }
    },
    (error: unknown) => {
      current.state = { _tag: "Failed", error }
      if (build === current) build = undefined
      return runtime.dispose()
    }
  )
  return current
}

// Builds the cluster once per isolate, on the first Worker request or the
// first Durable Object start, and every later caller waits for that build.
// The build registers the room's handlers. A second build would find them
// registered and register nothing, and disposing either runtime would
// remove the registration, so a build that is given up is never disposed.
//
// Callers wait by reading the build's state, not by awaiting its promise,
// because Cloudflare ties a promise to the request that created it.
export const initialize = CloudflareDurableObjects.setInitializer(async (_env: Env): Promise<ApplicationContext> => {
  const stale = build !== undefined && build.state._tag === "Running" &&
    Date.now() - build.state.startedAt > staleBuildMillis
  const current = build === undefined || stale ? start() : build
  for (;;) {
    const state = current.state
    if (state._tag === "Done") return state.context
    if (state._tag === "Failed") throw state.error
    await scheduler.wait(pollMillis)
  }
})
