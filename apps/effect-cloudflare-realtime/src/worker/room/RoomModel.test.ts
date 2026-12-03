import { initialMediaStatus, noPublishedTracks } from "#domain/Protocol"
import { describe, expect, it } from "vitest"
import {
  canResume,
  chatHistoryLimit,
  chatMessages,
  departedRetentionMillis,
  emptyRoom,
  participants,
  participantsChanged,
  presenceTimeoutMillis,
  reduce,
  RoomAction,
  type RoomModel,
  speechResolutionMillis
} from "./RoomModel.ts"

const run = (model: RoomModel, ...actions: ReadonlyArray<RoomAction>) => actions.reduce(reduce, model)

const join = (participantId: string, name: string, at: number, seq = 1) =>
  RoomAction.cases.Joined.make({
    seq,
    participantId,
    connectionId: `${participantId}-1`,
    name,
    resumeToken: `token-${participantId}`,
    at
  })

const disconnect = (seq: number, at: number, connectionId = "alice-1") =>
  RoomAction.cases.Disconnected.make({ seq, participantId: "alice", connectionId, at })

const reconnect = (seq: number, connectionId: string, at: number) =>
  RoomAction.cases.Reconnected.make({ seq, participantId: "alice", connectionId, at })

const leave = (seq: number, at: number, connectionId = "alice-1") =>
  RoomAction.cases.Left.make({ seq, participantId: "alice", connectionId, at })

const announce = (seq: number, audioEnabled: boolean, connectionId = "alice-1") =>
  RoomAction.cases.Announced.make({
    seq,
    participantId: "alice",
    connectionId,
    tracks: noPublishedTracks,
    status: { ...initialMediaStatus, audioEnabled },
    at: 1_000 + seq
  })

const post = (seq: number, participantId = "alice", messageId = `m${seq}`) =>
  RoomAction.cases.PostedChat.make({
    seq,
    participantId,
    connectionId: `${participantId}-1`,
    messageId,
    text: `hi ${seq}`,
    at: 1_000 + seq
  })

const withAlice = run(emptyRoom, join("alice", "Alice", 1_000))

const connectedOf = (model: RoomModel) => participants(model).map((p) => [p.id, p.connected])

describe("reduce", () => {
  it("adds a connected participant with no tracks when a tab joins", () => {
    expect(participants(withAlice)).toEqual([{
      id: "alice",
      name: "Alice",
      joinedAt: 1_000,
      connected: true,
      tracks: noPublishedTracks,
      status: initialMediaStatus,
      lastActiveAt: null
    }])
  })

  it("keeps a participant whose socket drops, and takes it back on reconnect", () => {
    const dropped = run(withAlice, disconnect(2, 2_000))
    expect(connectedOf(dropped)).toEqual([["alice", false]])

    const back = run(dropped, reconnect(3, "alice-2", 3_000))
    expect(connectedOf(back)).toEqual([["alice", true]])
    expect(back.members["alice"]).toMatchObject({ connectionId: "alice-2", lastSeenAt: 3_000 })
  })

  it("keeps tracks and status across a reconnect", () => {
    const tracks = { ...noPublishedTracks, audio: { sessionId: "s", trackName: "mic" } }
    const status = { ...initialMediaStatus, audioEnabled: true }
    const model = run(
      withAlice,
      RoomAction.cases.Announced.make({ seq: 2, participantId: "alice", connectionId: "alice-1", tracks, status, at: 1_500 }),
      disconnect(3, 2_000),
      reconnect(4, "alice-2", 3_000)
    )
    expect(participants(model)[0]).toMatchObject({ tracks, status, connected: true })
  })

  it("removes a participant only when it leaves on purpose", () => {
    const model = run(withAlice, leave(2, 2_000))
    expect(participants(model)).toEqual([])
    expect(model.departed).toEqual({ alice: 2_000 })
  })

  describe("actions that run again after a restart", () => {
    it("ignores an older status after a newer one", () => {
      const model = run(withAlice, announce(3, true), announce(2, false))
      expect(participants(model)[0]?.status.audioEnabled).toBe(true)
    })

    it("ignores a status that runs twice", () => {
      const once = run(withAlice, announce(2, true))
      expect(run(once, announce(2, true))).toBe(once)
    })

    it("ignores a drop of an older socket after the participant reconnected", () => {
      const model = run(withAlice, reconnect(3, "alice-2", 3_000), disconnect(2, 2_000))
      expect(connectedOf(model)).toEqual([["alice", true]])
    })

    it("ignores a leave from an older socket", () => {
      const model = run(withAlice, reconnect(3, "alice-2", 3_000), leave(4, 4_000))
      expect(participants(model).map((p) => p.id)).toEqual(["alice"])
    })

    it("lets a reconnect in after a newer event from the old socket", () => {
      const model = run(withAlice, disconnect(3, 3_000), reconnect(2, "alice-2", 2_500))
      expect(connectedOf(model)).toEqual([["alice", true]])
      expect(model.members["alice"]).toMatchObject({ connectionId: "alice-2", lastSeq: 3 })
    })

    it("ignores an older reconnect after a newer one", () => {
      const model = run(withAlice, reconnect(4, "alice-3", 4_000), reconnect(3, "alice-2", 3_000))
      expect(model.members["alice"]?.connectionId).toBe("alice-3")
    })

    it("does not bring back a participant that left", () => {
      const left = run(withAlice, leave(2, 2_000))
      expect(run(left, join("alice", "Alice", 1_000))).toBe(left)
    })

    it("posts a chat message once", () => {
      const once = run(withAlice, post(2))
      expect(run(once, post(2))).toBe(once)
    })

    it("puts a message that runs late in the order the room received it", () => {
      const model = run(withAlice, post(3), post(2))
      expect(chatMessages(model).map((message) => message.id)).toEqual(["m2", "m3"])
    })

    it("keeps a late message, but does not let it mark its author as connected", () => {
      const model = run(withAlice, disconnect(3, 3_000), post(2))
      expect(chatMessages(model).map((message) => message.id)).toEqual(["m2"])
      expect(connectedOf(model)).toEqual([["alice", false]])
    })
  })

  describe("CheckedPresence", () => {
    const check = (model: RoomModel, at: number, seen: Record<string, number>) =>
      run(model, RoomAction.cases.CheckedPresence.make({ at, seen }))

    it("records the last heartbeat of the participant's current socket", () => {
      const model = check(withAlice, 50_000, { "alice-1": 45_000 })
      expect(model.members["alice"]?.lastSeenAt).toBe(45_000)
      expect(participants(model)).toHaveLength(1)
    })

    it("does not count an open socket that the participant no longer uses", () => {
      const moved = run(withAlice, reconnect(2, "alice-2", 1_000))
      expect(connectedOf(check(moved, 2_000, { "alice-1": 2_000 }))).toEqual([["alice", false]])
    })

    it("marks a participant without a socket as disconnected and keeps it within the timeout", () => {
      const model = check(withAlice, 1_000 + presenceTimeoutMillis, {})
      expect(connectedOf(model)).toEqual([["alice", false]])
    })

    it("removes a participant without a socket after the timeout", () => {
      const at = 1_001 + presenceTimeoutMillis
      const model = check(withAlice, at, {})
      expect(participants(model)).toEqual([])
      expect(model.departed).toEqual({ alice: at })
    })

    it("removes a participant whose open socket stopped sending heartbeats", () => {
      expect(participants(check(withAlice, 1_001 + presenceTimeoutMillis, { "alice-1": 1_000 }))).toEqual([])
    })

    it("forgets a participant that left after a day", () => {
      const left = run(withAlice, leave(2, 2_000))
      expect(check(left, 2_000 + departedRetentionMillis, {}).departed).toEqual({ alice: 2_000 })
      expect(check(left, 2_001 + departedRetentionMillis, {}).departed).toEqual({})
    })

    it("does not change the participant list when only heartbeat times change", () => {
      const model = check(withAlice, 20_000, { "alice-1": 19_000 })
      expect(model).not.toBe(withAlice)
      expect(participantsChanged(withAlice, model)).toBe(false)
    })

    it("keeps the same model when nothing changes", () => {
      expect(check(withAlice, 1_000, { "alice-1": 1_000 })).toBe(withAlice)
    })
  })

  describe("Started", () => {
    const start = (model: RoomModel, at: number, seen: Record<string, number>) =>
      run(model, RoomAction.cases.Started.make({ at, seen }))

    it("gives a member that lost its socket in a restart the full timeout from the start", () => {
      const at = 1_000 + presenceTimeoutMillis * 10
      const model = start(withAlice, at, {})
      expect(connectedOf(model)).toEqual([["alice", false]])
      expect(model.members["alice"]?.lastSeenAt).toBe(at)
    })

    it("keeps the disconnect time of a member that was already disconnected", () => {
      const dropped = run(withAlice, disconnect(2, 2_000))
      expect(participants(start(dropped, 2_001 + presenceTimeoutMillis, {}))).toEqual([])
    })

    it("uses the socket's heartbeat time for a member with an open socket", () => {
      expect(participants(start(withAlice, 1_001 + presenceTimeoutMillis, { "alice-1": 1_000 }))).toEqual([])
    })
  })

  it("marks a member as connected when its current socket sends a message", () => {
    const dropped = run(withAlice, disconnect(2, 2_000))
    expect(connectedOf(run(dropped, post(3)))).toEqual([["alice", true]])
  })

  describe("PostedChat", () => {
    it("takes the author's name from the room, not from the tab", () => {
      expect(chatMessages(run(withAlice, post(2)))).toEqual([
        { id: "m2", authorId: "alice", authorName: "Alice", text: "hi 2", sentAt: 1_002 }
      ])
    })

    it("drops a message from a participant that is not in the room", () => {
      expect(run(withAlice, post(2, "mallory"))).toBe(withAlice)
    })

    it(`keeps the newest ${chatHistoryLimit} messages`, () => {
      let model = withAlice
      for (let n = 1; n <= chatHistoryLimit + 5; n++) model = run(model, post(n + 1))
      expect(model.chat).toHaveLength(chatHistoryLimit)
      expect(model.chat[0]?.message.id).toBe("m7")
    })
  })

  describe("activity", () => {
    const speak = (seq: number, at: number, connectionId = "alice-1") =>
      RoomAction.cases.Spoke.make({ seq, participantId: "alice", connectionId, at })
    const announceStatus = (seq: number, status: Partial<typeof initialMediaStatus>, at: number) =>
      RoomAction.cases.Announced.make({
        seq,
        participantId: "alice",
        connectionId: "alice-1",
        tracks: noPublishedTracks,
        status: { ...initialMediaStatus, ...status },
        at
      })
    const lastActiveAt = (model: RoomModel) => participants(model)[0]?.lastActiveAt
    const unmuted = run(withAlice, announceStatus(2, { audioEnabled: true }, 1_500))

    it("records speech while the microphone is on", () => {
      expect(lastActiveAt(run(unmuted, speak(3, 2_000)))).toBe(2_000)
    })

    it("ignores speech while the microphone is off", () => {
      const muted = run(withAlice, announceStatus(2, { audioEnabled: false }, 1_500))
      expect(run(muted, speak(3, 2_000))).toBe(muted)
    })

    it(`records speech at most once in ${speechResolutionMillis} ms`, () => {
      const spoke = run(unmuted, speak(3, 2_000))
      expect(run(spoke, speak(4, 2_000 + speechResolutionMillis - 1))).toBe(spoke)
      expect(lastActiveAt(run(spoke, speak(4, 2_000 + speechResolutionMillis)))).toBe(2_000 + speechResolutionMillis)
    })

    it("ignores speech from a socket the participant no longer uses", () => {
      const moved = run(unmuted, reconnect(3, "alice-2", 1_800))
      expect(lastActiveAt(run(moved, speak(4, 2_000, "alice-1")))).toBeNull()
    })

    it("records a raised hand, but not a hand that stays up or goes down", () => {
      const raised = run(withAlice, announceStatus(2, { handRaised: true }, 2_000))
      expect(lastActiveAt(raised)).toBe(2_000)
      expect(lastActiveAt(run(raised, announceStatus(3, { handRaised: true, audioEnabled: true }, 3_000)))).toBe(2_000)
      expect(lastActiveAt(run(raised, announceStatus(3, { handRaised: false }, 3_000)))).toBe(2_000)
    })

    it("tells the tabs about the new activity", () => {
      expect(participantsChanged(unmuted, run(unmuted, speak(3, 2_000)))).toBe(true)
    })
  })

  it("ignores actions for an unknown participant", () => {
    const bob = RoomAction.cases.Reconnected.make({ seq: 2, participantId: "bob", connectionId: "bob-1", at: 2_000 })
    expect(run(withAlice, bob)).toBe(withAlice)
  })

  it("ignores a second Joined for the same id", () => {
    expect(run(withAlice, join("alice", "Mallory", 2_000, 2))).toBe(withAlice)
  })
})

describe("canResume", () => {
  it("needs the participant's own token", () => {
    expect(canResume(withAlice, "alice", "token-alice")).toBe(true)
    expect(canResume(withAlice, "alice", "token-bob")).toBe(false)
    expect(canResume(withAlice, "bob", "token-alice")).toBe(false)
  })
})
