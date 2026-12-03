import type { Participant } from "#domain/Protocol"

// The most camera tiles that the grid shows, the tab's own tile included.
export const maxGridTiles = 9

// In a room with more participants than `maxGridTiles`, the grid shows the
// own tile, this many other participants, and one tile for all the others.
export const maxRemoteTiles = maxGridTiles - 2

// A raised hand ranks above any speech, so that a participant whose hand
// is up stays in the grid. Then the most recent activity ranks first.
const outranks = (a: Participant, b: Participant): boolean =>
  a.status.handRaised !== b.status.handRaised
    ? a.status.handRaised
    : (a.lastActiveAt ?? -Infinity) > (b.lastActiveAt ?? -Infinity)

// The best first. Of two that rank the same, the one that joined first.
const byRank = (a: Participant, b: Participant): number =>
  outranks(a, b) ? -1 : outranks(b, a) ? 1 : a.joinedAt - b.joinedAt

const lowestIndex = (slots: ReadonlyArray<Participant>): number =>
  slots.reduce((lowest, participant, index) => {
    const current = slots[lowest]
    return current !== undefined && byRank(participant, current) > 0 ? index : lowest
  }, 0)

// The ids of the other participants that have a tile in the grid, in the
// order of their tiles. `previous` is the result for the last participant
// list, so that each tile keeps its place:
//
// - A participant that stays in the grid keeps its slot.
// - The slot of a participant that left goes to the best participant that
//   waits, if one waits.
// - A participant that waits takes the slot of the lowest participant in
//   the grid only when it ranks higher. Two that rank the same do not
//   change places.
export const arrangeGrid = (
  previous: ReadonlyArray<string>,
  remote: ReadonlyArray<Participant>
): ReadonlyArray<string> => {
  const capacity = remote.length + 1 <= maxGridTiles ? remote.length : maxRemoteTiles
  const byId = new Map(remote.map((participant) => [participant.id, participant]))
  const placed = new Set(previous)
  const waiting = remote.filter((participant) => !placed.has(participant.id)).sort(byRank)
  const take = (): ReadonlyArray<Participant> => {
    const next = waiting.shift()
    return next === undefined ? [] : [next]
  }
  const wait = (participant: Participant) => {
    waiting.push(participant)
    waiting.sort(byRank)
  }

  const slots = previous.flatMap((id) => {
    const participant = byId.get(id)
    return participant === undefined ? take() : [participant]
  })
  while (slots.length < capacity && waiting.length > 0) slots.push(...take())
  // The room grew past `maxGridTiles`, so the grid loses a slot.
  while (slots.length > capacity) {
    const [lowest] = slots.splice(lowestIndex(slots), 1)
    if (lowest !== undefined) wait(lowest)
  }
  for (let best = waiting[0]; best !== undefined; best = waiting[0]) {
    const index = lowestIndex(slots)
    const lowest = slots[index]
    if (lowest === undefined || !outranks(best, lowest)) break
    waiting.shift()
    slots[index] = best
    wait(lowest)
  }
  return slots.map((participant) => participant.id)
}
