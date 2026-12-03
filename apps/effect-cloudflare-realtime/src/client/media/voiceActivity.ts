import { Effect, Queue, Schedule, Stream } from "effect"

// How often the level of the audio is measured.
const sampleIntervalMillis = 100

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

// The level above which a sample counts as a spike: about -34 dBFS.
export const spikeLevel = 0.02

export const isSpike = (samples: ArrayLike<number>): boolean => rootMeanSquare(samples) >= spikeLevel

// Emits once for each sample of the track's audio that is a spike. The
// audio goes to an analyser only, so it does not play.
export const voiceSpikes = (track: MediaStreamTrack): Stream.Stream<void> =>
  Stream.callback<void>((queue) =>
    Effect.gen(function*() {
      const { analyser } = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const context = new AudioContext()
          const analyser = context.createAnalyser()
          analyser.fftSize = 1024
          context.createMediaStreamSource(new MediaStream([track])).connect(analyser)
          context.resume().catch(() => {
            // The browser starts the context after the next user gesture.
          })
          return { context, analyser }
        }),
        ({ context }) =>
          Effect.sync(() => {
            context.close().catch(() => {})
          })
      )
      const samples = new Float32Array(analyser.fftSize)
      yield* Effect.sync(() => {
        analyser.getFloatTimeDomainData(samples)
        if (isSpike(samples)) Queue.offerUnsafe(queue, undefined)
      }).pipe(
        Effect.repeat(Schedule.spaced(sampleIntervalMillis)),
        Effect.forkScoped
      )
    })
  )
