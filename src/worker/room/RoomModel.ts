import {
  ChatMessage,
  ChatText,
  DisplayName,
  initialMediaStatus,
  MediaStatus,
  noPublishedTracks,
  Participant,
  PublishedTracks
} from "#domain/Protocol"
import { Schema } from "effect"

// How long the room keeps a participant that it has not heard from. The
// room hears from a tab when the tab sends a message or a heartbeat.
export const presenceTimeoutMillis = 30_000

export const chatHistoryLimit = 200

// A participant as the room keeps it. Only `participant` goes to the tabs.
// The token lets the participant's tab take it back after a reconnect.
// `lastSeenAt` changes on each heartbeat, so storage writes it only together
// with a change to the participant.
export const Member = Schema.Struct({
  participant: Participant,
  resumeToken: Schema.String,
  lastSeenAt: Schema.Number
})
export type Member = typeof Member.Type

// All of a room's state. The room's store keeps it in memory, saves each
// change to SQLite and loads it again when the object starts.
export const RoomModel = Schema.Struct({
  members: Schema.Record(Schema.String, Member),
  chat: Schema.Array(ChatMessage)
})
export type RoomModel = typeof RoomModel.Type

export const emptyRoom: RoomModel = { members: {}, chat: [] }

// Everything that can change a room. Tabs cause the first group through
// their sockets. The object causes `Disconnected` when a socket closes,
// `Started` when it starts and `CheckedPresence` on its alarm. Each action
// carries its own time, so `reduce` stays pure.
export const RoomAction = Schema.TaggedUnion({
  Joined: { participantId: Schema.String, name: DisplayName, resumeToken: Schema.String, at: Schema.Number },
  Reconnected: { participantId: Schema.String, at: Schema.Number },
  Announced: { participantId: Schema.String, tracks: PublishedTracks, status: MediaStatus, at: Schema.Number },
  PostedChat: { participantId: Schema.String, messageId: Schema.String, text: ChatText, at: Schema.Number },
  Left: { participantId: Schema.String },
  Disconnected: { participantId: Schema.String, at: Schema.Number },
  // `seen` has the time that the room last heard from each participant
  // that has an open socket.
  CheckedPresence: { at: Schema.Number, seen: Schema.Record(Schema.String, Schema.Number) },
  Started: { at: Schema.Number, seen: Schema.Record(Schema.String, Schema.Number) }
})
export type RoomAction = typeof RoomAction.Type

const seenAt = (member: Member, at: number): Member =>
  at > member.lastSeenAt ? { ...member, lastSeenAt: at } : member

const withConnected = (member: Member, connected: boolean): Member =>
  member.participant.connected === connected
    ? member
    : { ...member, participant: { ...member.participant, connected } }

// Applies `f` to one member. The model stays the same object when the member
// is missing or `f` returns it unchanged, so the store can see that nothing
// changed.
const updateMember = (model: RoomModel, participantId: string, f: (member: Member) => Member): RoomModel => {
  const member = model.members[participantId]
  if (member === undefined) return model
  const next = f(member)
  return next === member ? model : { ...model, members: { ...model.members, [participantId]: next } }
}

const removeMember = (model: RoomModel, participantId: string): RoomModel => {
  if (model.members[participantId] === undefined) return model
  const { [participantId]: _removed, ...members } = model.members
  return { ...model, members }
}

const checkPresence = (model: RoomModel, at: number, seen: Readonly<Record<string, number>>): RoomModel =>
  Object.keys(model.members).reduce((current, participantId) => {
    const checked = updateMember(current, participantId, (member) => {
      const socketSeenAt = seen[participantId]
      return socketSeenAt === undefined
        ? withConnected(member, false)
        : seenAt(withConnected(member, true), socketSeenAt)
    })
    const member = checked.members[participantId]
    return member !== undefined && at - member.lastSeenAt > presenceTimeoutMillis
      ? removeMember(checked, participantId)
      : checked
  }, model)

export const reduce = (model: RoomModel, action: RoomAction): RoomModel =>
  RoomAction.match(action, {
    Joined: ({ at, name, participantId, resumeToken }) =>
      model.members[participantId] !== undefined ? model : {
        ...model,
        members: {
          ...model.members,
          [participantId]: {
            participant: {
              id: participantId,
              name,
              joinedAt: at,
              connected: true,
              tracks: noPublishedTracks,
              status: initialMediaStatus
            },
            resumeToken,
            lastSeenAt: at
          }
        }
      },
    Reconnected: ({ at, participantId }) =>
      updateMember(model, participantId, (member) => seenAt(withConnected(member, true), at)),
    Announced: ({ at, participantId, status, tracks }) =>
      updateMember(model, participantId, (member) =>
        seenAt({ ...member, participant: { ...member.participant, connected: true, tracks, status } }, at)),
    PostedChat: ({ at, messageId, participantId, text }) => {
      const author = model.members[participantId]
      if (author === undefined) return model
      const message: ChatMessage = {
        id: messageId,
        authorId: participantId,
        authorName: author.participant.name,
        text,
        sentAt: at
      }
      return updateMember(
        { ...model, chat: [...model.chat, message].slice(-chatHistoryLimit) },
        participantId,
        (member) => seenAt(withConnected(member, true), at)
      )
    },
    Left: ({ participantId }) => removeMember(model, participantId),
    Disconnected: ({ at, participantId }) =>
      updateMember(model, participantId, (member) => seenAt(withConnected(member, false), at)),
    CheckedPresence: ({ at, seen }) => checkPresence(model, at, seen),
    // A member that was connected and has no socket now lost it because the
    // object stopped, for example for a deploy. Its stored `lastSeenAt` can
    // be old, so its timeout starts now. A member that was already
    // disconnected keeps the time that it disconnected.
    Started: ({ at, seen }) =>
      checkPresence(
        Object.keys(model.members).reduce((current, participantId) =>
          seen[participantId] === undefined
            ? updateMember(current, participantId, (member) =>
              member.participant.connected ? seenAt(member, at) : member)
            : current, model),
        at,
        seen
      )
  })

export const participants = (model: RoomModel): ReadonlyArray<Participant> =>
  Object.values(model.members)
    .map((member) => member.participant)
    .sort((a, b) => a.joinedAt - b.joinedAt)

// Whether the tabs see a different participant list. A change to
// `lastSeenAt` alone does not count.
export const participantsChanged = (previous: RoomModel, next: RoomModel): boolean => {
  if (previous.members === next.members) return false
  const previousIds = Object.keys(previous.members)
  if (previousIds.length !== Object.keys(next.members).length) return true
  return previousIds.some((id) => previous.members[id]?.participant !== next.members[id]?.participant)
}

export const canResume = (model: RoomModel, participantId: string, resumeToken: string): boolean =>
  model.members[participantId]?.resumeToken === resumeToken
