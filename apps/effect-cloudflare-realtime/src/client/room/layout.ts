import { Schema } from "effect"
import { createGrid } from "good-grid"

export const Size = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number
})
export type Size = typeof Size.Type

export const noSize: Size = { width: 0, height: 0 }

export interface Placement {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly height: number
}

// The space between two tiles, and between the tiles and the edge of the
// area, in CSS pixels.
export const tileGap = 12

// Places each item in a 16:9 tile, as large as the area permits, with the
// tiles of an incomplete last row centered.
export const placeTiles = <A>(
  area: Size,
  items: ReadonlyArray<A>
): ReadonlyArray<{ readonly item: A; readonly placement: Placement }> => {
  const grid = createGrid({ dimensions: area, count: items.length, aspectRatio: "16:9", gap: tileGap })
  // `getPosition` counts the tiles it has placed, so it must see each index
  // once, in sequence.
  return items.map((item, index) => ({
    item,
    placement: { ...grid.getPosition(index), width: grid.width, height: grid.height }
  }))
}
