import { ChatText, DisplayName, MediaStatus, PublishedTracks } from "#domain/Protocol"
import { DateTime, PrimaryKey, Schema } from "effect"
import { ClusterSchema, DeliverAt, Entity } from "effect/cluster"
import { Rpc } from "effect/rpc"

// The tab's socket closed before the room let it in.
export class ConnectionClosed extends Schema.TaggedError<ConnectionClosed>()("ConnectionClosed", {
  connectionId: Schema.String
}) {}

// A presence check that is due at `dueAt`. Its primary key is its due time,
// so the room never keeps two checks for the same time.
export class CheckPresencePayload extends Schema.Class<CheckPresencePayload>("CheckPresencePayload")({
  dueAt: Schema.Number
}) {
  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.dueAt)
  }
  [PrimaryKey.symbol]() {
    return `presence-${this.dueAt}`
  }
}

// A tab's socket opened. The room takes back the participant in `resume`
// when its token is right, and otherwise lets in `newParticipant`. The host
// makes the new participant's id and token, so the message runs the same
// way when it runs again.
const Connect = Rpc.make("Connect", {
  payload: {
    seq: Schema.Number,
    connectionId: Schema.String,
    name: DisplayName,
    resume: Schema.NullOr(Schema.Struct({ participantId: Schema.String, token: Schema.String })),
    newParticipant: Schema.Struct({ participantId: Schema.String, resumeToken: Schema.String }),
    at: Schema.Number
  },
  success: Schema.Struct({ participantId: Schema.String, resumed: Schema.Boolean }),
  error: ConnectionClosed
}).annotate(ClusterSchema.Persisted, true)

const Announce = Rpc.make("Announce", {
  payload: {
    seq: Schema.Number,
    connectionId: Schema.String,
    participantId: Schema.String,
    tracks: PublishedTracks,
    status: MediaStatus,
    at: Schema.Number
  }
}).annotate(ClusterSchema.Persisted, true)

// The host makes the message id, so a message that is sent again is posted
// once.
const PostChat = Rpc.make("PostChat", {
  payload: {
    seq: Schema.Number,
    connectionId: Schema.String,
    participantId: Schema.String,
    messageId: Schema.String,
    text: ChatText,
    at: Schema.Number
  },
  primaryKey: ({ messageId }) => messageId
}).annotate(ClusterSchema.Persisted, true)

// The audio that a tab sends got loud.
const ReportSpeech = Rpc.make("ReportSpeech", {
  payload: {
    seq: Schema.Number,
    connectionId: Schema.String,
    participantId: Schema.String,
    at: Schema.Number
  }
}).annotate(ClusterSchema.Persisted, true)

// A tab's socket closed with `code`.
const Close = Rpc.make("Close", {
  payload: {
    seq: Schema.Number,
    connectionId: Schema.String,
    participantId: Schema.String,
    code: Schema.Number,
    at: Schema.Number
  }
}).annotate(ClusterSchema.Persisted, true)

const CheckPresence = Rpc.make("CheckPresence", { payload: CheckPresencePayload })
  .annotate(ClusterSchema.Persisted, true)

// Who is in the room, for the home page. It changes nothing, so it is not
// saved.
const Summary = Rpc.make("Summary", {
  success: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
})

// One room. Each change to a room is one of these messages, and the room
// handles them one at a time.
export const Room = Entity.make("Room", [Connect, Announce, PostChat, ReportSpeech, Close, CheckPresence, Summary])
