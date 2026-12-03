import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  fullDecibels,
  initialVoiceState,
  isLoud,
  loudLevel,
  meterLevel,
  meterRelease,
  nextMeter,
  nextVoiceState,
  quietDecibels,
  rootMeanSquare,
  speechEndSamples,
  speechStartSamples,
  voiceActivity,
  voiceMeter
} from "./voiceActivity.ts"

const constant = (value: number) => Array.from({ length: 512 }, (_, index) => index % 2 === 0 ? value : -value)

const loud = loudLevel * 2
const quiet = loudLevel / 2

const repeat = (level: number, count: number) => Array.from({ length: count }, () => level)

const run = (levels: ReadonlyArray<number>) =>
  levels.reduce(nextVoiceState, initialVoiceState).speaking

const activity = (levels: ReadonlyArray<number>) =>
  Effect.runPromise(Stream.runCollect(voiceActivity(Stream.fromIterable(levels))))

const fromDecibels = (decibels: number) => 10 ** (decibels / 20)

const meter = (levels: ReadonlyArray<number>) =>
  Effect.runPromise(Stream.runCollect(voiceMeter(Stream.fromIterable(levels))))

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

describe("voice meter", () => {
  it(`is empty at ${quietDecibels} dBFS and below`, () => {
    expect(meterLevel(0)).toBe(0)
    expect(meterLevel(fromDecibels(quietDecibels))).toBeCloseTo(0)
    expect(meterLevel(fromDecibels(quietDecibels - 20))).toBe(0)
  })

  it(`is full at ${fullDecibels} dBFS and above, so speech fills it without a shout`, () => {
    expect(meterLevel(fromDecibels(fullDecibels))).toBeCloseTo(1)
    expect(meterLevel(1)).toBe(1)
  })

  it("is linear in decibels between the two", () => {
    expect(meterLevel(fromDecibels((quietDecibels + fullDecibels) / 2))).toBeCloseTo(0.5)
  })

  it("shows the start of speech below the middle of the scale", () => {
    expect(meterLevel(loudLevel)).toBeGreaterThan(0.25)
    expect(meterLevel(loudLevel)).toBeLessThan(0.75)
  })

  it("goes up to a louder sample at once", () => {
    expect(nextMeter(0, 1)).toBe(1)
    expect(nextMeter(0.2, fromDecibels((quietDecibels + fullDecibels) / 2))).toBeCloseTo(0.5)
  })

  it("settles down slowly after the voice goes quiet", () => {
    expect(nextMeter(1, 0)).toBe(meterRelease)
    const settled = repeat(0, 6).reduce(nextMeter, 1)
    expect(settled).toBeGreaterThan(0)
    expect(settled).toBeLessThan(0.05)
  })

  it("emits only changes of at least a hundredth", async () => {
    expect(await meter([0, 0, 0])).toEqual([0])
    expect(await meter([1, 1, 0])).toEqual([0, 1, meterRelease])
  })
})
