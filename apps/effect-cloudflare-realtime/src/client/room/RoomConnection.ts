import {
  ClientMessage,
  ClientMessageJson,
  closeCodes,
  heartbeatIntervalMillis,
  heartbeatRequest,
  heartbeatResponse,
  type MediaStatus,
  type PublishedTracks,
  type Resume,
  resumeProtocol,
  type RoomId,
  ServerMessage,
  ServerMessageJson,
  socketProtocol,
  traceparentParam
} from "#domain/Protocol"
import { Cause, Clock, Context, Data, Effect, Exit, Layer, Option, Queue, Random, Schedule, Schema, Stream } from "effect"
import { HttpTraceContext } from "effect/http"
import { RoomBrowser, type RoomSocket } from "./RoomBrowser.ts"

export const ConnectionEvent = Schema.TaggedUnion({
  Connecting: {},
  Received: { message: ServerMessage },
  Disconnected: {}
})
export type ConnectionEvent = typeof ConnectionEvent.Type

export interface Announcement {
  readonly tracks: PublishedTracks
  readonly status: MediaStatus
}

// Retry once immediately. Sample the upper half of each doubling window
// so repeated failures cannot spin and clients still spread out at the cap.
export const retryDelay = (failures: number, random: number) => {
  if (failures === 0) return 0
  const ceiling = Math.min(10_000, 1000 * 2 ** (failures - 1))
  return Math.floor(ceiling * (1 + random) / 2)
}

class SocketClosed extends Data.TaggedError("SocketClosed") {}

const encodeClientMessage = Schema.encodeSync(ClientMessageJson)
const decodeServerMessage = Schema.decodeUnknownOption(ServerMessageJson)

// With 5-second ticks we detect silence within 17.5 seconds under normal
// scheduling. Leave time for the retry delay and handshake before the room
// expires a silent participant at 30 seconds.
const silenceLimitMillis = heartbeatIntervalMillis * 2.5

const socketUrl = (pageUrl: string, roomId: RoomId, name: string, traceparent: string | undefined) => {
  const url = new URL(`/api/rooms/${roomId}/ws`, pageUrl)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.searchParams.set("name", name)
  if (traceparent !== undefined) url.searchParams.set(traceparentParam, traceparent)
  return url.toString()
}

// The trace context of the current span, so that the room's spans join its
// trace.
const currentTraceparent = Effect.currentSpan.pipe(
  Effect.map((span) => HttpTraceContext.toHeaders(span).traceparent),
  Effect.orElseSucceed(() => undefined)
)

const traced = (traceparent: string | undefined) => traceparent === undefined ? {} : { traceparent }

// The tab keeps its resume token in memory only, so a new tab or a reload
// joins as a new participant.
const protocols = (resume: Resume | null) =>
  resume === null ? [socketProtocol] : [socketProtocol, resumeProtocol(resume)]

// The browser's side of a room: one WebSocket while `connect` runs, opened
// again after a drop. A new socket sends the participant's resume token, so
// the room keeps the same participant. The last announcement is sent on
// every open, so the room has the tab's newest tracks.
export class RoomConnection extends Context.Service<RoomConnection, {
  readonly connect: (roomId: RoomId, name: string) => Stream.Stream<ConnectionEvent>
  readonly announce: (announcement: Announcement) => Effect.Effect<void>
  readonly postChat: (text: string) => Effect.Effect<void>
  // Tells the room that the participant spoke. A report while the socket is
  // closed is dropped.
  readonly reportSpeech: Effect.Effect<void>
}>()("calls/RoomConnection") {
  static readonly layer = Layer.effect(RoomConnection, Effect.gen(function*() {
    const browser = yield* RoomBrowser
    let socket: RoomSocket | null = null
    let announcement: Announcement | null = null

    const sendNow = (message: ClientMessage) => {
      if (socket === null || !socket.isOpen()) return false
      socket.send(encodeClientMessage(message))
      return true
    }

    const send = (message: ClientMessage) => Effect.annotateCurrentSpan("websocket.sent", sendNow(message))

    const session = (roomId: RoomId, name: string, resume: { current: Resume | null }) =>
      Stream.callback<ConnectionEvent, SocketClosed>(Effect.fnUntraced(function*(queue) {
        // The span from a new socket to its `open` event. The room's spans
        // for the socket are its children.
        const clock = yield* Clock.Clock
        const opening = yield* Effect.makeSpan("RoomConnection.open", {
          kind: "client",
          attributes: { "room.id": roomId, "room.resume": resume.current !== null }
        })
        const endOpening = (exit: Exit.Exit<unknown, unknown>) => {
          if (opening.status._tag === "Started") opening.end(clock.currentTimeNanosUnsafe(), exit)
        }
        yield* Effect.addFinalizer(() => Effect.sync(() => endOpening(Exit.interrupt())))
        const url = socketUrl(browser.pageUrl(), roomId, name, HttpTraceContext.toHeaders(opening).traceparent)
        // Events of a socket whose session ended change nothing.
        let active = true
        let lastHeardAt = Date.now()
        const closed = () => Queue.failCauseUnsafe(queue, Cause.fail(new SocketClosed()))
        const ws: RoomSocket = yield* Effect.acquireRelease(
          Effect.sync(() =>
            browser.openSocket(url, protocols(resume.current), {
              onOpen: () => {
                socket = ws
                lastHeardAt = Date.now()
                endOpening(Exit.void)
                if (announcement !== null) sendNow(ClientMessage.cases.Announced.make(announcement))
              },
              onMessage: (data) => {
                lastHeardAt = Date.now()
                if (typeof data !== "string" || data === heartbeatResponse) return
                Option.match(decodeServerMessage(data), {
                  onNone: () => console.warn("Dropped an invalid message from the room"),
                  onSome: (message) => {
                    if (message._tag === "Welcomed") {
                      resume.current = { participantId: message.selfId, token: message.resumeToken }
                    }
                    Queue.offerUnsafe(queue, ConnectionEvent.cases.Received.make({ message }))
                  }
                })
              },
              onClose: (code) => {
                if (!active) return
                // The room removed the participant, so the next socket joins anew.
                if (code === closeCodes.removed) resume.current = null
                opening.attribute("websocket.close.code", code)
                endOpening(Exit.fail(new SocketClosed()))
                closed()
              }
            })
          ),
          (ws) =>
            Effect.sync(() => {
              if (socket === ws) socket = null
              ws.close(closeCodes.left, "Left the room")
            })
        )
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            active = false
          })
        )
        // A page that closes or reloads leaves the room. Without this, the
        // browser sends 1001 and the room keeps the participant until it
        // times out.
        yield* browser.onPageHide(() => ws.close(closeCodes.left, "Left the page"))
        // Also ends a socket that hangs while it connects.
        yield* Effect.sync(() => {
          if (Date.now() - lastHeardAt > silenceLimitMillis) {
            if (socket === ws) socket = null
            ws.close(closeCodes.heartbeatTimedOut, "The room did not answer")
            closed()
          } else if (ws.isOpen()) {
            ws.send(heartbeatRequest)
          }
        }).pipe(
          Effect.repeat(Schedule.spaced(heartbeatIntervalMillis)),
          Effect.forkScoped
        )
      }))

    const attempt = (roomId: RoomId, name: string, resume: { current: Resume | null }) =>
      Stream.make(ConnectionEvent.cases.Connecting.make({})).pipe(
        Stream.concat(session(roomId, name, resume)),
        Stream.catch(() => Stream.make(ConnectionEvent.cases.Disconnected.make({})))
      )

    return RoomConnection.of({
      connect: (roomId, name) =>
        Stream.suspend(() => {
          const resume: { current: Resume | null } = { current: null }
          let failures = 0
          return Stream.suspend(() => {
            let welcomedAt: number | undefined
            const wait = Effect.gen(function*() {
              // A flapping socket may open and close repeatedly. Only a
              // stable room session earns another immediate retry.
              if (welcomedAt !== undefined && Date.now() - welcomedAt >= 5000) failures = 0
              const delay = retryDelay(failures++, yield* Random.next)
              if (delay > 0) yield* Effect.sleep(delay)
            })
            return attempt(roomId, name, resume).pipe(
              Stream.tap((event) => Effect.sync(() => {
                if (event._tag === "Received" && event.message._tag === "Welcomed") welcomedAt = Date.now()
              })),
              Stream.concat(Stream.drain(Stream.fromEffect(wait)))
            )
          }).pipe(Stream.forever)
        }),
      announce: (next) =>
        Effect.gen(function*() {
          announcement = next
          yield* send(ClientMessage.cases.Announced.make({ ...next, ...traced(yield* currentTraceparent) }))
        }).pipe(Effect.withSpan("RoomConnection.announce", { kind: "producer" })),
      postChat: (text) =>
        Effect.gen(function*() {
          yield* send(ClientMessage.cases.PostedChat.make({ text, ...traced(yield* currentTraceparent) }))
        }).pipe(Effect.withSpan("RoomConnection.postChat", { kind: "producer" })),
      reportSpeech: Effect.gen(function*() {
        yield* send(ClientMessage.cases.Spoke.make(traced(yield* currentTraceparent)))
      }).pipe(Effect.withSpan("RoomConnection.reportSpeech", { kind: "producer" }))
    })
  }))
}
