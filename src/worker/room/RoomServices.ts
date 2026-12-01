import { ChatMessage, type ServerMessage, ServerMessageJson } from "#domain/Protocol"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { chatHistoryLimit, Member, type RoomModel } from "./RoomModel.ts"

// The Durable Object's own state, so that the room's programs can reach its
// storage and sockets as a service.
export class RoomContext extends Context.Service<RoomContext, DurableObjectState>()(
  "room/RoomContext"
) {}

// A socket points to its participant. The participant itself lives in the
// room's model, so it outlasts the socket.
export const SocketAttachment = Schema.Struct({
  participantId: Schema.String,
  connectedAt: Schema.Number
})
export type SocketAttachment = typeof SocketAttachment.Type

const encodeAttachment = Schema.encodeSync(SocketAttachment)
const decodeAttachment = Schema.decodeUnknownOption(SocketAttachment)
const encodeServerMessage = Schema.encodeSync(ServerMessageJson)

export interface OpenSocket {
  readonly socket: WebSocket
  readonly attachment: SocketAttachment
}

// The room's hibernatable WebSockets.
export class Sockets extends Context.Service<Sockets, {
  readonly accept: (socket: WebSocket, attachment: SocketAttachment) => Effect.Effect<void>
  readonly attachment: (socket: WebSocket) => Effect.Effect<Option.Option<SocketAttachment>>
  readonly open: Effect.Effect<ReadonlyArray<OpenSocket>>
  // When the room last heard from each participant with an open socket: the
  // newest of its connect time and its last heartbeat.
  readonly seen: Effect.Effect<Record<string, number>>
  readonly send: (socket: WebSocket, message: ServerMessage) => Effect.Effect<void>
  readonly close: (socket: WebSocket, code: number, reason: string) => Effect.Effect<void>
}>()("room/Sockets") {
  static readonly layer = Layer.effect(
    Sockets,
    Effect.gen(function*() {
      const state = yield* RoomContext

      const open = Effect.sync(() =>
        state.getWebSockets().flatMap((socket): ReadonlyArray<OpenSocket> =>
          socket.readyState !== WebSocket.OPEN ? [] : Option.match(decodeAttachment(socket.deserializeAttachment()), {
            onNone: () => [],
            onSome: (attachment) => [{ socket, attachment }]
          })
        )
      )

      return Sockets.of({
        accept: (socket, attachment) =>
          Effect.sync(() => {
            state.acceptWebSocket(socket)
            socket.serializeAttachment(encodeAttachment(attachment))
          }),
        attachment: (socket) => Effect.sync(() => decodeAttachment(socket.deserializeAttachment())),
        open,
        seen: Effect.map(open, (sockets) => {
          const seen: Record<string, number> = {}
          for (const { attachment, socket } of sockets) {
            const heartbeatAt = state.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0
            const at = Math.max(attachment.connectedAt, heartbeatAt, seen[attachment.participantId] ?? 0)
            seen[attachment.participantId] = at
          }
          return seen
        }),
        send: (socket, message) =>
          Effect.try({
            try: () => socket.send(encodeServerMessage(message)),
            catch: (cause) => cause
          }).pipe(
            Effect.catch((cause) => Effect.logWarning("Could not send to a socket", cause))
          ),
        close: (socket, code, reason) =>
          Effect.sync(() => {
            try {
              socket.close(code, reason)
            } catch {
              // The socket is already closed.
            }
          })
      })
    })
  )
}

const MemberJson = Schema.fromJsonString(Member)
const encodeMember = Schema.encodeSync(MemberJson)
const decodeMember = Schema.decodeUnknownOption(MemberJson)
const MemberRow = Schema.Struct({ id: Schema.String, member: Schema.String })
const decodeMemberRow = Schema.decodeUnknownOption(MemberRow)

const ChatRow = Schema.Struct({
  id: Schema.String,
  author_id: Schema.String,
  author_name: Schema.String,
  text: Schema.String,
  sent_at: Schema.Number
})
const decodeChatRow = Schema.decodeUnknownOption(ChatRow)
const decodeChatMessage = Schema.decodeUnknownOption(ChatMessage)

// Writes the room's model to the Durable Object's SQLite storage. A save
// writes only the rows that changed between two models.
export class RoomStorage extends Context.Service<RoomStorage, {
  readonly load: Effect.Effect<RoomModel>
  readonly save: (previous: RoomModel, next: RoomModel) => Effect.Effect<void>
}>()("room/RoomStorage") {
  static readonly layer = Layer.effect(
    RoomStorage,
    Effect.gen(function*() {
      const { storage } = yield* RoomContext
      const sql = storage.sql

      yield* Effect.sync(() => {
        sql.exec(`
          CREATE TABLE IF NOT EXISTS members (
            id TEXT PRIMARY KEY,
            member TEXT NOT NULL
          )
        `)
        sql.exec(`
          CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            author_id TEXT NOT NULL,
            author_name TEXT NOT NULL,
            text TEXT NOT NULL,
            sent_at INTEGER NOT NULL
          )
        `)
      })

      // A row that no longer decodes, for example after a schema change, is
      // deleted, so that it does not stay in storage unseen.
      const loadMembers = () => {
        const members: Record<string, Member> = {}
        const unreadable: Array<SqlStorageValue> = []
        for (const row of sql.exec("SELECT id, member FROM members").toArray()) {
          const member = Option.flatMap(decodeMemberRow(row), ({ member }) => decodeMember(member))
          if (Option.isSome(member)) members[member.value.participant.id] = member.value
          else unreadable.push(row["id"] ?? null)
        }
        for (const id of unreadable) sql.exec("DELETE FROM members WHERE id = ?", id)
        return { members, unreadable: unreadable.length }
      }

      // `rowid` keeps the order of messages with the same `sent_at`.
      const loadChat = () =>
        sql.exec("SELECT * FROM chat_messages ORDER BY rowid DESC LIMIT ?", chatHistoryLimit).toArray()
          .flatMap((raw) =>
            Option.toArray(Option.flatMap(decodeChatRow(raw), (row) =>
              decodeChatMessage({
                id: row.id,
                authorId: row.author_id,
                authorName: row.author_name,
                text: row.text,
                sentAt: row.sent_at
              })))
          )
          .reverse()

      // A change to `lastSeenAt` alone is not written. See `Member`.
      const saveMembers = (previous: RoomModel["members"], next: RoomModel["members"]) => {
        for (const [id, member] of Object.entries(next)) {
          const before = previous[id]
          if (before?.participant !== member.participant || before.resumeToken !== member.resumeToken) {
            sql.exec(
              "INSERT INTO members (id, member) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET member = excluded.member",
              id,
              encodeMember(member)
            )
          }
        }
        for (const id of Object.keys(previous)) {
          if (next[id] === undefined) sql.exec("DELETE FROM members WHERE id = ?", id)
        }
      }

      const saveChat = (previous: RoomModel["chat"], next: RoomModel["chat"]) => {
        const previousIds = new Set(previous.map((message) => message.id))
        const nextIds = new Set(next.map((message) => message.id))
        for (const message of next) {
          if (!previousIds.has(message.id)) {
            sql.exec(
              "INSERT INTO chat_messages (id, author_id, author_name, text, sent_at) VALUES (?, ?, ?, ?, ?)",
              message.id,
              message.authorId,
              message.authorName,
              message.text,
              message.sentAt
            )
          }
        }
        for (const id of previousIds) {
          if (!nextIds.has(id)) sql.exec("DELETE FROM chat_messages WHERE id = ?", id)
        }
      }

      return RoomStorage.of({
        load: Effect.gen(function*() {
          const { members, unreadable } = yield* Effect.sync(loadMembers)
          if (unreadable > 0) yield* Effect.logWarning("Deleted member rows that could not be read", { unreadable })
          return { members, chat: yield* Effect.sync(loadChat) }
        }),
        save: (previous, next) =>
          Effect.sync(() =>
            storage.transactionSync(() => {
              if (previous.members !== next.members) saveMembers(previous.members, next.members)
              if (previous.chat !== next.chat) saveChat(previous.chat, next.chat)
            })
          )
      })
    })
  )
}
