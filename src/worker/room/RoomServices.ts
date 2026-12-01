import {
  ChatMessage,
  Participant,
  type ServerMessage,
  ServerMessageJson
} from "#domain/Protocol"
import { Context, Effect, Layer, Option, Schema } from "effect"

// The Durable Object's own state, so that the room's programs can reach its
// storage and sockets as a service.
export class RoomState extends Context.Service<RoomState, DurableObjectState>()(
  "room/RoomState"
) {}

const encodeParticipant = Schema.encodeSync(Participant)
const decodeParticipant = Schema.decodeUnknownOption(Participant)
const encodeServerMessage = Schema.encodeSync(ServerMessageJson)

// Each participant is one hibernatable WebSocket. The participant's state is
// the socket's attachment, so it survives hibernation without storage writes
// and goes away with the socket.
export class Connections extends Context.Service<Connections, {
  readonly accept: (socket: WebSocket, participant: Participant) => Effect.Effect<void>
  readonly participant: (socket: WebSocket) => Effect.Effect<Option.Option<Participant>>
  readonly update: (
    socket: WebSocket,
    f: (participant: Participant) => Participant
  ) => Effect.Effect<Option.Option<Participant>>
  readonly participants: (options?: { readonly except?: WebSocket }) => Effect.Effect<ReadonlyArray<Participant>>
  readonly send: (socket: WebSocket, message: ServerMessage) => Effect.Effect<void>
  readonly broadcast: (message: ServerMessage, options?: { readonly except?: WebSocket }) => Effect.Effect<void>
}>()("room/Connections") {
  static readonly layer = Layer.effect(
    Connections,
    Effect.gen(function*() {
      const state = yield* RoomState

      const read = (socket: WebSocket) => decodeParticipant(socket.deserializeAttachment())

      const open = (except: WebSocket | undefined) =>
        state.getWebSockets().filter((socket) =>
          socket !== except && socket.readyState === WebSocket.OPEN
        )

      const sendRaw = (socket: WebSocket, text: string) =>
        Effect.try({
          try: () => socket.send(text),
          catch: (cause) => cause
        }).pipe(
          Effect.catch((cause) => Effect.logWarning("Could not send to a socket", cause))
        )

      return Connections.of({
        accept: (socket, participant) =>
          Effect.sync(() => {
            state.acceptWebSocket(socket)
            socket.serializeAttachment(encodeParticipant(participant))
          }),
        participant: (socket) => Effect.sync(() => read(socket)),
        update: (socket, f) =>
          Effect.sync(() =>
            Option.map(read(socket), (participant) => {
              const next = f(participant)
              socket.serializeAttachment(encodeParticipant(next))
              return next
            })
          ),
        participants: (options) =>
          Effect.sync(() =>
            open(options?.except).flatMap((socket) => Option.toArray(read(socket)))
              .sort((a, b) => a.joinedAt - b.joinedAt)
          ),
        send: (socket, message) => sendRaw(socket, encodeServerMessage(message)),
        broadcast: (message, options) =>
          Effect.suspend(() => {
            const text = encodeServerMessage(message)
            return Effect.forEach(open(options?.except), (socket) => sendRaw(socket, text), { discard: true })
          })
      })
    })
  )
}

const ChatRow = Schema.Struct({
  id: Schema.String,
  author_id: Schema.String,
  author_name: Schema.String,
  text: Schema.String,
  sent_at: Schema.Number
})
const decodeChatRows = Schema.decodeUnknownSync(Schema.Array(ChatRow))
const decodeChatMessage = Schema.decodeUnknownSync(ChatMessage)

const historyLimit = 200

// The room's chat history, kept in the Durable Object's SQLite storage so
// that it outlives the sockets and the object's restarts.
export class ChatLog extends Context.Service<ChatLog, {
  readonly append: (message: ChatMessage) => Effect.Effect<void>
  readonly recent: Effect.Effect<ReadonlyArray<ChatMessage>>
}>()("room/ChatLog") {
  static readonly layer = Layer.effect(
    ChatLog,
    Effect.gen(function*() {
      const { storage } = yield* RoomState
      const sql = storage.sql

      yield* Effect.sync(() =>
        sql.exec(`
          CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            author_id TEXT NOT NULL,
            author_name TEXT NOT NULL,
            text TEXT NOT NULL,
            sent_at INTEGER NOT NULL
          )
        `)
      )

      return ChatLog.of({
        append: (message) =>
          Effect.sync(() => {
            sql.exec(
              "INSERT INTO chat_messages (id, author_id, author_name, text, sent_at) VALUES (?, ?, ?, ?, ?)",
              message.id,
              message.authorId,
              message.authorName,
              message.text,
              message.sentAt
            )
            sql.exec(
              "DELETE FROM chat_messages WHERE id NOT IN (SELECT id FROM chat_messages ORDER BY sent_at DESC LIMIT ?)",
              historyLimit
            )
          }),
        recent: Effect.sync(() =>
          decodeChatRows(
            sql.exec("SELECT * FROM chat_messages ORDER BY sent_at DESC LIMIT ?", historyLimit).toArray()
          )
            .map((row) =>
              decodeChatMessage({
                id: row.id,
                authorId: row.author_id,
                authorName: row.author_name,
                text: row.text,
                sentAt: row.sent_at
              })
            )
            .reverse()
        )
      })
    })
  )
}

export const RoomServicesLive = Layer.mergeAll(Connections.layer, ChatLog.layer)
