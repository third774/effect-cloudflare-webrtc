import { closeCodes, initialMediaStatus, noPublishedTracks, type ServerMessage } from "#domain/Protocol"
import { Effect, Exit, Layer, type Scope } from "effect"
import { Entity, ShardingConfig } from "effect/cluster"
import { describe, expect, it } from "vitest"
import { CheckPresencePayload, Room } from "./RoomEntity.ts"
import { PresenceCheckNotScheduled, PresenceChecks, RoomHandlers, RoomHosts } from "./RoomHandlers.ts"
import { emptyRoom, participants, presenceTimeoutMillis, type RoomModel } from "./RoomModel.ts"
import type { RoomSockets, RoomStorage, SocketAttachment } from "./RoomServices.ts"

interface FakeSocket {
  attachment: SocketAttachment
  seenAt: number
  readonly sent: Array<ServerMessage>
  closed: number | null
}

// A room's object as the handlers see it: its open sockets and its stored
// model. Each `start` is a new instance of the object, like after a
// restart, with the same sockets and storage.
const makeObject = () => {
  const sockets = new Map<string, FakeSocket>()
  let stored: RoomModel = emptyRoom
  const scheduled: Array<number> = []
  // How many of the next presence check sends fail.
  const failures = { next: 0 }

  const open = () => [...sockets.values()].filter((socket) => socket.closed === null)

  const roomSockets: RoomSockets = {
    open: Effect.sync(() => open().map((socket) => socket.attachment)),
    seen: Effect.sync(() => Object.fromEntries(open().map((socket) => [socket.attachment.connectionId, socket.seenAt]))),
    attach: (connectionId, participantId) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket === undefined || socket.closed !== null) return false
        socket.attachment = { ...socket.attachment, participantId }
        return true
      }),
    send: (connectionId, message) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket !== undefined && socket.closed === null) socket.sent.push(message)
      }),
    close: (connectionId, code) =>
      Effect.sync(() => {
        const socket = sockets.get(connectionId)
        if (socket !== undefined && socket.closed === null) socket.closed = code
      })
  }

  const storage: RoomStorage = {
    load: Effect.sync(() => stored),
    save: (_previous, next) =>
      Effect.sync(() => {
        stored = next
      }),
    pruneMailbox: () => Effect.void
  }

  const layer = () => {
    const resources = { sockets: roomSockets, storage }
    return RoomHandlers.pipe(
      Layer.provide(Layer.succeed(RoomHosts, RoomHosts.of({ resources: () => Effect.succeed(resources) }))),
    Layer.provide(Layer.succeed(PresenceChecks, PresenceChecks.of({
      schedule: (_roomId, dueAt) =>
        Effect.suspend(() => {
          if (failures.next > 0) {
            failures.next--
            return Effect.fail(new PresenceCheckNotScheduled({ cause: "mailbox full" }))
          }
          scheduled.push(dueAt)
          return Effect.void
        })
    })))
    )
  }

  // Starts the room's handlers, as the object does when it starts.
  const start = Effect.gen(function*() {
    const makeClient = yield* Entity.makeTestClient(Room, layer())
    return yield* makeClient("room-1")
  })

  const openSocket = (connectionId: string, connectedAt = Date.now()) => {
    const socket: FakeSocket = {
      attachment: { connectionId, participantId: null, connectedAt },
      seenAt: connectedAt,
      sent: [],
      closed: null
    }
    sockets.set(connectionId, socket)
    return socket
  }

  return { openSocket, start, scheduled, failures, stored: () => stored, sockets }
}

let seq = 0
const connect = (connectionId: string, name: string, resume: { participantId: string; token: string } | null = null) => ({
  seq: ++seq,
  connectionId,
  name,
  resume,
  newParticipant: { participantId: `${connectionId}-participant`, resumeToken: `${connectionId}-token` },
  at: Date.now()
})

const welcomeOf = (socket: FakeSocket) => {
  const welcome = socket.sent[0]
  if (welcome?._tag !== "Welcomed") throw new Error(`Expected Welcomed, got ${welcome?._tag}`)
  return welcome
}

const test = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | ShardingConfig.ShardingConfig>) =>
  it(name, () => Effect.runPromise(body().pipe(Effect.scoped, Effect.provide(ShardingConfig.layer()))))

describe("Room handlers", () => {
  test("let a new tab in, and welcome it first", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      const bob = object.openSocket("bob-1")
      yield* room.Connect(connect("bob-1", "Bob"))
      const alice = object.openSocket("alice-1")
      const joined = yield* room.Connect(connect("alice-1", "Alice"))

      expect(joined).toEqual({ participantId: "alice-1-participant", resumed: false })
      const welcome = welcomeOf(alice)
      expect(welcome.selfId).toBe("alice-1-participant")
      expect(welcome.participants.map((p) => p.name)).toEqual(["Bob", "Alice"])
      expect(alice.attachment.participantId).toBe("alice-1-participant")
      expect(bob.sent.map((message) => message._tag)).toEqual(["Welcomed", "ChangedParticipants"])
    }))

  test("refuse a tab whose socket closed before the room let it in", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      const exit = yield* Effect.exit(room.Connect(connect("gone-1", "Gone")))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(participants(object.stored())).toEqual([])
    }))

  test("give a tab with the right token its participant back, and close its old socket", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      const first = object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      const token = welcomeOf(first).resumeToken

      const second = object.openSocket("alice-2")
      const resumed = yield* room.Connect(connect("alice-2", "Alice", { participantId: "alice-1-participant", token }))
      expect(resumed).toEqual({ participantId: "alice-1-participant", resumed: true })
      expect(first.closed).toBe(closeCodes.replaced)
      expect(welcomeOf(second).selfId).toBe("alice-1-participant")
    }))

  test("let a tab with a wrong token in as a new participant", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      object.openSocket("mallory-1")
      const joined = yield* room.Connect(
        connect("mallory-1", "Mallory", { participantId: "alice-1-participant", token: "wrong" })
      )
      expect(joined.resumed).toBe(false)
      expect(participants(object.stored()).map((p) => p.name)).toEqual(["Alice", "Mallory"])
    }))

  test("keep a participant after a drop and remove it after a leave", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      const close = (code: number) => ({
        seq: ++seq,
        connectionId: "alice-1",
        participantId: "alice-1-participant",
        code,
        at: Date.now()
      })

      yield* room.Close(close(closeCodes.abnormal))
      expect(participants(object.stored()).map((p) => p.connected)).toEqual([false])
      yield* room.Close(close(closeCodes.left))
      expect(participants(object.stored())).toEqual([])
    }))

  test("ignore an old drop that runs again after the participant reconnected", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const first = yield* object.start
      const firstSocket = object.openSocket("alice-1")
      yield* first.Connect(connect("alice-1", "Alice"))
      const dropSeq = ++seq
      object.openSocket("alice-2")
      yield* first.Connect(
        connect("alice-2", "Alice", { participantId: "alice-1-participant", token: welcomeOf(firstSocket).resumeToken })
      )

      // The object restarts, and the drop of the first socket runs late.
      const restarted = yield* object.start
      yield* restarted.Close({
        seq: dropSeq,
        connectionId: "alice-1",
        participantId: "alice-1-participant",
        code: closeCodes.abnormal,
        at: Date.now()
      })
      expect(participants(object.stored()).map((p) => p.connected)).toEqual([true])
    }))

  test("post a chat message once, also when it runs again", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      const message = {
        seq: ++seq,
        connectionId: "alice-1",
        participantId: "alice-1-participant",
        messageId: "m1",
        text: "hello",
        at: Date.now()
      }
      yield* room.PostChat(message)
      yield* room.PostChat(message)
      expect(object.stored().chat.map((entry) => entry.message.text)).toEqual(["hello"])
    }))

  test("ignore a status from a socket the participant no longer uses", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      const first = object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      object.openSocket("alice-2")
      yield* room.Connect(
        connect("alice-2", "Alice", { participantId: "alice-1-participant", token: welcomeOf(first).resumeToken })
      )
      yield* room.Announce({
        seq: ++seq,
        connectionId: "alice-1",
        participantId: "alice-1-participant",
        tracks: noPublishedTracks,
        status: { ...initialMediaStatus, handRaised: true },
        at: Date.now()
      })
      expect(participants(object.stored())[0]?.status.handRaised).toBe(false)
    }))

  test("record speech of an unmuted participant and tell the other tabs", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      const bob = object.openSocket("bob-1")
      yield* room.Connect(connect("bob-1", "Bob"))
      const alice = { connectionId: "alice-1", participantId: "alice-1-participant" }
      yield* room.Announce({
        ...alice,
        seq: ++seq,
        tracks: noPublishedTracks,
        status: { ...initialMediaStatus, audioEnabled: true },
        at: Date.now()
      })
      const spokeAt = Date.now()
      yield* room.ReportSpeech({ ...alice, seq: ++seq, at: spokeAt })

      expect(participants(object.stored())[0]?.lastActiveAt).toBe(spokeAt)
      const last = bob.sent.at(-1)
      expect(last?._tag === "ChangedParticipants" && last.participants[0]?.lastActiveAt).toBe(spokeAt)
    }))

  test("on a restart, start the timeout of a participant whose socket is gone and schedule a check", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      yield* Effect.sleep("1 millis")
      object.sockets.clear()
      object.scheduled.length = 0

      yield* object.start
      expect(participants(object.stored()).map((p) => p.connected)).toEqual([false])
      // The check is sent in its own fiber.
      yield* Effect.sleep("1 millis")
      expect(object.scheduled).toHaveLength(1)
    }))

  test("schedule a presence check again after a send failed", () =>
    Effect.gen(function*() {
      const object = makeObject()
      object.failures.next = 1
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      yield* Effect.sleep("1 millis")
      expect(object.scheduled).toEqual([])

      yield* room.Announce({
        seq: ++seq,
        connectionId: "alice-1",
        participantId: "alice-1-participant",
        tracks: noPublishedTracks,
        status: initialMediaStatus,
        at: Date.now()
      })
      yield* Effect.sleep("1 millis")
      expect(object.scheduled).toHaveLength(1)
    }))

  test("on a presence check, close sockets that the room never let in", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      const stale = object.openSocket("stale-1", Date.now() - presenceTimeoutMillis - 1)
      const fresh = object.openSocket("fresh-1")
      yield* room.CheckPresence(new CheckPresencePayload({ dueAt: Date.now() }))
      expect(stale.closed).toBe(closeCodes.removed)
      expect(fresh.closed).toBe(null)
    }))

  test("list who is in the room", () =>
    Effect.gen(function*() {
      const object = makeObject()
      const room = yield* object.start
      object.openSocket("alice-1")
      yield* room.Connect(connect("alice-1", "Alice"))
      expect(yield* room.Summary()).toEqual([{ id: "alice-1-participant", name: "Alice" }])
    }))
})
