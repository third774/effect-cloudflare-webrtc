import { describe, expect, it } from "vitest"
import { noSize, placeTiles, tileGap } from "./layout.ts"

const placements = (width: number, height: number, count: number) =>
  placeTiles({ width, height }, Array.from({ length: count }, (_, index) => index)).map(({ placement }) => placement)

describe("placeTiles", () => {
  it("keeps the items in sequence", () => {
    expect(placeTiles({ width: 1200, height: 700 }, ["a", "b", "c"]).map(({ item }) => item)).toEqual(["a", "b", "c"])
  })

  it("makes 16:9 tiles that stay in the area", () => {
    for (const count of [1, 2, 3, 5, 9]) {
      for (const tile of placements(1200, 700, count)) {
        expect(tile.height / tile.width).toBeCloseTo(9 / 16)
        expect(tile.left).toBeGreaterThanOrEqual(tileGap - 0.001)
        expect(tile.top).toBeGreaterThanOrEqual(tileGap - 0.001)
        expect(tile.left + tile.width).toBeLessThanOrEqual(1200 - tileGap + 0.001)
        expect(tile.top + tile.height).toBeLessThanOrEqual(700 - tileGap + 0.001)
      }
    }
  })

  it("puts two tiles side by side in a wide area and on top of each other in a tall area", () => {
    const [wideFirst, wideSecond] = placements(1600, 500, 2)
    expect(wideFirst?.top).toBe(wideSecond?.top)
    const [tallFirst, tallSecond] = placements(500, 1200, 2)
    expect(tallFirst?.left).toBe(tallSecond?.left)
  })

  it("centers the tiles of an incomplete last row", () => {
    const tiles = placements(1200, 700, 3)
    const last = tiles[2]
    expect(last).toBeDefined()
    if (last === undefined) return
    expect(last.left + last.width / 2).toBeCloseTo(600)
  })

  it("gives tiles no size before the area is measured", () => {
    expect(placeTiles(noSize, ["a"]).map(({ placement }) => placement.width)).toEqual([0])
  })
})
