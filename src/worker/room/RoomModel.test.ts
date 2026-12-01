import { initialMediaStatus, noPublishedTracks } from "#domain/Protocol"
import { describe, expect, it } from "vitest"
import {
  canResume,
  chatHistoryLimit,
  emptyRoom,
  participants,
  participantsChanged,
  presenceTimeoutMillis,
  reduce,
  RoomAction,
  type RoomModel
} from "./RoomModel.ts"

const run = (model: RoomModel, ...actions: ReadonlyArray<RoomAction>) => actions.reduce(reduce, model)

const join = (participantId: string, name: string, at: number) =>
  RoomAction.cases.Joined.make({ participantId, name, resumeToken: `token-${participantId}`, at })

const withAlice = run(emptyRoom, join("alice", "Alice", 1_000))

describe("reduce", () => {
  it("adds a connected participant with no tracks when a tab joins", () => {
    expect(participants(withAlice)).toEqual([{
      id: "alice",
      name: "Alice",
      joinedAt: 1_000,
      connected: true,
      tracks: noPublishedTracks,
      status: initialMediaStatus
    }])
  })

  it("keeps a participant whose socket drops, and takes it back on reconnect", () => {
    const dropped = run(withAlice, RoomAction.cases.Disconnected.make({ participantId: "alice", at: 2_000 }))
    expect(participants(dropped).map((p) => [p.id, p.connected])).toEqual([["alice", false]])

    const back = run(dropped, RoomAction.cases.Reconnected.make({ participantId: "alice", at: 3_000 }))
    expect(participants(back).map((p) => [p.id, p.connected])).toEqual([["alice", true]])
    expect(back.members["alice"]?.lastSeenAt).toBe(3_000)
  })

  it("keeps tracks and status across a reconnect", () => {
    const tracks = { ...noPublishedTracks, audio: { sessionId: "s", trackName: "mic" } }
    const status = { ...initialMediaStatus, audioEnabled: true }
    const model = run(
      withAlice,
      RoomAction.cases.Announced.make({ participantId: "alice", tracks, status, at: 1_500 }),
      RoomAction.cases.Disconnected.make({ participantId: "alice", at: 2_000 }),
      RoomAction.cases.Reconnected.make({ participantId: "alice", at: 3_000 })
    )
    expect(participants(model)[0]).toMatchObject({ tracks, status, connected: true })
  })

  it("removes a participant only when it leaves on purpose", () => {
    expect(participants(run(withAlice, RoomAction.cases.Left.make({ participantId: "alice" })))).toEqual([])
  })

  describe("CheckedPresence", () => {
    const check = (model: RoomModel, at: number, seen: Record<string, number>) =>
      run(model, RoomAction.cases.CheckedPresence.make({ at, seen }))

    it("records the last heartbeat of a participant with an open socket", () => {
      const model = check(withAlice, 50_000, { alice: 45_000 })
      expect(model.members["alice"]?.lastSeenAt).toBe(45_000)
      expect(participants(model)).toHaveLength(1)
    })

    it("marks a participant without a socket as disconnected and keeps it within the timeout", () => {
      const model = check(withAlice, 1_000 + presenceTimeoutMillis, {})
      expect(participants(model).map((p) => p.connected)).toEqual([false])
    })

    it("removes a participant without a socket after the timeout", () => {
      expect(participants(check(withAlice, 1_001 + presenceTimeoutMillis, {}))).toEqual([])
    })

    it("removes a participant whose open socket stopped sending heartbeats", () => {
      expect(participants(check(withAlice, 1_001 + presenceTimeoutMillis, { alice: 1_000 }))).toEqual([])
    })

    it("does not change the participant list when only heartbeat times change", () => {
      const model = check(withAlice, 20_000, { alice: 19_000 })
      expect(model).not.toBe(withAlice)
      expect(participantsChanged(withAlice, model)).toBe(false)
    })

    it("keeps the same model when nothing changes", () => {
      expect(check(withAlice, 1_000, { alice: 1_000 })).toBe(withAlice)
    })
  })

  describe("Started", () => {
    const start = (model: RoomModel, at: number, seen: Record<string, number>) =>
      run(model, RoomAction.cases.Started.make({ at, seen }))

    it("gives a member that lost its socket in a restart the full timeout from the start", () => {
      const at = 1_000 + presenceTimeoutMillis * 10
      const model = start(withAlice, at, {})
      expect(participants(model).map((p) => p.connected)).toEqual([false])
      expect(model.members["alice"]?.lastSeenAt).toBe(at)
    })

    it("keeps the disconnect time of a member that was already disconnected", () => {
      const dropped = run(withAlice, RoomAction.cases.Disconnected.make({ participantId: "alice", at: 2_000 }))
      expect(participants(start(dropped, 2_001 + presenceTimeoutMillis, {}))).toEqual([])
    })

    it("uses the socket's heartbeat time for a member with an open socket", () => {
      expect(participants(start(withAlice, 1_001 + presenceTimeoutMillis, { alice: 1_000 }))).toEqual([])
    })
  })

  it("marks a member as connected when its tab sends a message", () => {
    const dropped = run(withAlice, RoomAction.cases.Disconnected.make({ participantId: "alice", at: 2_000 }))
    const model = run(
      dropped,
      RoomAction.cases.PostedChat.make({ participantId: "alice", messageId: "m", text: "hi", at: 3_000 })
    )
    expect(participants(model).map((p) => p.connected)).toEqual([true])
  })

  describe("PostedChat", () => {
    const post = (model: RoomModel, participantId: string, n: number) =>
      run(model, RoomAction.cases.PostedChat.make({ participantId, messageId: `m${n}`, text: `hi ${n}`, at: n }))

    it("takes the author's name from the room, not from the tab", () => {
      expect(post(withAlice, "alice", 2_000).chat).toEqual([
        { id: "m2000", authorId: "alice", authorName: "Alice", text: "hi 2000", sentAt: 2_000 }
      ])
    })

    it("drops a message from a participant that is not in the room", () => {
      expect(post(withAlice, "mallory", 2_000)).toBe(withAlice)
    })

    it(`keeps the newest ${chatHistoryLimit} messages`, () => {
      let model = withAlice
      for (let n = 1; n <= chatHistoryLimit + 5; n++) model = post(model, "alice", n)
      expect(model.chat).toHaveLength(chatHistoryLimit)
      expect(model.chat[0]?.id).toBe("m6")
    })
  })

  it("ignores actions for an unknown participant", () => {
    expect(run(withAlice, RoomAction.cases.Reconnected.make({ participantId: "bob", at: 2_000 }))).toBe(withAlice)
  })

  it("ignores a second Joined for the same id", () => {
    expect(run(withAlice, join("alice", "Mallory", 2_000))).toBe(withAlice)
  })
})

describe("canResume", () => {
  it("needs the participant's own token", () => {
    expect(canResume(withAlice, "alice", "token-alice")).toBe(true)
    expect(canResume(withAlice, "alice", "token-bob")).toBe(false)
    expect(canResume(withAlice, "bob", "token-alice")).toBe(false)
  })
})
