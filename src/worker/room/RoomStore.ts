import { closeCodes, ServerMessage } from "#domain/Protocol"
import { Clock, Context, Effect, Layer, Semaphore } from "effect"
import { participants, participantsChanged, reduce, type RoomAction, type RoomModel } from "./RoomModel.ts"
import { RoomContext, RoomStorage, Sockets } from "./RoomServices.ts"

// How often the room checks who is still there while it has participants.
export const presenceCheckIntervalMillis = 10_000

// What a transaction can do while it holds the store.
export interface RoomTransaction {
  readonly model: Effect.Effect<RoomModel>
  readonly dispatch: (action: RoomAction) => Effect.Effect<RoomModel>
}

// The room's one store. `dispatch` is the only way to change the model:
// it runs the action through `reduce`, saves what changed, tells the tabs,
// closes the sockets of participants that are no longer in the room and
// keeps the presence alarm set.
//
// One transaction runs at a time. A program that reads the model or the
// sockets to choose an action does both in one `transaction`, so no other
// event changes the room between the read and the action.
export class RoomStore extends Context.Service<RoomStore, {
  readonly model: Effect.Effect<RoomModel>
  readonly transaction: <A, E, R>(body: (room: RoomTransaction) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly dispatch: (action: RoomAction) => Effect.Effect<RoomModel>
  // The object's alarm calls this before it checks presence, because the
  // alarm that is running is no longer scheduled.
  readonly alarmFired: Effect.Effect<void>
}>()("room/RoomStore") {
  static readonly layer = Layer.effect(
    RoomStore,
    Effect.gen(function*() {
      const { storage } = yield* RoomContext
      const roomStorage = yield* RoomStorage
      const sockets = yield* Sockets

      let model = yield* roomStorage.load
      let alarmScheduled = (yield* Effect.promise(() => storage.getAlarm())) !== null
      const oneAtATime = yield* Semaphore.make(1)

      // Closes each socket whose participant is gone, even when this action
      // changed nothing, so that no socket stays open without a participant.
      const publish = (previous: RoomModel, next: RoomModel) =>
        Effect.gen(function*() {
          const recipients: Array<WebSocket> = []
          for (const entry of yield* sockets.open) {
            if (next.members[entry.attachment.participantId] === undefined) {
              yield* sockets.close(entry.socket, closeCodes.removed, "Removed from the room")
            } else {
              recipients.push(entry.socket)
            }
          }
          const messages: Array<ServerMessage> = []
          if (participantsChanged(previous, next)) {
            messages.push(ServerMessage.cases.ChangedParticipants.make({ participants: participants(next) }))
          }
          if (previous.chat !== next.chat) {
            const known = new Set(previous.chat.map((message) => message.id))
            for (const message of next.chat) {
              if (!known.has(message.id)) messages.push(ServerMessage.cases.PostedChat.make({ message }))
            }
          }
          for (const message of messages) {
            yield* Effect.forEach(recipients, (socket) => sockets.send(socket, message), { discard: true })
          }
        })

      const scheduleCheck = Effect.gen(function*() {
        if (alarmScheduled || Object.keys(model.members).length === 0) return
        const at = (yield* Clock.currentTimeMillis) + presenceCheckIntervalMillis
        yield* Effect.promise(() => storage.setAlarm(at))
        alarmScheduled = true
      })

      // The model in memory changes only after the save succeeds, so it
      // always matches storage.
      const dispatchHeld = (action: RoomAction) =>
        Effect.gen(function*() {
          const previous = model
          const next = reduce(previous, action)
          if (next !== previous) {
            yield* roomStorage.save(previous, next)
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

      return RoomStore.of({
        model: held.model,
        transaction,
        dispatch: (action) => transaction((room) => room.dispatch(action)),
        alarmFired: Effect.sync(() => {
          alarmScheduled = false
        })
      })
    })
  )
}

export const RoomLive = RoomStore.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Sockets.layer, RoomStorage.layer))
)
