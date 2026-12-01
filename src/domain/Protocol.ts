import { Schema } from "effect"

// A room is addressed by a short, URL-safe name. Each name is one Durable
// Object, so the name is also the room's identity.
export const RoomId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{2,63}$/)
)
export type RoomId = typeof RoomId.Type

export const DisplayName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(40)
)
export type DisplayName = typeof DisplayName.Type

export const ChatText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2000)
)

// What another participant needs to pull a track from the Realtime SFU.
export const TrackRef = Schema.Struct({
  sessionId: Schema.String,
  trackName: Schema.String
})
export type TrackRef = typeof TrackRef.Type

export const PublishedTracks = Schema.Struct({
  audio: Schema.NullOr(TrackRef),
  video: Schema.NullOr(TrackRef),
  screenVideo: Schema.NullOr(TrackRef),
  screenAudio: Schema.NullOr(TrackRef)
})
export type PublishedTracks = typeof PublishedTracks.Type

export const noPublishedTracks: PublishedTracks = {
  audio: null,
  video: null,
  screenVideo: null,
  screenAudio: null
}

export const MediaStatus = Schema.Struct({
  audioEnabled: Schema.Boolean,
  videoEnabled: Schema.Boolean,
  screensharing: Schema.Boolean,
  handRaised: Schema.Boolean
})
export type MediaStatus = typeof MediaStatus.Type

export const initialMediaStatus: MediaStatus = {
  audioEnabled: false,
  videoEnabled: false,
  screensharing: false,
  handRaised: false
}

export const Participant = Schema.Struct({
  id: Schema.String,
  name: DisplayName,
  joinedAt: Schema.Number,
  tracks: PublishedTracks,
  status: MediaStatus
})
export type Participant = typeof Participant.Type

export const ChatMessage = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  authorName: Schema.String,
  text: ChatText,
  sentAt: Schema.Number
})
export type ChatMessage = typeof ChatMessage.Type

// Messages from a browser to its room.
export const ClientMessage = Schema.TaggedUnion({
  Announced: { tracks: PublishedTracks, status: MediaStatus },
  PostedChat: { text: ChatText }
})
export type ClientMessage = typeof ClientMessage.Type
export const ClientMessageJson = Schema.fromJsonString(ClientMessage)

// Messages from a room to each browser in it.
export const ServerMessage = Schema.TaggedUnion({
  Welcomed: {
    selfId: Schema.String,
    participants: Schema.Array(Participant),
    chat: Schema.Array(ChatMessage)
  },
  ChangedParticipants: { participants: Schema.Array(Participant) },
  PostedChat: { message: ChatMessage }
})
export type ServerMessage = typeof ServerMessage.Type
export const ServerMessageJson = Schema.fromJsonString(ServerMessage)

export const RoomSummary = Schema.Struct({
  roomId: RoomId,
  participants: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
})
export type RoomSummary = typeof RoomSummary.Type

// The text a client sends to keep its socket alive. The room answers it
// without waking from hibernation.
export const heartbeatRequest = "ping"
export const heartbeatResponse = "pong"
