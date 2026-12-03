import { TrackRef } from "#domain/Protocol"
import { Component, Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"
import { Media } from "./Media.ts"

const isSameTrack = (a: TrackRef, b: TrackRef) => a.sessionId === b.sessionId && a.trackName === b.trackName

const sameTrack = (a: { readonly track: TrackRef }, b: { readonly track: TrackRef }) => isSameTrack(a.track, b.track)

const gestures = ["pointerdown", "keydown"] as const

// Starts playback once the media is ready. When the browser refuses to play
// before the user has interacted with the page, it tries again on the next
// press or key.
const keepPlaying = (node: HTMLMediaElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const attempt = () => {
        if (!node.paused || node.srcObject === null) return
        node.play().catch(() => {
          for (const gesture of gestures) document.addEventListener(gesture, attempt, { once: true })
        })
      }
      node.addEventListener("loadedmetadata", attempt)
      return attempt
    }),
    (attempt) =>
      Effect.sync(() => {
        node.removeEventListener("loadedmetadata", attempt)
        for (const gesture of gestures) document.removeEventListener(gesture, attempt)
        node.srcObject = null
      })
  )

// Plays each track the stream gives on the element, until the element goes.
const play = (node: HTMLMediaElement, tracks: Stream.Stream<MediaStreamTrack, never, Media>) =>
  Effect.scoped(
    Effect.gen(function*() {
      const attempt = yield* keepPlaying(node)
      yield* Stream.runForEach(tracks, (track) =>
        Effect.sync(() => {
          node.srcObject = new MediaStream([track])
          attempt()
        }))
    })
  ).pipe(Effect.as(Component.noop))

const pulled = (changes: Stream.Stream<{ readonly track: TrackRef }>) =>
  Stream.unwrap(
    Effect.map(Media, (media) =>
      changes.pipe(
        Stream.changesWith(sameTrack),
        Stream.switchMap(({ track }) => media.pull(track))
      ))
  )

export const ShowLocalVideo = Mount.make(
  "ShowLocalVideo",
  { args: { source: Schema.Literals(["camera", "screen"]) } },
  (node: HTMLVideoElement, { source }) =>
    play(node, Stream.unwrap(Effect.map(Media, (media) => media.localTrack(source))))
)

export const ShowRemoteVideo = Mount.make(
  "ShowRemoteVideo",
  { args: { track: TrackRef } },
  (node: HTMLVideoElement, _args, changes) => play(node, pulled(changes))
)

export const PlayRemoteAudio = Mount.make(
  "PlayRemoteAudio",
  { args: { tracks: Schema.Array(TrackRef) } },
  (node: HTMLAudioElement, _args, changes) =>
    Effect.flatMap(Media, (media) => media.playAudio(node, Stream.map(changes, ({ tracks }) => tracks))).pipe(
      Effect.as(Component.noop)
    )
)

// Gives the element the CSS property `--voice-level`, from 0 to 1, until the
// element goes. The value changes up to 20 times a second, so it goes to the
// element and not through a model.
const showVoiceLevel = (node: HTMLElement, meter: Stream.Stream<number, never, Media>) =>
  Stream.runForEach(meter, (level) =>
    Effect.sync(() => {
      node.style.setProperty("--voice-level", String(level))
    })).pipe(Effect.as(Component.noop))

export const ShowOwnVoiceLevel = Mount.make(
  "ShowOwnVoiceLevel",
  {},
  (node: HTMLElement) => showVoiceLevel(node, Stream.unwrap(Effect.map(Media, (media) => media.localVoiceMeter)))
)

// `track` is null while the participant sends no audio.
export const ShowRemoteVoiceLevel = Mount.make(
  "ShowRemoteVoiceLevel",
  { args: { track: Schema.NullOr(TrackRef) } },
  (node: HTMLElement, _args, changes) =>
    showVoiceLevel(
      node,
      Stream.unwrap(
        Effect.map(Media, (media) =>
          changes.pipe(
            Stream.map(({ track }) => track),
            Stream.changesWith((a, b) => a === null || b === null ? a === b : isSameTrack(a, b)),
            Stream.switchMap((track) => track === null ? Stream.succeed(0) : media.remoteVoiceMeter(track))
          ))
      )
    )
)
