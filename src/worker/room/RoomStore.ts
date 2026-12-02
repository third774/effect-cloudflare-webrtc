import { closeCodes, ServerMessage } from "#domain/Protocol"
import { Clock, Effect, Semaphore } from "effect"
import {
  departedRetentionMillis,
  participants,
  participantsChanged,
  presenceTimeoutMillis,
  reduce,
  type RoomAction,
  type RoomModel
} from "./RoomModel.ts"
import type { RoomSockets, RoomStorage } from "./RoomServices.ts"

// How often the room checks who is still there while it has participants.
export const presenceCheckIntervalMillis = 10_000

// The due time of the next presence check after `now`. Due times are whole
// intervals, so two checks that are scheduled at about the same time get
// the same due time, and the mailbox keeps only one of them.
export const nextPresenceCheckAt = (now: number): number =>
  Math.ceil((now + presenceCheckIntervalMillis) / presenceCheckIntervalMillis) * presenceCheckIntervalMillis

// What a transaction can do while it holds the store.
export interface RoomTransaction {
  readonly model: Effect.Effect<RoomModel>
  readonly dispatch: (action: RoomAction) => Effect.Effect<RoomModel>
}

// The room's one store. `dispatch` is the only way to change the model:
// it runs the action through `reduce`, saves what changed, tells the tabs,
// closes the sockets that no longer belong to a participant and keeps a
// presence check scheduled. While the room has members or sockets, a check
// is due every interval. An empty room that remembers departed participants
// keeps one check for when they expire, so that it forgets them and
// shrinks its mailbox.
//
// One transaction runs at a time. A handler that reads the model or the
// sockets to choose an action does both in one `transaction`, so no other
// message changes the room between the read and the action.
export interface RoomStore {
  readonly model: Effect.Effect<RoomModel>
  readonly transaction: <A, E, R>(body: (room: RoomTransaction) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly dispatch: (action: RoomAction) => Effect.Effect<RoomModel>
  // Tells the store that the check due at `dueAt` runs now. The next
  // dispatch then schedules the next check, unless the store already
  // scheduled a later one. After a restart, a check from before the restart
  // and a check from the new start can both be due. Only the later one keeps
  // the schedule going, so the room never runs two schedules.
  readonly presenceCheckRuns: (dueAt: number) => Effect.Effect<void>
}

export interface RoomStoreOptions {
  readonly sockets: RoomSockets
  readonly storage: RoomStorage
  // Sends the room a presence check that is due at `dueAt`.
  readonly schedulePresenceCheck: (dueAt: number) => Effect.Effect<void, unknown>
}

export const makeRoomStore = (options: RoomStoreOptions): Effect.Effect<RoomStore> =>
  Effect.gen(function*() {
    const { schedulePresenceCheck, sockets, storage } = options
    let model = yield* storage.load
    // The due time of the next check that this store sent.
    let scheduledCheckAt: number | null = null
    const oneAtATime = yield* Semaphore.make(1)

    // Closes each socket that no longer belongs to a participant, even when
    // this action changed nothing. A socket that the room has not let in
    // yet has no participant and is left alone.
    const publish = (previous: RoomModel, next: RoomModel) =>
      Effect.gen(function*() {
        const recipients: Array<string> = []
        for (const { connectionId, participantId } of yield* sockets.open) {
          if (participantId === null) continue
          const member = next.members[participantId]
          if (member === undefined) {
            yield* sockets.close(connectionId, closeCodes.removed, "Removed from the room")
          } else if (member.connectionId !== connectionId) {
            yield* sockets.close(connectionId, closeCodes.replaced, "Replaced by a new connection")
          } else {
            recipients.push(connectionId)
          }
        }
        const messages: Array<ServerMessage> = []
        if (participantsChanged(previous, next)) {
          messages.push(ServerMessage.cases.ChangedParticipants.make({ participants: participants(next) }))
        }
        if (previous.chat !== next.chat) {
          const known = new Set(previous.chat.map((entry) => entry.message.id))
          for (const { message } of next.chat) {
            if (!known.has(message.id)) messages.push(ServerMessage.cases.PostedChat.make({ message }))
          }
        }
        for (const message of messages) {
          yield* Effect.forEach(recipients, (connectionId) => sockets.send(connectionId, message), { discard: true })
        }
      })

    const wantedCheckAt = (now: number, hasSockets: boolean): number | null => {
      if (Object.keys(model.members).length > 0 || hasSockets) return nextPresenceCheckAt(now)
      const lastLeftAt = Object.values(model.departed).reduce<number | null>(
        (latest, leftAt) => latest === null || leftAt > latest ? leftAt : latest,
        null
      )
      return lastLeftAt === null ? null : nextPresenceCheckAt(lastLeftAt + departedRetentionMillis)
    }

    // A tell to the room ends only when the room has handled it, so the
    // send runs in its own fiber. A handler that waited for it would wait
    // for itself. When the send fails, the next dispatch sends the check
    // again. A check that is long overdue counts as lost.
    const scheduleCheck = Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      if (scheduledCheckAt !== null && now > scheduledCheckAt + presenceTimeoutMillis) scheduledCheckAt = null
      const dueAt = wantedCheckAt(now, (yield* sockets.open).length > 0)
      if (dueAt === null || (scheduledCheckAt !== null && scheduledCheckAt <= dueAt)) return
      scheduledCheckAt = dueAt
      yield* Effect.forkDetach(
        schedulePresenceCheck(dueAt).pipe(
          Effect.catch((error) =>
            Effect.andThen(
              Effect.sync(() => {
                if (scheduledCheckAt === dueAt) scheduledCheckAt = null
              }),
              Effect.logError("Could not schedule a presence check", error)
            )
          )
        )
      )
    })

    // The model in memory changes only after the save succeeds, so it
    // always matches storage.
    const dispatchHeld = (action: RoomAction) =>
      Effect.gen(function*() {
        const previous = model
        const next = reduce(previous, action)
        if (next !== previous) {
          yield* storage.save(previous, next)
          model = next
        }
        yield* publish(previous, next)
        yield* scheduleCheck
        return next
      })

    const held: RoomTransaction = {
      model: Effect.sync(() => model),
      dispatch: dispatchHeld
    }

    const transaction = <A, E, R>(body: (room: RoomTransaction) => Effect.Effect<A, E, R>) =>
      oneAtATime.withPermits(1)(body(held))

    return {
      model: held.model,
      transaction,
      dispatch: (action) => transaction((room) => room.dispatch(action)),
      presenceCheckRuns: (dueAt) =>
        Effect.sync(() => {
          if (scheduledCheckAt === null || scheduledCheckAt <= dueAt) scheduledCheckAt = null
        })
    }
  })
