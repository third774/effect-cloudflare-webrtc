import { describe, expect, it } from "vitest"
import { isSpike, rootMeanSquare, spikeLevel } from "./voiceActivity.ts"

const constant = (value: number) => Array.from({ length: 512 }, (_, index) => index % 2 === 0 ? value : -value)

describe("voice activity", () => {
  it("gives silence the level 0", () => {
    expect(rootMeanSquare(constant(0))).toBe(0)
    expect(rootMeanSquare([])).toBe(0)
  })

  it("gives a full-scale signal the level 1", () => {
    expect(rootMeanSquare(constant(1))).toBeCloseTo(1)
  })

  it(`counts a sample as a spike from the level ${spikeLevel}`, () => {
    expect(isSpike(constant(spikeLevel / 2))).toBe(false)
    expect(isSpike(constant(spikeLevel))).toBe(true)
  })
})
