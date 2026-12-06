import { Effect, Fiber, Stream } from "effect"
import { RoomConnection, retryDelay } from "./RoomConnection.ts"
import fc from "fast-check"
import { expect, it, vi } from "vitest"
import { noticeTimers, pendingNotices, retainNotices } from "./reconnect.ts"

it("retries immediately then jitters each doubling window, including at the cap", () => {
  expect(retryDelay(0, 1)).toBe(0)
  fc.assert(
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (random) => {
      for (const [index, ceiling] of [1000, 2000, 4000, 8000, 10000, 10000].entries()) {
        const delay = retryDelay(index + 1, random)
        expect(delay).toBeGreaterThanOrEqual(ceiling / 2)
        expect(delay).toBeLessThanOrEqual(ceiling)
        expect(retryDelay(index + 1, 0)).toBeLessThan(retryDelay(index + 1, 0.99))
      }
    })
  )
})

it("delays notices independently and drops the recovered participant's timer", async () => {
  vi.useFakeTimers()
  const shown: Array<string | null> = []
  const timers = noticeTimers(pendingNotices(true, [{ id: "alice", connected: false }]), (id) => id)
  const fibers = timers.map((t) =>
    Effect.runFork(
      Stream.runForEach(t.stream, (id) =>
        Effect.sync(() => {
          shown.push(id)
        })
      )
    )
  )
  try {
    await vi.advanceTimersByTimeAsync(2999)
    expect(shown).toEqual([])
    const remaining = noticeTimers(pendingNotices(true, [{ id: "alice", connected: true }]), (id) => id)
    expect(remaining.map((t) => t.key)).toEqual([timers[0]!.key])
    await Effect.runPromise(Fiber.interrupt(fibers[1]!))
    await vi.advanceTimersByTimeAsync(1)
    expect(shown).toEqual([null])
    expect(pendingNotices(false, [])).toEqual([])
  } finally {
    for (const fiber of fibers) await Effect.runPromise(Fiber.interrupt(fiber))
    vi.useRealTimers()
  }
})

it("backs off across short welcomes and retries immediately after a stable welcome", async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
  const sockets: Socket[] = []
  class Socket extends EventTarget {
    static OPEN = 1
    readyState = 0
    constructor() {
      super()
      sockets.push(this)
    }
    send() {}
    welcome() {
      this.readyState = 1
      this.dispatchEvent(new Event("open"))
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            _tag: "Welcomed",
            selfId: "alice",
            resumeToken: "token",
            participants: [],
            chat: []
          })
        })
      )
    }
    close() {
      this.readyState = 3
      this.dispatchEvent(new Event("close"))
    }
  }
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { href: "https://example.org/" } }))
  const fiber = Effect.runFork(
    Effect.gen(function* () {
      const room = yield* RoomConnection
      yield* Stream.runDrain(room.connect("room-1", "Alice"))
    }).pipe(Effect.provide(RoomConnection.layer))
  )
  try {
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(2)
    for (const [i, delay] of [750, 1500].entries()) {
      sockets[i + 1]!.welcome()
      await vi.advanceTimersByTimeAsync(100)
      sockets[i + 1]!.close()
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(sockets).toHaveLength(i + 2)
      await vi.advanceTimersByTimeAsync(1)
      expect(sockets).toHaveLength(i + 3)
    }
    sockets[3]!.welcome()
    await vi.advanceTimersByTimeAsync(5000)
    sockets[3]!.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(5)
  } finally {
    await Effect.runPromise(Fiber.interrupt(fiber))
    random.mockRestore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it("clears visible notices immediately on recovery or departure", () => {
  const shown = [null, "alice", "bob", "carol"]
  expect(
    retainNotices(
      shown,
      pendingNotices(false, [
        { id: "alice", connected: true },
        { id: "bob", connected: false }
      ])
    )
  ).toEqual(["bob"])
})
