import { RoomId, RoomSummary } from "#domain/Protocol"
import { CloudflareCluster } from "@effect/platform-cloudflare"
import { env, exports } from "cloudflare:workers"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { routePartyTracksRequest } from "partytracks-effect/server"
import { initialize } from "./Application.ts"
import { Room } from "./room/RoomEntity.ts"

export { ClusterEntity } from "./RoomHost.ts"
export {
  ClusterDurableQueue,
  ClusterSingleton,
  ClusterWorkflow
} from "@effect/platform-cloudflare/CloudflareDurableObjects"

const RoomParams = Schema.Struct({ roomId: RoomId })
const encodeSummary = HttpServerResponse.schemaJson(RoomSummary)

const notFound = () => Effect.succeed(HttpServerResponse.text("Room not found", { status: 404 }))

const webRequest = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => HttpServerRequest.toWeb(request))

// Who is in a room, for the home page's "join" preview.
const RoomSummaryRoute = HttpRouter.add(
  "GET",
  "/api/rooms/:roomId",
  Effect.gen(function*() {
    const { roomId } = yield* HttpRouter.schemaParams(RoomParams)
    const rooms = yield* Room.client
    const participants = yield* rooms(roomId).Summary()
    return yield* encodeSummary({ roomId, participants })
  }).pipe(
    Effect.catchTag("SchemaError", notFound),
    Effect.catch((error) =>
      Effect.as(
        Effect.logError("Could not read a room", error),
        HttpServerResponse.text("The room is not available", { status: 503 })
      )
    )
  )
)

// The room's WebSocket. The room's Durable Object accepts it, so the upgrade
// response is passed through untouched.
const RoomSocketRoute = HttpRouter.add(
  "GET",
  "/api/rooms/:roomId/ws",
  Effect.gen(function*() {
    const { roomId } = yield* HttpRouter.schemaParams(RoomParams)
    const request = yield* webRequest
    const room = exports.ClusterEntity.getByName(CloudflareCluster.encodeName(Room.type, roomId))
    const response = yield* Effect.promise(() => room.fetch(request))
    return HttpServerResponse.raw(response)
  }).pipe(Effect.catchTag("SchemaError", notFound))
)

// The browser's WebRTC negotiation with the Realtime SFU, signed with the
// app's token on the way through. The browser also gets short-lived TURN
// credentials here, so that restrictive networks can connect.
const PartyTracksRoute = HttpRouter.add(
  "*",
  "/partytracks/*",
  Effect.gen(function*() {
    const request = yield* webRequest
    const response = yield* Effect.promise(() =>
      routePartyTracksRequest({
        appId: env.SFU_APP_ID,
        token: env.SFU_APP_TOKEN,
        turnServerAppId: env.TURN_SERVER_APP_ID,
        turnServerAppToken: env.TURN_SERVER_APP_TOKEN,
        request,
        lockSessionToInitiator: true
      })
    )
    return HttpServerResponse.raw(response)
  })
)

const App = Layer.mergeAll(RoomSummaryRoute, RoomSocketRoute, PartyTracksRoute)

const { handler } = HttpRouter.toWebHandler(App, { disableLogger: true })

export default {
  fetch: async (request, env) => handler(request, await initialize(env))
} satisfies ExportedHandler<Env>
