import { closeCodes, ServerMessage } from "#domain/Protocol"
import { Clock, Context, Data, Effect, Layer } from "effect"
import { Entity } from "effect/cluster"
import { CheckPresencePayload, ConnectionClosed, Room } from "./RoomEntity.ts"
import { canResume, chatMessages, participants, presenceTimeoutMillis, RoomAction } from "./RoomModel.ts"
import type { RoomSockets, RoomStorage } from "./RoomServices.ts"
import { makeRoomStore, type RoomStore } from "./RoomStore.ts"

// How many finished messages the room keeps in its mailbox to drop
// duplicates.
export const mailboxRetention = 1_000

// What one running instance of a room's Durable Object gives its handlers.
export interface RoomResources {
  readonly sockets: RoomSockets
  readonly storage: RoomStorage
}

// Gives a room's handlers the resources of the Durable Object instance that
// hosts the room.
export class RoomHosts extends Context.Service<RoomHosts, {
  readonly resources: (roomId: string) => Effect.Effect<RoomResources>
}>()("room/RoomHosts") {}

export class PresenceCheckNotScheduled extends Data.TaggedError("PresenceCheckNotScheduled")<{
  readonly cause: unknown
}> {}

// Sends a room a presence check that runs at `dueAt`. The room sends it to
// itself.
export class PresenceChecks extends Context.Service<PresenceChecks, {
  readonly schedule: (roomId: string, dueAt: number) => Effect.Effect<void, PresenceCheckNotScheduled>
}>()("room/PresenceChecks") {
  static readonly layer = Layer.effect(
    PresenceChecks,
    Effect.gen(function*() {
      const client = yield* Room.client
      return PresenceChecks.of({
        schedule: (roomId, dueAt) =>
          client(roomId).CheckPresence(new CheckPresencePayload({ dueAt }), { discard: true }).pipe(
            Effect.mapError((cause) => new PresenceCheckNotScheduled({ cause }))
          )
      })
    })
  )
}

type PresenceAction = typeof RoomAction.cases.CheckedPresence | typeof RoomAction.cases.Started

const presence = (store: RoomStore, sockets: RoomSockets, action: PresenceAction) =>
  store.transaction((room) =>
    Effect.gen(function*() {
      const seen = yield* sockets.seen
      const at = yield* Clock.currentTimeMillis
      yield* room.dispatch(action.make({ at, seen }))
      return at
    })
  )

// One store per object instance. The cluster builds the handlers again
// after a handler defect, while older handlers can still run. They all
// share this store, so the room never has two models in memory.
const stores = new WeakMap<RoomResources, RoomStore>()

// The room's handlers. The first build in an object instance loads the
// model from storage and matches it to the sockets that are still open,
// before the room handles any message. Each handler turns its message into
// an action for the store.
export const RoomHandlers = Room.toLayer(Effect.gen(function*() {
  const roomId = (yield* Entity.CurrentAddress).entityId
  const resources = yield* Effect.flatMap(RoomHosts, (hosts) => hosts.resources(roomId))
  const { sockets, storage } = resources
  const checks = yield* PresenceChecks
  const store = yield* Effect.suspend(() => {
    const existing = stores.get(resources)
    if (existing !== undefined) return Effect.succeed(existing)
    return Effect.gen(function*() {
      const created = yield* makeRoomStore({
        sockets,
        storage,
        schedulePresenceCheck: (dueAt) => checks.schedule(roomId, dueAt)
      })
      stores.set(resources, created)
      yield* presence(created, sockets, RoomAction.cases.Started)
      return created
    })
  })

  return Room.of({
    // A message that runs again after a restart finds no open socket, so it
    // changes nothing. The socket gets its participant only after the
    // dispatch, so its first message is `Welcomed`.
    Connect: ({ payload }) =>
      store.transaction((room) =>
        Effect.gen(function*() {
          const { connectionId, newParticipant, resume, seq, at } = payload
          const open = yield* sockets.open
          if (!open.some((socket) => socket.connectionId === connectionId)) {
            return yield* new ConnectionClosed({ connectionId })
          }
          const resumed = resume !== null && canResume(yield* room.model, resume.participantId, resume.token)
          const session = resumed
            ? { participantId: resume.participantId, resumeToken: resume.token }
            : newParticipant
          const { participantId } = session
          const model = yield* room.dispatch(
            resumed
              ? RoomAction.cases.Reconnected.make({ seq, participantId, connectionId, at })
              : RoomAction.cases.Joined.make({ ...session, seq, connectionId, name: payload.name, at })
          )
          if (model.members[participantId]?.connectionId !== connectionId) {
            yield* sockets.close(connectionId, closeCodes.removed, "Could not join the room")
            return yield* new ConnectionClosed({ connectionId })
          }
          // The socket closed while the room let it in. Its close found no
          // participant, so the presence check marks the member as
          // disconnected now.
          if (!(yield* sockets.attach(connectionId, participantId))) {
            yield* room.dispatch(RoomAction.cases.CheckedPresence.make({ at, seen: yield* sockets.seen }))
            return yield* new ConnectionClosed({ connectionId })
          }
          yield* sockets.send(
            connectionId,
            ServerMessage.cases.Welcomed.make({
              selfId: participantId,
              resumeToken: session.resumeToken,
              participants: participants(model),
              chat: chatMessages(model)
            })
          )
          yield* Effect.logInfo(resumed ? "Participant reconnected" : "Participant joined", { id: participantId })
          return { participantId, resumed }
        })
      ),
    Announce: ({ payload }) => Effect.asVoid(store.dispatch(RoomAction.cases.Announced.make(payload))),
    PostChat: ({ payload }) => Effect.asVoid(store.dispatch(RoomAction.cases.PostedChat.make(payload))),
    ReportSpeech: ({ payload }) => Effect.asVoid(store.dispatch(RoomAction.cases.Spoke.make(payload))),
    // A closed socket ends the participant only when the tab left on
    // purpose. After any other close, the participant waits for its tab to
    // reconnect, and the presence check removes it if the tab does not come
    // back.
    Close: ({ payload }) =>
      Effect.gen(function*() {
        const { code, ...action } = payload
        if (code === closeCodes.left) {
          yield* store.dispatch(RoomAction.cases.Left.make(action))
          yield* Effect.logInfo("Participant left", { id: action.participantId })
        } else {
          yield* store.dispatch(RoomAction.cases.Disconnected.make(action))
          yield* Effect.logInfo("Participant disconnected", { id: action.participantId, code })
        }
      }),
    // Removes the participants that timed out, and closes sockets that the
    // room never let in, for example because the object stopped while they
    // connected.
    CheckPresence: ({ payload }) =>
      Effect.gen(function*() {
        yield* store.presenceCheckRuns(payload.dueAt)
        const at = yield* presence(store, sockets, RoomAction.cases.CheckedPresence)
        for (const socket of yield* sockets.open) {
          if (socket.participantId === null && at - socket.connectedAt > presenceTimeoutMillis) {
            yield* sockets.close(socket.connectionId, closeCodes.removed, "The room did not let the socket in")
          }
        }
        yield* storage.pruneMailbox(mailboxRetention)
      }),
    Summary: () => Effect.map(store.model, (model) => participants(model).map(({ id, name }) => ({ id, name })))
  })
}))
