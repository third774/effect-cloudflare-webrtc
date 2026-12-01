import {
  ClientMessage,
  ClientMessageJson,
  heartbeatRequest,
  heartbeatResponse,
  type MediaStatus,
  type PublishedTracks,
  type RoomId,
  ServerMessage,
  ServerMessageJson
} from "#domain/Protocol"
import { Cause, Context, Data, Effect, Layer, Option, Queue, Schedule, Schema, Stream } from "effect"

export const ConnectionEvent = Schema.TaggedUnion({
  Connecting: {},
  Received: { message: ServerMessage },
  Disconnected: {}
})
export type ConnectionEvent = typeof ConnectionEvent.Type

export interface Announcement {
  readonly tracks: PublishedTracks
  readonly status: MediaStatus
}

class SocketClosed extends Data.TaggedError("SocketClosed") {}

const encodeClientMessage = Schema.encodeSync(ClientMessageJson)
const decodeServerMessage = Schema.decodeUnknownOption(ServerMessageJson)

const socketUrl = (roomId: RoomId, name: string) => {
  const url = new URL(`/api/rooms/${roomId}/ws`, window.location.href)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.searchParams.set("name", name)
  return url.toString()
}

// The browser's side of a room: one WebSocket while `connect` runs, opened
// again after a drop. The last announcement is sent on every open, so the
// room learns the tracks again after a reconnect.
export class RoomConnection extends Context.Service<RoomConnection, {
  readonly connect: (roomId: RoomId, name: string) => Stream.Stream<ConnectionEvent>
  readonly announce: (announcement: Announcement) => Effect.Effect<void>
  readonly postChat: (text: string) => Effect.Effect<void>
}>()("calls/RoomConnection") {
  static readonly layer = Layer.sync(RoomConnection, () => {
    let socket: WebSocket | null = null
    let announcement: Announcement | null = null

    const sendNow = (message: ClientMessage) => {
      if (socket !== null && socket.readyState === WebSocket.OPEN) {
        socket.send(encodeClientMessage(message))
      }
    }

    const session = (url: string) =>
      Stream.callback<ConnectionEvent, SocketClosed>(Effect.fnUntraced(function*(queue) {
        const ws = yield* Effect.acquireRelease(
          Effect.sync(() => new WebSocket(url)),
          (ws) =>
            Effect.sync(() => {
              if (socket === ws) socket = null
              ws.close(1000, "Left the room")
            })
        )
        ws.addEventListener("open", () => {
          socket = ws
          if (announcement !== null) sendNow(ClientMessage.cases.Announced.make(announcement))
        })
        ws.addEventListener("message", (event) => {
          if (typeof event.data !== "string" || event.data === heartbeatResponse) return
          Option.match(decodeServerMessage(event.data), {
            onNone: () => console.warn("Dropped an invalid message from the room"),
            onSome: (message) => Queue.offerUnsafe(queue, ConnectionEvent.cases.Received.make({ message }))
          })
        })
        ws.addEventListener("close", () => {
          Queue.failCauseUnsafe(queue, Cause.fail(new SocketClosed()))
        })
        yield* Effect.sync(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(heartbeatRequest)
        }).pipe(
          Effect.repeat(Schedule.spaced("15 seconds")),
          Effect.forkScoped
        )
      }))

    const attempt = (url: string) =>
      Stream.make(ConnectionEvent.cases.Connecting.make({})).pipe(
        Stream.concat(session(url)),
        Stream.catch(() => Stream.make(ConnectionEvent.cases.Disconnected.make({})))
      )

    return RoomConnection.of({
      connect: (roomId, name) =>
        Stream.suspend(() => attempt(socketUrl(roomId, name))).pipe(
          Stream.repeat(Schedule.spaced("2 seconds"))
        ),
      announce: (next) =>
        Effect.sync(() => {
          announcement = next
          sendNow(ClientMessage.cases.Announced.make(next))
        }),
      postChat: (text) => Effect.sync(() => sendNow(ClientMessage.cases.PostedChat.make({ text })))
    })
  })
}
