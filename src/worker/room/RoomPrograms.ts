import {
  type ChatMessage,
  ClientMessage,
  ClientMessageJson,
  DisplayName,
  initialMediaStatus,
  noPublishedTracks,
  type Participant,
  ServerMessage
} from "#domain/Protocol"
import { Clock, Effect, Option, Schema } from "effect"
import { ChatLog, Connections } from "./RoomServices.ts"

const decodeName = Schema.decodeUnknownEffect(DisplayName)
const decodeClientMessage = Schema.decodeUnknownEffect(ClientMessageJson)

const broadcastParticipants = (options?: { readonly except?: WebSocket }) =>
  Effect.gen(function*() {
    const connections = yield* Connections
    const participants = yield* connections.participants(options)
    yield* connections.broadcast(ServerMessage.cases.ChangedParticipants.make({ participants }), options)
  })

// Upgrades a request to a WebSocket and adds its sender to the room.
export const join = (request: Request) =>
  Effect.gen(function*() {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 })
    }
    const rawName = new URL(request.url).searchParams.get("name")?.trim()
    const name = yield* decodeName(rawName).pipe(Effect.option)
    if (Option.isNone(name)) {
      return new Response("A name of 1 to 40 characters is required", { status: 400 })
    }

    const connections = yield* Connections
    const chatLog = yield* ChatLog
    const joinedAt = yield* Clock.currentTimeMillis
    const self: Participant = {
      id: crypto.randomUUID(),
      name: name.value,
      joinedAt,
      tracks: noPublishedTracks,
      status: initialMediaStatus
    }

    const { 0: client, 1: server } = new WebSocketPair()
    yield* connections.accept(server, self)

    const participants = yield* connections.participants()
    const chat = yield* chatLog.recent
    yield* connections.send(
      server,
      ServerMessage.cases.Welcomed.make({ selfId: self.id, participants, chat })
    )
    yield* broadcastParticipants({ except: server })
    yield* Effect.logInfo("Participant joined", { id: self.id })

    return new Response(null, { status: 101, webSocket: client })
  })

const handle = (socket: WebSocket, message: ClientMessage) =>
  ClientMessage.match(message, {
    Announced: ({ status, tracks }) =>
      Effect.gen(function*() {
        const connections = yield* Connections
        const updated = yield* connections.update(socket, (participant) => ({ ...participant, status, tracks }))
        if (Option.isSome(updated)) yield* broadcastParticipants()
      }),
    PostedChat: ({ text }) =>
      Effect.gen(function*() {
        const connections = yield* Connections
        const chatLog = yield* ChatLog
        const author = yield* connections.participant(socket)
        if (Option.isNone(author)) return
        const chatMessage: ChatMessage = {
          id: crypto.randomUUID(),
          authorId: author.value.id,
          authorName: author.value.name,
          text,
          sentAt: yield* Clock.currentTimeMillis
        }
        yield* chatLog.append(chatMessage)
        yield* connections.broadcast(ServerMessage.cases.PostedChat.make({ message: chatMessage }))
      })
  })

// Handles one message from a socket. A message the room can't read is
// logged and dropped, so one bad client can't take the room down.
export const receive = (socket: WebSocket, data: string | ArrayBuffer) =>
  typeof data === "string"
    ? decodeClientMessage(data).pipe(
      Effect.flatMap((message) => handle(socket, message)),
      Effect.catchTag("SchemaError", (error) => Effect.logWarning("Dropped an invalid message", error.message))
    )
    : Effect.logWarning("Dropped a binary message")

export const leave = (socket: WebSocket) =>
  Effect.gen(function*() {
    const connections = yield* Connections
    const participant = yield* connections.participant(socket)
    yield* Effect.sync(() => {
      try {
        socket.close(1000, "Left the room")
      } catch {
        // The socket is already closed.
      }
    })
    yield* broadcastParticipants({ except: socket })
    if (Option.isSome(participant)) {
      yield* Effect.logInfo("Participant left", { id: participant.value.id })
    }
  })

export const summary = Effect.gen(function*() {
  const connections = yield* Connections
  const participants = yield* connections.participants()
  return participants.map(({ id, name }) => ({ id, name }))
})
