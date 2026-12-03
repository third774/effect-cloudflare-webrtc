import { ChatMessage, type ServerMessage, ServerMessageJson } from "#domain/Protocol"
import { Effect, Option, Schema } from "effect"
import { type ChatEntry, chatHistoryLimit, Member, type RoomModel } from "./RoomModel.ts"

// A socket points to its connection and, once the room has let it in, to
// its participant. The participant itself lives in the room's model, so it
// outlasts the socket.
export const SocketAttachment = Schema.Struct({
  connectionId: Schema.String,
  participantId: Schema.NullOr(Schema.String),
  connectedAt: Schema.Number
})
export type SocketAttachment = typeof SocketAttachment.Type

const encodeAttachment = Schema.encodeSync(SocketAttachment)
const decodeAttachment = Schema.decodeUnknownOption(SocketAttachment)
const encodeServerMessage = Schema.encodeSync(ServerMessageJson)
const decodeNumber = Schema.decodeUnknownSync(Schema.Number)

export const readAttachment = (socket: WebSocket): Option.Option<SocketAttachment> =>
  decodeAttachment(socket.deserializeAttachment())

// Accepts a new socket as a hibernatable WebSocket. The connection id is
// also the socket's tag, so the room can find the socket by it.
export const acceptSocket = (state: DurableObjectState, socket: WebSocket, attachment: SocketAttachment): void => {
  state.acceptWebSocket(socket, [attachment.connectionId])
  socket.serializeAttachment(encodeAttachment(attachment))
}

export const closeSocket = (socket: WebSocket, code: number, reason: string): void => {
  try {
    socket.close(code, reason)
  } catch {
    // The socket is already closed.
  }
}

// The room's open sockets, by connection id. The room's handlers use this
// to tell the tabs about changes.
export interface RoomSockets {
  readonly open: Effect.Effect<ReadonlyArray<SocketAttachment>>
  // When the room last heard from each open socket: the newest of its
  // connect time and its last heartbeat.
  readonly seen: Effect.Effect<Record<string, number>>
  // Points the socket to its participant. Returns false when the socket is
  // gone.
  readonly attach: (connectionId: string, participantId: string) => Effect.Effect<boolean>
  readonly send: (connectionId: string, message: ServerMessage) => Effect.Effect<void>
  readonly close: (connectionId: string, code: number, reason: string) => Effect.Effect<void>
}

export const makeRoomSockets = (state: DurableObjectState): RoomSockets => {
  const openSockets = () =>
    state.getWebSockets().flatMap((socket) =>
      socket.readyState === WebSocket.OPEN
        ? Option.toArray(Option.map(readAttachment(socket), (attachment) => ({ socket, attachment })))
        : []
    )
  const find = (connectionId: string) =>
    state.getWebSockets(connectionId).find((socket) => socket.readyState === WebSocket.OPEN)

  return {
    open: Effect.sync(() => openSockets().map(({ attachment }) => attachment)),
    seen: Effect.sync(() => {
      const seen: Record<string, number> = {}
      for (const { attachment, socket } of openSockets()) {
        const heartbeatAt = state.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0
        seen[attachment.connectionId] = Math.max(attachment.connectedAt, heartbeatAt)
      }
      return seen
    }),
    attach: (connectionId, participantId) =>
      Effect.sync(() => {
        const socket = find(connectionId)
        if (socket === undefined) return false
        const attachment = readAttachment(socket)
        if (Option.isNone(attachment)) return false
        socket.serializeAttachment(encodeAttachment({ ...attachment.value, participantId }))
        return true
      }),
    send: (connectionId, message) =>
      Effect.try({
        try: () => find(connectionId)?.send(encodeServerMessage(message)),
        catch: (cause) => cause
      }).pipe(
        Effect.asVoid,
        Effect.catch((cause) => Effect.logWarning("Could not send to a socket", cause))
      ),
    close: (connectionId, code, reason) =>
      Effect.sync(() => {
        for (const socket of state.getWebSockets(connectionId)) closeSocket(socket, code, reason)
      })
  }
}

// The room's model in its own SQLite tables.
export interface RoomStorage {
  readonly load: Effect.Effect<RoomModel>
  // Writes the rows that changed between two models, in one transaction.
  readonly save: (previous: RoomModel, next: RoomModel) => Effect.Effect<void>
  // Deletes all but the newest `keep` finished requests from the entity
  // mailbox.
  readonly pruneMailbox: (keep: number) => Effect.Effect<void>
}

const MemberJson = Schema.fromJsonString(Member)
const encodeMember = Schema.encodeSync(MemberJson)
const decodeMember = Schema.decodeUnknownOption(MemberJson)
const MemberRow = Schema.Struct({ id: Schema.String, member: Schema.String })
const decodeMemberRow = Schema.decodeUnknownOption(MemberRow)
const DepartedRow = Schema.Struct({ id: Schema.String, left_at: Schema.Number })
const decodeDepartedRow = Schema.decodeUnknownOption(DepartedRow)

const ChatRow = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  author_id: Schema.String,
  author_name: Schema.String,
  text: Schema.String,
  sent_at: Schema.Number
})
const decodeChatRow = Schema.decodeUnknownOption(ChatRow)
const decodeChatMessage = Schema.decodeUnknownOption(ChatMessage)

// A change to `lastSeenAt` alone is not written. See `Member`.
const memberChanged = (before: Member | undefined, after: Member): boolean =>
  before === undefined ||
  before.participant !== after.participant ||
  before.resumeToken !== after.resumeToken ||
  before.connectionId !== after.connectionId ||
  before.lastSeq !== after.lastSeq ||
  before.connectSeq !== after.connectSeq

export const makeRoomStorage = (storage: DurableObjectStorage): RoomStorage => {
  const sql = storage.sql
  sql.exec(`CREATE TABLE IF NOT EXISTS room_members (id TEXT PRIMARY KEY, member TEXT NOT NULL)`)
  sql.exec(`CREATE TABLE IF NOT EXISTS room_departed (id TEXT PRIMARY KEY, left_at INTEGER NOT NULL)`)
  sql.exec(`
    CREATE TABLE IF NOT EXISTS room_chat (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      text TEXT NOT NULL,
      sent_at INTEGER NOT NULL
    )
  `)

  // A row that no longer decodes, for example after a schema change, is
  // deleted, so that it does not stay in storage unseen.
  const loadMembers = () => {
    const members: Record<string, Member> = {}
    const unreadable: Array<SqlStorageValue> = []
    for (const row of sql.exec("SELECT id, member FROM room_members").toArray()) {
      const member = Option.flatMap(decodeMemberRow(row), ({ member }) => decodeMember(member))
      if (Option.isSome(member)) members[member.value.participant.id] = member.value
      else unreadable.push(row["id"] ?? null)
    }
    for (const id of unreadable) sql.exec("DELETE FROM room_members WHERE id = ?", id)
    return { members, unreadable: unreadable.length }
  }

  const loadDeparted = () => {
    const departed: Record<string, number> = {}
    for (const row of sql.exec("SELECT id, left_at FROM room_departed").toArray()) {
      Option.map(decodeDepartedRow(row), ({ id, left_at }) => {
        departed[id] = left_at
      })
    }
    return departed
  }

  const loadChat = (): ReadonlyArray<ChatEntry> =>
    sql.exec("SELECT * FROM room_chat ORDER BY seq DESC LIMIT ?", chatHistoryLimit).toArray()
      .flatMap((raw) =>
        Option.toArray(Option.flatMap(decodeChatRow(raw), (row) =>
          Option.map(
            decodeChatMessage({
              id: row.id,
              authorId: row.author_id,
              authorName: row.author_name,
              text: row.text,
              sentAt: row.sent_at
            }),
            (message) => ({ seq: row.seq, message })
          )))
      )
      .reverse()

  const saveMembers = (previous: RoomModel["members"], next: RoomModel["members"]) => {
    for (const [id, member] of Object.entries(next)) {
      if (memberChanged(previous[id], member)) {
        sql.exec(
          "INSERT INTO room_members (id, member) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET member = excluded.member",
          id,
          encodeMember(member)
        )
      }
    }
    for (const id of Object.keys(previous)) {
      if (next[id] === undefined) sql.exec("DELETE FROM room_members WHERE id = ?", id)
    }
  }

  const saveDeparted = (previous: RoomModel["departed"], next: RoomModel["departed"]) => {
    for (const [id, leftAt] of Object.entries(next)) {
      if (previous[id] !== leftAt) {
        sql.exec(
          "INSERT INTO room_departed (id, left_at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET left_at = excluded.left_at",
          id,
          leftAt
        )
      }
    }
    for (const id of Object.keys(previous)) {
      if (next[id] === undefined) sql.exec("DELETE FROM room_departed WHERE id = ?", id)
    }
  }

  const saveChat = (previous: RoomModel["chat"], next: RoomModel["chat"]) => {
    const previousIds = new Set(previous.map((entry) => entry.message.id))
    const nextIds = new Set(next.map((entry) => entry.message.id))
    for (const { message, seq } of next) {
      if (!previousIds.has(message.id)) {
        sql.exec(
          "INSERT INTO room_chat (id, seq, author_id, author_name, text, sent_at) VALUES (?, ?, ?, ?, ?, ?)",
          message.id,
          seq,
          message.authorId,
          message.authorName,
          message.text,
          message.sentAt
        )
      }
    }
    for (const id of previousIds) {
      if (!nextIds.has(id)) sql.exec("DELETE FROM room_chat WHERE id = ?", id)
    }
  }

  return {
    load: Effect.gen(function*() {
      const { members, unreadable } = yield* Effect.sync(loadMembers)
      if (unreadable > 0) yield* Effect.logWarning("Deleted member rows that could not be read", { unreadable })
      return { members, departed: yield* Effect.sync(loadDeparted), chat: yield* Effect.sync(loadChat) }
    }),
    save: (previous, next) =>
      Effect.sync(() =>
        storage.transactionSync(() => {
          if (previous.members !== next.members) saveMembers(previous.members, next.members)
          if (previous.departed !== next.departed) saveDeparted(previous.departed, next.departed)
          if (previous.chat !== next.chat) saveChat(previous.chat, next.chat)
        })
      ),
    // The Cloudflare cluster runtime keeps every finished request so that
    // it can drop duplicates, and it has no retention setting yet. The
    // newest `keep` requests still drop duplicates. An older request that is
    // sent again runs again, so every room message must be safe to run
    // twice. This reads the runtime's own `cluster_messages` and
    // `cluster_replies` tables, so check it when
    // `@effect/platform-cloudflare` changes.
    pruneMailbox: (keep) =>
      Effect.sync(() =>
        storage.transactionSync(() => {
          const boundary = sql.exec(
            "SELECT rowid FROM cluster_messages WHERE processed = 1 ORDER BY rowid DESC LIMIT 1 OFFSET ?",
            keep
          ).toArray()[0]?.["rowid"]
          if (typeof boundary !== "number") return
          sql.exec(
            `DELETE FROM cluster_replies WHERE request_id IN
              (SELECT request_id FROM cluster_messages WHERE processed = 1 AND rowid <= ?)`,
            boundary
          )
          sql.exec("DELETE FROM cluster_messages WHERE processed = 1 AND rowid <= ?", boundary)
        })
      )
  }
}

// Numbers the room's actions in the order that their events arrive. The
// counter is saved before the action is sent, so a number is never used
// twice, also across restarts.
export const makeRoomSequence = (storage: DurableObjectStorage): () => number => {
  const sql = storage.sql
  sql.exec("CREATE TABLE IF NOT EXISTS room_sequence (id INTEGER PRIMARY KEY CHECK (id = 0), value INTEGER NOT NULL)")
  return () =>
    decodeNumber(
      sql.exec(
        `INSERT INTO room_sequence (id, value) VALUES (0, 1)
         ON CONFLICT (id) DO UPDATE SET value = value + 1 RETURNING value`
      ).one()["value"]
    )
}

// The object's name when the runtime gives it, else the name that an
// earlier start saved. An alarm can start the object without its name.
export const rememberObjectName = (storage: DurableObjectStorage, name: string | undefined): string | undefined => {
  const sql = storage.sql
  sql.exec("CREATE TABLE IF NOT EXISTS room_identity (id INTEGER PRIMARY KEY CHECK (id = 0), name TEXT NOT NULL)")
  const stored = sql.exec("SELECT name FROM room_identity WHERE id = 0").toArray()[0]?.["name"]
  if (name === undefined) return typeof stored === "string" ? stored : undefined
  if (stored !== name) {
    sql.exec(
      "INSERT INTO room_identity (id, name) VALUES (0, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name",
      name
    )
  }
  return name
}
