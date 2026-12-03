import { Effect, Queue, RcRef, Schedule, type Scope, Stream } from "effect"

// How often the level of the audio is measured.
const sampleIntervalMillis = 50

// The root mean square of the samples, from 0 for silence to 1 for full
// scale. Speech near a microphone is about 0.03 to 0.3.
export const rootMeanSquare = (samples: ArrayLike<number>): number => {
  if (samples.length === 0) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index] ?? 0
    sum += sample * sample
  }
  return Math.sqrt(sum / samples.length)
}

// The level from which a sample is loud: about -34 dBFS.
export const loudLevel = 0.02

export const isLoud = (level: number): boolean => level >= loudLevel

// Speech starts after this number of loud samples in a row, so that a click
// does not start it.
export const speechStartSamples = 2

// Speech stops after this number of quiet samples in a row, so that the
// pauses between words do not stop it.
export const speechEndSamples = 16

// `run` counts the samples in a row that disagree with `speaking`.
export interface VoiceState {
  readonly speaking: boolean
  readonly run: number
}

export const initialVoiceState: VoiceState = { speaking: false, run: 0 }

export const nextVoiceState = (state: VoiceState, level: number): VoiceState => {
  if (isLoud(level) === state.speaking) return { speaking: state.speaking, run: 0 }
  const run = state.run + 1
  const limit = state.speaking ? speechEndSamples : speechStartSamples
  return run >= limit ? { speaking: !state.speaking, run: 0 } : { speaking: state.speaking, run }
}

// True while the levels show speech. It emits only changes, and starts with
// false.
export const voiceActivity = (levels: Stream.Stream<number>): Stream.Stream<boolean> =>
  levels.pipe(
    Stream.mapAccum(() => initialVoiceState, (state: VoiceState, level: number) => {
      const next = nextVoiceState(state, level)
      return [next, [next.speaking]] as const
    }),
    Stream.prepend([false]),
    Stream.changes
  )

export interface AudioMeter {
  // The level of the track's audio at each sample, while the stream runs.
  // The audio goes to an analyser only, so it does not play.
  readonly levels: (track: MediaStreamTrack) => Stream.Stream<number>
}

// All measurements share one AudioContext. The meter makes it at the first
// measurement and closes it after the last one.
export const makeAudioMeter: Effect.Effect<AudioMeter, never, Scope.Scope> = Effect.gen(function*() {
  const context = yield* RcRef.make({
    acquire: Effect.acquireRelease(
      Effect.sync(() => new AudioContext()),
      (context) =>
        Effect.sync(() => {
          context.close().catch(() => {})
        })
    )
  })

  const levels = (track: MediaStreamTrack) =>
    Stream.callback<number>((queue) =>
      Effect.gen(function*() {
        const audio = yield* RcRef.get(context)
        const analyser = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const source = audio.createMediaStreamSource(new MediaStream([track]))
            const analyser = audio.createAnalyser()
            analyser.fftSize = 1024
            source.connect(analyser)
            if (audio.state === "suspended") {
              audio.resume().catch(() => {
                // The browser starts the context after the next user gesture.
              })
            }
            return { source, analyser }
          }),
          ({ source }) => Effect.sync(() => source.disconnect())
        ).pipe(Effect.map(({ analyser }) => analyser))
        const samples = new Float32Array(analyser.fftSize)
        yield* Effect.sync(() => {
          analyser.getFloatTimeDomainData(samples)
          Queue.offerUnsafe(queue, rootMeanSquare(samples))
        }).pipe(
          Effect.repeat(Schedule.spaced(sampleIntervalMillis)),
          Effect.forkScoped
        )
      })
    )

  return { levels }
})
