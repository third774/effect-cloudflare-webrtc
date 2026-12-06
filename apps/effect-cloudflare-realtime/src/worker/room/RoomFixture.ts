import type { ServerMessage } from "#domain/Protocol"
import { Effect, Layer } from "effect"
import { Entity } from "effect/cluster"
import { Room } from "./RoomEntity.ts"
import { PresenceCheckNotScheduled, PresenceChecks, RoomHandlers, RoomHosts } from "./RoomHandlers.ts"
import { emptyRoom, type RoomModel } from "./RoomModel.ts"
import type { RoomSockets, RoomStorage, SocketAttachment } from "./RoomServices.ts"

interface FakeSocket {
  attachment: SocketAttachment
  seenAt: number
  readonly sent: Array<ServerMessage>
  closed: number | null
}

// A room's object as the handlers see it: its open sockets and its stored
// model. Each `start` is a new instance of the object, like after a
// restart, with the same sockets and storage.
export const makeObject = () => {
  const sockets = new Map<string, FakeSocket>()
  let stored: RoomModel = emptyRoom
  const scheduled: Array<number> = []
  // How many of the next presence check sends fail.
  const failures = { next: 0 }

  const open = () => [...sockets.values()].filter((socket) => socket.closed === null)

  const roomSockets: RoomSockets = {
    open: Effect.sync(() => open().map((socket) => socket.attachment)),
    seen: Effect.sync(() =>
      Object.fromEntries(open().map((socket) => [socket.attachment.connectionId, socket.seenAt]))
    ),
    attach: (connectionId, participantId) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket === undefined || socket.closed !== null) return false
        socket.attachment = { ...socket.attachment, participantId }
        return true
      }),
    send: (connectionId, message) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket !== undefined && socket.closed === null) socket.sent.push(message)
      }),
    close: (connectionId, code) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket !== undefined && socket.closed === null) socket.closed = code
      })
  }

  const storage: RoomStorage = {
    load: Effect.sync(() => stored),
    save: (_previous, next) =>
      Effect.sync(() => {
        stored = next
      }),
    pruneMailbox: () => Effect.void
  }

  const layer = () => {
    const resources = { sockets: roomSockets, storage }
    return RoomHandlers.pipe(
      Layer.provide(Layer.succeed(RoomHosts, RoomHosts.of({ resources: () => Effect.succeed(resources) }))),
      Layer.provide(
        Layer.succeed(
          PresenceChecks,
          PresenceChecks.of({
            schedule: (_roomId, dueAt) =>
              Effect.suspend(() => {
                if (failures.next > 0) {
                  failures.next--
                  return Effect.fail(new PresenceCheckNotScheduled({ cause: "mailbox full" }))
                }
                scheduled.push(dueAt)
                return Effect.void
              })
          })
        )
      )
    )
  }

  // Starts the room's handlers, as the object does when it starts.
  const start = Effect.gen(function* () {
    const makeClient = yield* Entity.makeTestClient(Room, layer())
    return yield* makeClient("room-1")
  })

  const openSocket = (connectionId: string, connectedAt = Date.now()) => {
    const socket: FakeSocket = {
      attachment: { connectionId, participantId: null, connectedAt },
      seenAt: connectedAt,
      sent: [],
      closed: null
    }
    sockets.set(connectionId, socket)
    return socket
  }

  return { openSocket, start, scheduled, failures, stored: () => stored, sockets }
}

export const welcomeOf = (socket: FakeSocket) => {
  const welcome = socket.sent[0]
  if (welcome?._tag !== "Welcomed") throw new Error(`Expected Welcomed, got ${welcome?._tag}`)
  return welcome
}
