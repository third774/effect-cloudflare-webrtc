import { RoomId, RoomSummary } from "#domain/Protocol"
import { env, exports } from "cloudflare:workers"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { routePartyTracksRequest } from "partytracks/server"

export { Room } from "./Room.ts"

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
    const participants = yield* Effect.promise(() => exports.Room.getByName(roomId).participants())
    return yield* encodeSummary({ roomId, participants })
  }).pipe(Effect.catchTag("SchemaError", notFound))
)

// The room's WebSocket. The Durable Object accepts it, so the upgrade
// response is passed through untouched.
const RoomSocketRoute = HttpRouter.add(
  "GET",
  "/api/rooms/:roomId/ws",
  Effect.gen(function*() {
    const { roomId } = yield* HttpRouter.schemaParams(RoomParams)
    const request = yield* webRequest
    const response = yield* Effect.promise(() => exports.Room.getByName(roomId).fetch(request))
    return HttpServerResponse.raw(response)
  }).pipe(Effect.catchTag("SchemaError", notFound))
)

// The browser's WebRTC negotiation with the Realtime SFU, signed with the
// app's token on the way through.
const PartyTracksRoute = HttpRouter.add(
  "*",
  "/partytracks/*",
  Effect.gen(function*() {
    const request = yield* webRequest
    const response = yield* Effect.promise(() =>
      routePartyTracksRequest({
        appId: env.SFU_APP_ID,
        token: env.SFU_APP_TOKEN,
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
  fetch: (request) => handler(request)
} satisfies ExportedHandler<Env>
