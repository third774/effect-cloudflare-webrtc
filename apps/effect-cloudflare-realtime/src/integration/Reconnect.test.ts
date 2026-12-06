import {
  closeCodes,
  heartbeatRequest,
  heartbeatResponse,
  initialMediaStatus,
  noPublishedTracks,
  parseResumeProtocol,
  type Resume
} from "#domain/Protocol"
import { Effect, Fiber, Stream, type Scope } from "effect"
import { ShardingConfig } from "effect/cluster"
import fc from "fast-check"
import { expect, it, vi } from "vitest"
import { makeObject, welcomeOf } from "../worker/room/RoomFixture.ts"
import { CheckPresencePayload } from "../worker/room/RoomEntity.ts"
import { RoomConnection } from "../client/room/RoomConnection.ts"

const scenario = (body: (r: Awaited<ReturnType<typeof setup>>) => Promise<void>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const run = Effect.runPromiseWith(yield* Effect.context<Scope.Scope | ShardingConfig.ShardingConfig>())
      yield* Effect.promise(async () => body(await setup(run)))
    }).pipe(Effect.scoped, Effect.provide(ShardingConfig.layer()))
  )

async function setup(run: ReturnType<typeof Effect.runPromiseWith<Scope.Scope | ShardingConfig.ShardingConfig>>) {
  const object = makeObject()
  let room = await run(object.start)
  let seq = 0
  const join = async (id: string, resume: Resume | null = null) => {
    const socket = object.openSocket(id)
    await run(
      room.Connect({
        seq: ++seq,
        connectionId: id,
        name: id === "bob" ? "Bob" : "Alice",
        resume,
        newParticipant: { participantId: id, resumeToken: id + "-secret" },
        at: Date.now()
      })
    )
    return welcomeOf(socket)
  }
  await join("bob")
  const bob = object.sockets.get("bob")!
  return {
    object,
    join,
    bob,
    raise: (connectionId: string, participantId: string) =>
      run(
        room.Announce({
          seq: ++seq,
          connectionId,
          participantId,
          at: Date.now(),
          tracks: noPublishedTracks,
          status: { ...initialMediaStatus, handRaised: true }
        })
      ),
    restart: async () => {
      room = await run(object.start)
    },
    check: () => run(room.CheckPresence(new CheckPresencePayload({ dueAt: Date.now() }))),
    summary: () => run(room.Summary()),
    drop: (id: string, code: number = closeCodes.abnormal) => {
      const socket = object.sockets.get(id)!
      socket.closed = code
      const payload = {
        seq: ++seq,
        connectionId: id,
        participantId: socket.attachment.participantId!,
        code,
        at: Date.now()
      }
      return () => run(room.Close(payload))
    },
    continuous: (id: string) => {
      const updates = bob.sent.filter((m) => m._tag === "ChangedParticipants")
      expect(updates.length).toBeGreaterThan(0)
      for (const update of updates) {
        expect(update.participants.filter((p) => p.name === "Alice").map((p) => p.id)).toEqual([id])
      }
    }
  }
}

type Real = Awaited<ReturnType<typeof setup>>
type Model = { state: "online" | "offline" | "gone"; id: string; socket: string; generation: number; raised: boolean }
const command = fc.constantFrom("join", "drop", "resume", "leave", "restart", "check", "expire", "raise").map(
  (op): fc.AsyncCommand<Model, Real> => ({
    toString: () => op,
    check: (m) => {
      switch (op) {
        case "join":
          return m.state === "gone"
        case "raise":
        case "drop":
        case "leave":
          return m.state === "online"
        case "resume":
          return m.state !== "gone"
        case "expire":
          return m.state === "offline"
        default:
          return true
      }
    },
    async run(m, r) {
      switch (op) {
        case "join":
        case "resume": {
          m.socket = "socket-" + ++m.generation
          if (op === "join") {
            m.id = m.socket
            m.raised = false
          }
          const welcome = await r.join(
            m.socket,
            op === "join" ? null : { participantId: m.id, token: m.id + "-secret" }
          )
          expect(welcome.selfId).toBe(m.id)
          m.state = "online"
          break
        }
        case "drop":
        case "leave":
          await r.drop(m.socket, op === "leave" ? closeCodes.left : closeCodes.abnormal)()
          m.state = op === "leave" ? "gone" : "offline"
          break
        case "raise":
          await r.raise(m.socket, m.id)
          m.raised = true
          break
        case "restart":
          await r.restart()
          break
        case "expire":
          vi.setSystemTime(Date.now() + 30001)
          r.bob.seenAt = Date.now()
          m.state = "gone"
          await r.check()
          break
        case "check":
          await r.check()
      }
      expect((await r.summary()).map((p) => p.id).sort()).toEqual(m.state === "gone" ? ["bob"] : ["bob", m.id])
      const last = r.bob.sent.at(-1)!
      if (last._tag === "ChangedParticipants" || last._tag === "Welcomed") {
        expect(
          last.participants.filter((p) => p.name === "Alice").map((p) => [p.connected, p.status.handRaised])
        ).toEqual(m.state === "gone" ? [] : [[m.state === "online", m.raised]])
      }
    }
  })
)

it("matches room membership through drops, resumes, expiry and restarts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    await fc.assert(
      fc.asyncProperty(fc.commands([command], { maxCommands: 35 }), (commands) =>
        scenario(async (real) => {
          await real.join("first")
          await fc.asyncModelRun(
            () => ({
              model: { state: "online" as const, id: "first", socket: "first", generation: 0, raised: false },
              real
            }),
            commands
          )
        })
      ),
      { numRuns: 50 }
    )
  } finally {
    vi.useRealTimers()
  }
})

it("keeps Alice visible whichever arrives first, the old close or the resume", async () => {
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), (s) =>
      scenario(async (r) => {
        const first = await r.join("first")
        const close = r.drop("first")
        const resume = () => r.join("second", { participantId: first.selfId, token: first.resumeToken })
        const pending = Promise.all([
          s.schedule(Promise.resolve(), "close").then(close),
          s.schedule(Promise.resolve(), "resume").then(resume),
          s.schedule(Promise.resolve(), "presence").then(r.check)
        ])
        await s.waitAll()
        await pending
        r.continuous(first.selfId)
        expect(r.object.sockets.get("second")!.closed).toBeNull()
        expect(r.bob.sent.at(-1)).toMatchObject({
          participants: expect.arrayContaining([expect.objectContaining({ id: first.selfId, connected: true })])
        })
      })
    ),
    { numRuns: 30 }
  )
})

// Drive the real browser retry loop. Only the transport and clock are fake.
// The first socket receives no more frames after its welcome.
async function browserDrop(silent: boolean, checkAt: number, latency: number) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] })
  try {
    await scenario(async (r) => {
      const attempts: Socket[] = []
      let resumed: Promise<ReturnType<typeof welcomeOf>> | undefined
      class Socket extends EventTarget {
        static OPEN = 1
        readyState = 0
        constructor(
          _url: string,
          readonly protocols: string[]
        ) {
          super()
          attempts.push(this)
          // Start the handshake delay when the browser retries, independently
          // of when the room runs its presence check.
          if (attempts.length === 2) {
            setTimeout(() => {
              resumed = this.accept("second")
            }, latency)
          }
        }
        send(message: string) {
          if (this !== attempts[0] && message === heartbeatRequest) {
            r.object.sockets.get("second")!.seenAt = Date.now()
            this.dispatchEvent(new MessageEvent("message", { data: heartbeatResponse }))
          }
        }
        close() {
          this.readyState = 3
          this.dispatchEvent(new Event("close"))
        }
        async accept(id: string) {
          const welcome = await r.join(id, parseResumeProtocol(this.protocols.join(",")))
          this.readyState = 1
          this.dispatchEvent(new Event("open"))
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(welcome) }))
          return welcome
        }
      }
      vi.stubGlobal("WebSocket", Socket)
      vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { href: "https://example.org/" } }))
      const fiber = Effect.runFork(
        Effect.gen(function* () {
          const connection = yield* RoomConnection
          yield* Stream.runDrain(connection.connect("room-1", "Alice"))
        }).pipe(Effect.provide(RoomConnection.layer))
      )
      try {
        await vi.advanceTimersByTimeAsync(0)
        const first = await attempts[0]!.accept("first")
        if (!silent) {
          await r.drop("first")()
          attempts[0]!.close()
          await vi.advanceTimersByTimeAsync(0)
          expect(attempts).toHaveLength(2)
        }
        await vi.advanceTimersByTimeAsync(checkAt)
        r.bob.seenAt = Date.now()
        await r.check()
        for (let elapsed = checkAt; !resumed && elapsed < 40000; elapsed += 1000) {
          await vi.advanceTimersByTimeAsync(1000)
        }
        expect(resumed).toBeDefined()
        const second = await resumed!
        expect(second.selfId).toBe(first.selfId)
        r.continuous(first.selfId)
      } finally {
        await Effect.runPromise(Fiber.interrupt(fiber))
      }
    })
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
}

it("keeps Alice visible across a reported browser socket close", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 1900 }), fc.integer({ min: 0, max: 1500 }), (at, delay) =>
      browserDrop(false, at, delay)
    ),
    { numRuns: 20 }
  )
})

it("keeps Alice visible when a silent socket overlaps a presence check", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 19000, max: 33000 }), fc.integer({ min: 0, max: 1500 }), (at, delay) =>
      browserDrop(true, at, delay)
    ),
    { numRuns: 20 }
  )
})

// Smallest failing case found by fast-check with the original heartbeat timing.
it("keeps Alice continuously visible when presence runs at 30,001 ms", async () => {
  await browserDrop(true, 30001, 0)
})

it("leaves one owner after competing resumes", async () => {
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), (s) =>
      scenario(async (r) => {
        const first = await r.join("first")
        const resume = { participantId: first.selfId, token: first.resumeToken }
        const attempts = ["a", "b"].map((id) => s.schedule(Promise.resolve(), id).then(() => r.join(id, resume)))
        const done = Promise.allSettled(attempts)
        await s.waitAll()
        const results = await done
        const owners = ["a", "b"].filter((id) => r.object.sockets.get(id)?.closed === null)
        expect(owners).toHaveLength(1)
        expect(results[owners[0] === "a" ? 0 : 1]?.status).toBe("fulfilled")
        expect(welcomeOf(r.object.sockets.get(owners[0]!)!).selfId).toBe(first.selfId)
        r.continuous(first.selfId)
      })
    ),
    { numRuns: 15 }
  )
})
