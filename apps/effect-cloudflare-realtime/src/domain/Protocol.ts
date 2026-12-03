import { Effect, Schema } from "effect"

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

// How well the tab's media gets to the SFU and back, as the tab measures it.
export const NetworkQuality = Schema.Literals(["Good", "Poor"])
export type NetworkQuality = typeof NetworkQuality.Type

// A member that the room stored before `network` existed, and a tab of an
// older version, has no `network`. It decodes as "Good".
export const MediaStatus = Schema.Struct({
  audioEnabled: Schema.Boolean,
  videoEnabled: Schema.Boolean,
  screensharing: Schema.Boolean,
  handRaised: Schema.Boolean,
  network: NetworkQuality.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed("Good")))
})
export type MediaStatus = typeof MediaStatus.Type

export const initialMediaStatus: MediaStatus = {
  audioEnabled: false,
  videoEnabled: false,
  screensharing: false,
  handRaised: false,
  network: "Good"
}

// A participant stays in the room while its socket is gone for a short time,
// for example during a deploy or a network change. `connected` is false
// until its tab reconnects or the room removes it.
//
// `lastActiveAt` is the room's time of the participant's last activity: it
// spoke, or it raised its hand. It is null until the first activity.
export const Participant = Schema.Struct({
  id: Schema.String,
  name: DisplayName,
  joinedAt: Schema.Number,
  connected: Schema.Boolean,
  tracks: PublishedTracks,
  status: MediaStatus,
  lastActiveAt: Schema.NullOr(Schema.Number)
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

// The trace context of the browser span that sent a message, in the W3C
// `traceparent` format, so that the room's spans join the browser's trace.
const Traceparent = Schema.optionalKey(Schema.String)

// Messages from a browser to its room. A tab sends `Spoke` when the audio
// that it sends gets loud, at most once in `speechReportIntervalMillis`.
export const ClientMessage = Schema.TaggedUnion({
  Announced: { tracks: PublishedTracks, status: MediaStatus, traceparent: Traceparent },
  PostedChat: { text: ChatText, traceparent: Traceparent },
  Spoke: { traceparent: Traceparent }
})
export type ClientMessage = typeof ClientMessage.Type
export const ClientMessageJson = Schema.fromJsonString(ClientMessage)

// Messages from a room to each browser in it.
export const ServerMessage = Schema.TaggedUnion({
  Welcomed: {
    selfId: Schema.String,
    resumeToken: Schema.String,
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

// A tab sends its WebSocket subprotocols in the Sec-WebSocket-Protocol
// header. A tab that reconnects also sends its participant id and resume
// token there, so they do not show in request URLs and logs.
export const socketProtocol = "effect-cloudflare-realtime"

// A browser can't set headers on a WebSocket request, so a tab sends the
// trace context of its socket in this query parameter, in the W3C
// `traceparent` format.
export const traceparentParam = "traceparent"

export interface Resume {
  readonly participantId: string
  readonly token: string
}

const resumePrefix = "resume."

export const resumeProtocol = (resume: Resume) => `${resumePrefix}${resume.participantId}.${resume.token}`

export const parseResumeProtocol = (header: string | null): Resume | null => {
  const value = header?.split(",").map((part) => part.trim()).find((part) => part.startsWith(resumePrefix))
  const [participantId, token, ...rest] = value?.slice(resumePrefix.length).split(".") ?? []
  return participantId && token && rest.length === 0 ? { participantId, token } : null
}

// The text a client sends to show that it is still there. The room answers
// it without waking from hibernation, and records when it last answered.
export const heartbeatRequest = "ping"
export const heartbeatResponse = "pong"
export const heartbeatIntervalMillis = 10_000

export const speechReportIntervalMillis = 2_000

// Close codes. A tab that leaves, or whose page closes, closes with 1000, and
// the room removes the participant at once. Any other close keeps the
// participant for a reconnect. That includes 1001, which a proxy or a server
// that restarts can also send.
export const closeCodes = {
  left: 1000,
  abnormal: 1006,
  replaced: 4000,
  removed: 4001,
  heartbeatTimedOut: 4002
} as const
