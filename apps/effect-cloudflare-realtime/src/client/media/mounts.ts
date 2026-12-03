import { TrackRef } from "#domain/Protocol"
import { Component, Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"
import { Media } from "./Media.ts"

const sameTrack = (a: { readonly track: TrackRef }, b: { readonly track: TrackRef }) =>
  a.track.sessionId === b.track.sessionId && a.track.trackName === b.track.trackName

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
