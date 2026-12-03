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

// How long the room remembers a participant that left, so that an old
// `Joined` that runs again does not bring it back.
export const departedRetentionMillis = 24 * 60 * 60 * 1000

// A participant's speech changes its `lastActiveAt` at most once in this
// time, so a tab that reports too often does not make the room tell all
// tabs each time.
export const speechResolutionMillis = 1_000

// A participant as the room keeps it. Only `participant` goes to the tabs.
//
// - `resumeToken` lets the participant's tab take it back after a reconnect.
// - `connectionId` names the socket that the participant uses now. Actions
//   from an older socket of the participant change nothing.
// - `lastSeq` is the sequence number of the newest action that changed the
//   participant. An action with a lower number arrived earlier, so it
//   changes nothing when it runs again after a restart.
// - `connectSeq` is the sequence number of the newest join or reconnect.
//   It is kept apart from `lastSeq`, so that a late event from an old
//   socket can't stop a newer reconnect.
// - `lastSeenAt` changes on each heartbeat, so storage writes it only
//   together with another change.
export const Member = Schema.Struct({
  participant: Participant,
  resumeToken: Schema.String,
  connectionId: Schema.String,
  lastSeq: Schema.Number,
  connectSeq: Schema.Number,
  lastSeenAt: Schema.Number
})
export type Member = typeof Member.Type

// A chat message and the sequence number of the action that posted it. The
// number keeps the messages in the order that the room received them.
export const ChatEntry = Schema.Struct({
  seq: Schema.Number,
  message: ChatMessage
})
export type ChatEntry = typeof ChatEntry.Type

// All of a room's state. The room's store keeps it in memory, saves each
// change to SQLite and loads it again when the object starts. `departed`
// has the time that each participant that left the room left it.
export const RoomModel = Schema.Struct({
  members: Schema.Record(Schema.String, Member),
  departed: Schema.Record(Schema.String, Schema.Number),
  chat: Schema.Array(ChatEntry)
})
export type RoomModel = typeof RoomModel.Type

export const emptyRoom: RoomModel = { members: {}, departed: {}, chat: [] }

// Everything that can change a room. Each action is the result of one
// entity message. The tabs cause the first group through their sockets. The
// room causes `CheckedPresence` on its timer and `Started` each time it
// loads.
//
// The room numbers the actions of the first group in the order that their
// events arrive. An action carries its own time, so `reduce` stays pure.
export const RoomAction = Schema.TaggedUnion({
  Joined: {
    seq: Schema.Number,
    participantId: Schema.String,
    connectionId: Schema.String,
    name: DisplayName,
    resumeToken: Schema.String,
    at: Schema.Number
  },
  Reconnected: { seq: Schema.Number, participantId: Schema.String, connectionId: Schema.String, at: Schema.Number },
  Announced: {
    seq: Schema.Number,
    participantId: Schema.String,
    connectionId: Schema.String,
    tracks: PublishedTracks,
    status: MediaStatus,
    at: Schema.Number
  },
  PostedChat: {
    seq: Schema.Number,
    participantId: Schema.String,
    connectionId: Schema.String,
    messageId: Schema.String,
    text: ChatText,
    at: Schema.Number
  },
  Spoke: { seq: Schema.Number, participantId: Schema.String, connectionId: Schema.String, at: Schema.Number },
  Left: { seq: Schema.Number, participantId: Schema.String, connectionId: Schema.String, at: Schema.Number },
  Disconnected: { seq: Schema.Number, participantId: Schema.String, connectionId: Schema.String, at: Schema.Number },
  // `seen` has, for each open socket, the time that the room last heard
  // from it, by connection id.
  CheckedPresence: { at: Schema.Number, seen: Schema.Record(Schema.String, Schema.Number) },
  Started: { at: Schema.Number, seen: Schema.Record(Schema.String, Schema.Number) }
})
export type RoomAction = typeof RoomAction.Type

const seenAt = (member: Member, at: number): Member =>
  at > member.lastSeenAt ? { ...member, lastSeenAt: at } : member

const activeAt = (participant: Participant, at: number): Participant =>
  participant.lastActiveAt !== null && participant.lastActiveAt >= at ? participant : { ...participant, lastActiveAt: at }

const withConnected = (member: Member, connected: boolean): Member =>
  member.participant.connected === connected
    ? member
    : { ...member, participant: { ...member.participant, connected } }

// Whether an action from `connectionId` is newer than all that changed the
// member until now.
const isCurrent = (member: Member, connectionId: string, seq: number): boolean =>
  member.connectionId === connectionId && seq > member.lastSeq

// Applies `f` to one member. The model stays the same object when the member
// is missing or `f` returns it unchanged, so the store can see that nothing
// changed.
const updateMember = (model: RoomModel, participantId: string, f: (member: Member) => Member): RoomModel => {
  const member = model.members[participantId]
  if (member === undefined) return model
  const next = f(member)
  return next === member ? model : { ...model, members: { ...model.members, [participantId]: next } }
}

// Like `updateMember`, but only for an action that is current for the
// member. The member then records the action's number.
const updateCurrent = (
  model: RoomModel,
  action: { readonly participantId: string; readonly connectionId: string; readonly seq: number },
  f: (member: Member) => Member
): RoomModel =>
  updateMember(model, action.participantId, (member) =>
    isCurrent(member, action.connectionId, action.seq) ? { ...f(member), lastSeq: action.seq } : member)

const removeMember = (model: RoomModel, participantId: string, at: number): RoomModel => {
  if (model.members[participantId] === undefined) return model
  const { [participantId]: _removed, ...members } = model.members
  return { ...model, members, departed: { ...model.departed, [participantId]: at } }
}

const forgetDeparted = (model: RoomModel, at: number): RoomModel => {
  const expired = Object.entries(model.departed).filter(([, leftAt]) => at - leftAt > departedRetentionMillis)
  if (expired.length === 0) return model
  const departed = { ...model.departed }
  for (const [participantId] of expired) delete departed[participantId]
  return { ...model, departed }
}

const addChat = (chat: ReadonlyArray<ChatEntry>, entry: ChatEntry): ReadonlyArray<ChatEntry> => {
  const index = chat.findIndex((existing) => existing.seq > entry.seq)
  const next = index === -1 ? [...chat, entry] : [...chat.slice(0, index), entry, ...chat.slice(index)]
  return next.slice(-chatHistoryLimit)
}

const checkPresence = (model: RoomModel, at: number, seen: Readonly<Record<string, number>>): RoomModel =>
  forgetDeparted(
    Object.keys(model.members).reduce((current, participantId) => {
      const checked = updateMember(current, participantId, (member) => {
        const socketSeenAt = seen[member.connectionId]
        return socketSeenAt === undefined
          ? withConnected(member, false)
          : seenAt(withConnected(member, true), socketSeenAt)
      })
      const member = checked.members[participantId]
      return member !== undefined && at - member.lastSeenAt > presenceTimeoutMillis
        ? removeMember(checked, participantId, at)
        : checked
    }, model),
    at
  )

export const reduce = (model: RoomModel, action: RoomAction): RoomModel =>
  RoomAction.match(action, {
    Joined: ({ at, connectionId, name, participantId, resumeToken, seq }) =>
      model.members[participantId] !== undefined || model.departed[participantId] !== undefined ? model : {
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
              status: initialMediaStatus,
              lastActiveAt: null
            },
            resumeToken,
            connectionId,
            lastSeq: seq,
            connectSeq: seq,
            lastSeenAt: at
          }
        }
      },
    // A reconnect moves the member to a new socket, so it only needs to be
    // newer than the member's last join or reconnect. Events from the old
    // socket that ran first can't stop it.
    Reconnected: ({ at, connectionId, participantId, seq }) =>
      updateMember(model, participantId, (member) =>
        seq > member.connectSeq
          ? seenAt({
            ...withConnected(member, true),
            connectionId,
            connectSeq: seq,
            lastSeq: Math.max(member.lastSeq, seq)
          }, at)
          : member),
    // A hand that goes up is an activity.
    Announced: (action) =>
      updateCurrent(model, action, (member) => {
        const participant = { ...member.participant, connected: true, tracks: action.tracks, status: action.status }
        const raisedHand = action.status.handRaised && !member.participant.status.handRaised
        return seenAt({ ...member, participant: raisedHand ? activeAt(participant, action.at) : participant }, action.at)
      }),
    // Speech counts only while the participant's microphone is on, so a tab
    // that reports it while muted changes nothing. Speech in the same
    // `speechResolutionMillis` as the last activity changes nothing either.
    Spoke: (action) => {
      const member = model.members[action.participantId]
      if (member === undefined || !isCurrent(member, action.connectionId, action.seq)) return model
      const { lastActiveAt, status } = member.participant
      if (!status.audioEnabled || (lastActiveAt !== null && action.at - lastActiveAt < speechResolutionMillis)) {
        return model
      }
      return updateCurrent(model, action, (current) =>
        seenAt({ ...withConnected(current, true), participant: activeAt(current.participant, action.at) }, action.at))
    },
    // A message is kept even when it is not current for its author, for
    // example when it runs again after a restart. Only its id makes it
    // unique.
    PostedChat: (action) => {
      const author = model.members[action.participantId]
      if (author === undefined || model.chat.some((entry) => entry.message.id === action.messageId)) return model
      const message: ChatMessage = {
        id: action.messageId,
        authorId: action.participantId,
        authorName: author.participant.name,
        text: action.text,
        sentAt: action.at
      }
      return updateCurrent(
        { ...model, chat: addChat(model.chat, { seq: action.seq, message }) },
        action,
        (member) => seenAt(withConnected(member, true), action.at)
      )
    },
    Left: (action) => {
      const member = model.members[action.participantId]
      return member !== undefined && isCurrent(member, action.connectionId, action.seq)
        ? removeMember(model, action.participantId, action.at)
        : model
    },
    Disconnected: (action) =>
      updateCurrent(model, action, (member) => seenAt(withConnected(member, false), action.at)),
    CheckedPresence: ({ at, seen }) => checkPresence(model, at, seen),
    // A member that was connected and has no socket now lost it because the
    // object stopped, for example for a deploy. Its stored `lastSeenAt` can
    // be old, so its timeout starts now. A member that was already
    // disconnected keeps the time that it disconnected.
    Started: ({ at, seen }) =>
      checkPresence(
        Object.keys(model.members).reduce((current, participantId) =>
          updateMember(current, participantId, (member) =>
            seen[member.connectionId] === undefined && member.participant.connected ? seenAt(member, at) : member), model),
        at,
        seen
      )
  })

export const participants = (model: RoomModel): ReadonlyArray<Participant> =>
  Object.values(model.members)
    .map((member) => member.participant)
    .sort((a, b) => a.joinedAt - b.joinedAt)

export const chatMessages = (model: RoomModel): ReadonlyArray<ChatMessage> => model.chat.map((entry) => entry.message)

// Whether the tabs see a different participant list. A change to
// `lastSeenAt`, `lastSeq` or `connectionId` alone does not count.
export const participantsChanged = (previous: RoomModel, next: RoomModel): boolean => {
  if (previous.members === next.members) return false
  const previousIds = Object.keys(previous.members)
  if (previousIds.length !== Object.keys(next.members).length) return true
  return previousIds.some((id) => previous.members[id]?.participant !== next.members[id]?.participant)
}

export const canResume = (model: RoomModel, participantId: string, resumeToken: string): boolean =>
  model.members[participantId]?.resumeToken === resumeToken
