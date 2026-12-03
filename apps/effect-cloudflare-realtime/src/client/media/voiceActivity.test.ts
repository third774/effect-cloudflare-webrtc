import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  initialVoiceState,
  isLoud,
  loudLevel,
  nextVoiceState,
  rootMeanSquare,
  speechEndSamples,
  speechStartSamples,
  voiceActivity
} from "./voiceActivity.ts"

const constant = (value: number) => Array.from({ length: 512 }, (_, index) => index % 2 === 0 ? value : -value)

const loud = loudLevel * 2
const quiet = loudLevel / 2

const repeat = (level: number, count: number) => Array.from({ length: count }, () => level)

const run = (levels: ReadonlyArray<number>) =>
  levels.reduce(nextVoiceState, initialVoiceState).speaking

const activity = (levels: ReadonlyArray<number>) =>
  Effect.runPromise(Stream.runCollect(voiceActivity(Stream.fromIterable(levels))))

describe("voice activity", () => {
  it("gives silence the level 0", () => {
    expect(rootMeanSquare(constant(0))).toBe(0)
    expect(rootMeanSquare([])).toBe(0)
  })

  it("gives a full-scale signal the level 1", () => {
    expect(rootMeanSquare(constant(1))).toBeCloseTo(1)
  })

  it(`counts a sample as loud from the level ${loudLevel}`, () => {
    expect(isLoud(rootMeanSquare(constant(loudLevel / 2)))).toBe(false)
    expect(isLoud(rootMeanSquare(constant(loudLevel)))).toBe(true)
  })

  it(`starts speech after ${speechStartSamples} loud samples in a row`, () => {
    expect(run(repeat(loud, speechStartSamples - 1))).toBe(false)
    expect(run(repeat(loud, speechStartSamples))).toBe(true)
    expect(run([loud, quiet, loud, quiet])).toBe(false)
  })

  it(`stops speech after ${speechEndSamples} quiet samples in a row`, () => {
    const speaking = repeat(loud, speechStartSamples)
    expect(run([...speaking, ...repeat(quiet, speechEndSamples - 1)])).toBe(true)
    expect(run([...speaking, ...repeat(quiet, speechEndSamples)])).toBe(false)
  })

  it("keeps speech through a short pause", () => {
    const pause = repeat(quiet, speechEndSamples - 1)
    expect(run([...repeat(loud, speechStartSamples), ...pause, loud, ...pause])).toBe(true)
  })

  it("emits false first, then only the changes", async () => {
    const levels = [
      ...repeat(quiet, 3),
      ...repeat(loud, speechStartSamples + 3),
      ...repeat(quiet, speechEndSamples + 3)
    ]
    expect(await activity(levels)).toEqual([false, true, false])
    expect(await activity([])).toEqual([false])
  })
})
