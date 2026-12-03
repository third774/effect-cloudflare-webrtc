import { RoomId } from "#domain/Protocol"
import { Route } from "@effect/ui"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Room: Route.make("/rooms/:roomId", { params: { roomId: RoomId } }),
  NotFound: Route.make("/*")
})
