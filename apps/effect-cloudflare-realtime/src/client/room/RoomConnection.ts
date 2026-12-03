import {
  ClientMessage,
  ClientMessageJson,
  closeCodes,
  heartbeatIntervalMillis,
  heartbeatRequest,
  heartbeatResponse,
  type MediaStatus,
  type PublishedTracks,
  type Resume,
  resumeProtocol,
  type RoomId,
  ServerMessage,
  ServerMessageJson,
  socketProtocol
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

// The tab treats the socket as dead when the room has not answered for this
// long, and opens a new one.
const silenceLimitMillis = heartbeatIntervalMillis * 2.5

const socketUrl = (roomId: RoomId, name: string) => {
  const url = new URL(`/api/rooms/${roomId}/ws`, window.location.href)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.searchParams.set("name", name)
  return url.toString()
}

// The tab keeps its resume token in memory only, so a new tab or a reload
// joins as a new participant.
const protocols = (resume: Resume | null) =>
  resume === null ? [socketProtocol] : [socketProtocol, resumeProtocol(resume)]

// The browser's side of a room: one WebSocket while `connect` runs, opened
// again after a drop. A new socket sends the participant's resume token, so
// the room keeps the same participant. The last announcement is sent on
// every open, so the room has the tab's newest tracks.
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

    const session = (url: string, resume: { current: Resume | null }) =>
      Stream.callback<ConnectionEvent, SocketClosed>(Effect.fnUntraced(function*(queue) {
        const ws = yield* Effect.acquireRelease(
          Effect.sync(() => new WebSocket(url, protocols(resume.current))),
          (ws) =>
            Effect.sync(() => {
              if (socket === ws) socket = null
              ws.close(closeCodes.left, "Left the room")
            })
        )
        // Events of a socket whose session ended change nothing.
        let active = true
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            active = false
          })
        )
        let lastHeardAt = Date.now()
        const closed = () => Queue.failCauseUnsafe(queue, Cause.fail(new SocketClosed()))
        // A page that closes or reloads leaves the room. Without this, the
        // browser sends 1001 and the room keeps the participant until it
        // times out.
        const leaveOnPageHide = () => ws.close(closeCodes.left, "Left the page")
        window.addEventListener("pagehide", leaveOnPageHide)
        yield* Effect.addFinalizer(() => Effect.sync(() => window.removeEventListener("pagehide", leaveOnPageHide)))
        ws.addEventListener("open", () => {
          socket = ws
          lastHeardAt = Date.now()
          if (announcement !== null) sendNow(ClientMessage.cases.Announced.make(announcement))
        })
        ws.addEventListener("message", (event) => {
          lastHeardAt = Date.now()
          if (typeof event.data !== "string" || event.data === heartbeatResponse) return
          Option.match(decodeServerMessage(event.data), {
            onNone: () => console.warn("Dropped an invalid message from the room"),
            onSome: (message) => {
              if (message._tag === "Welcomed") {
                resume.current = { participantId: message.selfId, token: message.resumeToken }
              }
              Queue.offerUnsafe(queue, ConnectionEvent.cases.Received.make({ message }))
            }
          })
        })
        ws.addEventListener("close", (event) => {
          if (!active) return
          // The room removed the participant, so the next socket joins anew.
          if (event.code === closeCodes.removed) resume.current = null
          closed()
        })
        // Also ends a socket that hangs while it connects.
        yield* Effect.sync(() => {
          if (Date.now() - lastHeardAt > silenceLimitMillis) {
            if (socket === ws) socket = null
            ws.close(closeCodes.heartbeatTimedOut, "The room did not answer")
            closed()
          } else if (ws.readyState === WebSocket.OPEN) {
            ws.send(heartbeatRequest)
          }
        }).pipe(
          Effect.repeat(Schedule.spaced(heartbeatIntervalMillis)),
          Effect.forkScoped
        )
      }))

    const attempt = (url: string, resume: { current: Resume | null }) =>
      Stream.make(ConnectionEvent.cases.Connecting.make({})).pipe(
        Stream.concat(session(url, resume)),
        Stream.catch(() => Stream.make(ConnectionEvent.cases.Disconnected.make({})))
      )

    return RoomConnection.of({
      connect: (roomId, name) =>
        Stream.suspend(() => {
          const resume: { current: Resume | null } = { current: null }
          return Stream.suspend(() => attempt(socketUrl(roomId, name), resume)).pipe(
            Stream.repeat(Schedule.spaced("2 seconds"))
          )
        }),
      announce: (next) =>
        Effect.sync(() => {
          announcement = next
          sendNow(ClientMessage.cases.Announced.make(next))
        }),
      postChat: (text) => Effect.sync(() => sendNow(ClientMessage.cases.PostedChat.make({ text })))
    })
  })
}
