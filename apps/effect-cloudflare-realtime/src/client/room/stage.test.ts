import { initialMediaStatus, noPublishedTracks, type Participant } from "#domain/Protocol"
import { describe, expect, it } from "vitest"
import { arrangeGrid, maxGridTiles, maxRemoteTiles } from "./stage.ts"

const person = (n: number, activity: { lastActiveAt?: number; handRaised?: boolean } = {}): Participant => ({
  id: `p${n}`,
  name: `P${n}`,
  joinedAt: n,
  connected: true,
  tracks: noPublishedTracks,
  status: { ...initialMediaStatus, handRaised: activity.handRaised ?? false },
  lastActiveAt: activity.lastActiveAt ?? null
})

const people = (count: number) => Array.from({ length: count }, (_, index) => person(index + 1))

const ids = (...numbers: ReadonlyArray<number>) => numbers.map((n) => `p${n}`)

// Changes some participants of a list, and keeps the others.
const update = (list: ReadonlyArray<Participant>, ...changed: ReadonlyArray<Participant>) =>
  list.map((participant) => changed.find((next) => next.id === participant.id) ?? participant)

describe("arrangeGrid", () => {
  it(`shows all other participants while the room has at most ${maxGridTiles}`, () => {
    expect(arrangeGrid([], people(maxGridTiles - 1))).toEqual(ids(1, 2, 3, 4, 5, 6, 7, 8))
  })

  it(`shows ${maxRemoteTiles} other participants in a larger room`, () => {
    expect(arrangeGrid([], people(maxGridTiles))).toEqual(ids(1, 2, 3, 4, 5, 6, 7))
    expect(arrangeGrid([], people(20))).toHaveLength(maxRemoteTiles)
  })

  it("shows the most recently active participants first", () => {
    const list = update(people(12), person(10, { lastActiveAt: 5 }), person(11, { lastActiveAt: 9 }))
    expect(arrangeGrid([], list)).toEqual(ids(11, 10, 1, 2, 3, 4, 5))
  })

  it("puts an active participant in the slot of the least active one, and moves no other tile", () => {
    const before = arrangeGrid([], people(10))
    expect(before).toEqual(ids(1, 2, 3, 4, 5, 6, 7))

    const list = update(people(10), ...[2, 3, 4, 5, 6, 7].map((n) => person(n, { lastActiveAt: 100 + n })))
    expect(arrangeGrid(before, list)).toEqual(before)
    expect(arrangeGrid(before, update(list, person(9, { lastActiveAt: 200 })))).toEqual(ids(9, 2, 3, 4, 5, 6, 7))
  })

  it("does not swap participants that are equally inactive", () => {
    const before = arrangeGrid([], people(12))
    expect(arrangeGrid(before, people(12))).toEqual(before)
  })

  it("keeps a participant with a raised hand in the grid", () => {
    const before = arrangeGrid([], people(10))
    const list = update(
      people(10),
      person(1, { lastActiveAt: 1, handRaised: true }),
      ...[2, 3, 4, 5, 6, 7].map((n) => person(n, { lastActiveAt: 100 + n }))
    )
    const after = arrangeGrid(before, update(list, person(9, { lastActiveAt: 200 })))
    expect(after).toEqual(ids(1, 9, 3, 4, 5, 6, 7))
  })

  it("gives the slot of a participant that left to the best one that waits", () => {
    const list = update(people(12), person(11, { lastActiveAt: 5 }))
    const before = arrangeGrid([], list)
    expect(before).toEqual(ids(11, 1, 2, 3, 4, 5, 6))

    const after = arrangeGrid(before, list.filter((participant) => participant.id !== "p3"))
    expect(after).toEqual(ids(11, 1, 2, 7, 4, 5, 6))
  })

  it("adds a new participant after the others while all fit", () => {
    const before = arrangeGrid([], people(3))
    expect(arrangeGrid(before, [...people(3), person(4)])).toEqual(ids(1, 2, 3, 4))
  })

  it("keeps the order of the remaining tiles when a participant leaves a small room", () => {
    const before = arrangeGrid([], people(4))
    expect(arrangeGrid(before, people(4).filter((participant) => participant.id !== "p2"))).toEqual(ids(1, 3, 4))
  })

  it(`removes the least active participant when the room grows past ${maxGridTiles}`, () => {
    const list = update(people(8), person(4, { lastActiveAt: 1 }), person(5, { lastActiveAt: 2 }))
    const before = arrangeGrid([], list)
    expect(before).toEqual(ids(5, 4, 1, 2, 3, 6, 7, 8))

    expect(arrangeGrid(before, [...list, person(9)])).toEqual(ids(5, 4, 1, 2, 3, 6, 7))
  })
})
