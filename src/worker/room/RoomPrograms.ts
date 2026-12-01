import {
  ClientMessage,
  ClientMessageJson,
  closeCodes,
  DisplayName,
  parseResumeProtocol,
  ServerMessage,
  socketProtocol
} from "#domain/Protocol"
import { Clock, Effect, Option, Schema } from "effect"
import { canResume, participants, RoomAction } from "./RoomModel.ts"
import { Sockets } from "./RoomServices.ts"
import { RoomStore } from "./RoomStore.ts"

const decodeName = Schema.decodeUnknownEffect(DisplayName)
const decodeClientMessage = Schema.decodeUnknownEffect(ClientMessageJson)

// Upgrades a request to a WebSocket. A tab that sends the id and token of a
// participant that is still in the room takes that participant back. Any
// other tab joins as a new participant.
export const connect = (request: Request) =>
  Effect.gen(function*() {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 })
    }
    const name = yield* decodeName(new URL(request.url).searchParams.get("name")?.trim()).pipe(Effect.option)
    if (Option.isNone(name)) {
      return new Response("A name of 1 to 40 characters is required", { status: 400 })
    }

    const protocolHeader = request.headers.get("Sec-WebSocket-Protocol")
    const resume = parseResumeProtocol(protocolHeader)
    const store = yield* RoomStore
    const sockets = yield* Sockets
    const { 0: client, 1: server } = new WebSocketPair()

    const session = yield* store.transaction((room) =>
      Effect.gen(function*() {
        const at = yield* Clock.currentTimeMillis
        const model = yield* room.model
        const session = resume !== null && canResume(model, resume.participantId, resume.token)
          ? { participantId: resume.participantId, resumeToken: resume.token, resumed: true }
          : { participantId: crypto.randomUUID(), resumeToken: crypto.randomUUID(), resumed: false }

        if (session.resumed) {
          for (const { attachment, socket } of yield* sockets.open) {
            if (attachment.participantId === session.participantId) {
              yield* sockets.close(socket, closeCodes.replaced, "Replaced by a new connection")
            }
          }
          yield* room.dispatch(RoomAction.cases.Reconnected.make({ participantId: session.participantId, at }))
        } else {
          yield* room.dispatch(RoomAction.cases.Joined.make({
            participantId: session.participantId,
            name: name.value,
            resumeToken: session.resumeToken,
            at
          }))
        }

        // The new socket opens after the dispatch, so its first message is
        // `Welcomed`.
        yield* sockets.accept(server, { participantId: session.participantId, connectedAt: at })
        const current = yield* room.model
        yield* sockets.send(
          server,
          ServerMessage.cases.Welcomed.make({
            selfId: session.participantId,
            resumeToken: session.resumeToken,
            participants: participants(current),
            chat: current.chat
          })
        )
        return session
      })
    )
    yield* Effect.logInfo(session.resumed ? "Participant reconnected" : "Participant joined", {
      id: session.participantId
    })

    const offered = protocolHeader?.split(",").some((part) => part.trim() === socketProtocol) ?? false
    return new Response(null, {
      status: 101,
      webSocket: client,
      ...(offered ? { headers: { "Sec-WebSocket-Protocol": socketProtocol } } : {})
    })
  })

const toAction = (participantId: string, message: ClientMessage, at: number) =>
  ClientMessage.match(message, {
    Announced: ({ status, tracks }) => RoomAction.cases.Announced.make({ participantId, tracks, status, at }),
    PostedChat: ({ text }) =>
      RoomAction.cases.PostedChat.make({ participantId, messageId: crypto.randomUUID(), text, at })
  })

// Turns one message from a socket into an action. A message the room can't
// read is logged and dropped, so one bad client can't take the room down.
export const receive = (socket: WebSocket, data: string | ArrayBuffer) =>
  Effect.gen(function*() {
    if (typeof data !== "string") return yield* Effect.logWarning("Dropped a binary message")
    const attachment = yield* Effect.flatMap(Sockets, (sockets) => sockets.attachment(socket))
    if (Option.isNone(attachment)) return yield* Effect.logWarning("Dropped a message from an unknown socket")
    const message = yield* decodeClientMessage(data)
    const at = yield* Clock.currentTimeMillis
    const store = yield* RoomStore
    yield* store.dispatch(toAction(attachment.value.participantId, message, at))
  }).pipe(
    Effect.catchTag("SchemaError", (error) => Effect.logWarning("Dropped an invalid message", error.message))
  )

// A closed socket ends the participant only when the tab left on purpose.
// After any other close, the participant waits for its tab to reconnect, and
// the presence check removes it if the tab does not come back. A socket that
// a newer socket of the same participant replaced changes nothing.
export const disconnect = (socket: WebSocket, code: number) =>
  Effect.gen(function*() {
    const sockets = yield* Sockets
    const store = yield* RoomStore
    const attachment = yield* sockets.attachment(socket)
    yield* sockets.close(socket, closeCodes.left, "Left the room")
    if (Option.isNone(attachment)) return
    const { participantId } = attachment.value
    yield* store.transaction((room) =>
      Effect.gen(function*() {
        const replaced = (yield* sockets.open).some((entry) =>
          entry.socket !== socket && entry.attachment.participantId === participantId
        )
        if (replaced) return
        if (code === closeCodes.left) {
          yield* room.dispatch(RoomAction.cases.Left.make({ participantId }))
          yield* Effect.logInfo("Participant left", { id: participantId })
        } else {
          const at = yield* Clock.currentTimeMillis
          yield* room.dispatch(RoomAction.cases.Disconnected.make({ participantId, at }))
          yield* Effect.logInfo("Participant disconnected", { id: participantId, code })
        }
      })
    )
  })

const presence = (action: typeof RoomAction.cases.CheckedPresence | typeof RoomAction.cases.Started) =>
  Effect.gen(function*() {
    const sockets = yield* Sockets
    const store = yield* RoomStore
    yield* store.transaction((room) =>
      Effect.gen(function*() {
        const seen = yield* sockets.seen
        const at = yield* Clock.currentTimeMillis
        yield* room.dispatch(action.make({ at, seen }))
      })
    )
  })

// Matches the stored model to the sockets that are still open, before the
// object takes any other event.
export const start = presence(RoomAction.cases.Started)

// Tells the model which participants have an open socket and when the room
// last heard from them. The model removes the ones that timed out.
export const alarm = Effect.gen(function*() {
  const store = yield* RoomStore
  yield* store.alarmFired
  yield* presence(RoomAction.cases.CheckedPresence)
})

export const summary = Effect.gen(function*() {
  const store = yield* RoomStore
  return participants(yield* store.model).map(({ id, name }) => ({ id, name }))
})
