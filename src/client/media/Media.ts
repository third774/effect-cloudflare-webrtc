import { type PublishedTracks, type TrackRef } from "#domain/Protocol"
import { Cause, Context, Effect, Layer, Queue, Schema, Stream } from "effect"
import {
  createAudioSink,
  getCamera,
  getMic,
  getScreenshare,
  PartyTracks,
  type TrackMetadata
} from "partytracks/client"
import { combineLatest, map, merge, type Observable, of, startWith, type Subscription } from "rxjs"

export const MediaDevice = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String
})
export type MediaDevice = typeof MediaDevice.Type

// What the browser is capturing and sending right now. It comes from the
// devices, so a component reads it from a Subscription and never sets it.
export const LocalMedia = Schema.Struct({
  microphoneOn: Schema.Boolean,
  cameraOn: Schema.Boolean,
  screensharing: Schema.Boolean,
  microphones: Schema.Array(MediaDevice),
  cameras: Schema.Array(MediaDevice),
  microphoneId: Schema.NullOr(Schema.String),
  cameraId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type LocalMedia = typeof LocalMedia.Type

export type LocalSource = "camera" | "screen"

// Turns an rxjs Observable into a Stream that unsubscribes when the Stream
// ends, so partytracks releases devices and SFU tracks with the Scope.
export const fromObservable = <A>(observable: Observable<A>): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        observable.subscribe({
          next: (value) => {
            Queue.offerUnsafe(queue, value)
          },
          error: (error) => {
            Queue.failCauseUnsafe(queue, Cause.die(error))
          },
          complete: () => {
            Queue.endUnsafe(queue)
          }
        })
      ),
      (subscription) => Effect.sync(() => subscription.unsubscribe())
    )
  )

const toTrackRef = (metadata: TrackMetadata): TrackRef | null =>
  metadata.sessionId !== undefined && metadata.trackName !== undefined
    ? { sessionId: metadata.sessionId, trackName: metadata.trackName }
    : null

const trackKey = (track: TrackRef) => `${track.sessionId}/${track.trackName}`

const toDevices = (devices: ReadonlyArray<MediaDeviceInfo>): ReadonlyArray<MediaDevice> =>
  devices
    .filter((device) => device.deviceId !== "")
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label === "" ? `Device ${index + 1}` : device.label
    }))

const describeError = (error: Error): string =>
  error.name === "NotAllowedError"
    ? "The browser blocked access to your camera or microphone."
    : error.name === "DevicesExhaustedError"
    ? "No working camera or microphone was found."
    : error.message

// Every device and WebRTC concern goes through this service, so components
// see only Schema data, and mounts only the tracks they draw.
export class Media extends Context.Service<Media, {
  readonly local: Stream.Stream<LocalMedia>
  readonly published: Stream.Stream<PublishedTracks>
  readonly setMicrophone: (enabled: boolean) => Effect.Effect<void>
  readonly setCamera: (enabled: boolean) => Effect.Effect<void>
  readonly setScreenshare: (enabled: boolean) => Effect.Effect<void>
  readonly selectMicrophone: (deviceId: string) => Effect.Effect<void>
  readonly selectCamera: (deviceId: string) => Effect.Effect<void>
  readonly localTrack: (source: LocalSource) => Stream.Stream<MediaStreamTrack>
  readonly pull: (track: TrackRef) => Stream.Stream<MediaStreamTrack>
  readonly playAudio: (
    element: HTMLAudioElement,
    tracks: Stream.Stream<ReadonlyArray<TrackRef>>
  ) => Effect.Effect<void>
}>()("calls/Media") {
  static readonly layer = Layer.effect(
    Media,
    Effect.gen(function*() {
      const partyTracks = new PartyTracks()
      const microphone = getMic({ broadcasting: true })
      const camera = getCamera({ broadcasting: true })
      const screenshare = getScreenshare({ audio: true })

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          microphone.disableSource()
          camera.disableSource()
          screenshare.disableSource()
        })
      )

      // partytracks reports a source as broadcasting only while its broadcast
      // track is watched. A source that is off gives a blank track instead,
      // so watching for the service's lifetime keeps no device open.
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          merge(
            microphone.broadcastTrack$,
            camera.broadcastTrack$,
            screenshare.video.broadcastTrack$,
            screenshare.audio.broadcastTrack$
          ).subscribe({ error: (error) => console.error("A media source failed", error) })
        ),
        (subscription) => Effect.sync(() => subscription.unsubscribe())
      )

      let microphones: ReadonlyArray<MediaDeviceInfo> = []
      let cameras: ReadonlyArray<MediaDeviceInfo> = []

      const screensharing$ = combineLatest([
        screenshare.isSourceEnabled$,
        screenshare.video.isBroadcasting$
      ]).pipe(map(([enabled, broadcasting]) => enabled && broadcasting))

      const error$ = merge(microphone.error$, camera.error$, screenshare.video.error$).pipe(
        map(describeError),
        startWith(null)
      )

      const local$ = combineLatest({
        microphoneOn: microphone.isBroadcasting$,
        cameraOn: camera.isBroadcasting$,
        screensharing: screensharing$,
        microphoneDevices: microphone.devices$,
        cameraDevices: camera.devices$,
        microphoneDevice: microphone.activeDevice$.pipe(startWith(null)),
        cameraDevice: camera.activeDevice$.pipe(startWith(null)),
        error: error$
      }).pipe(
        map((state): LocalMedia => {
          microphones = state.microphoneDevices
          cameras = state.cameraDevices
          return {
            microphoneOn: state.microphoneOn,
            cameraOn: state.cameraOn,
            screensharing: state.screensharing,
            microphones: toDevices(state.microphoneDevices),
            cameras: toDevices(state.cameraDevices),
            microphoneId: state.microphoneDevice?.deviceId ?? null,
            cameraId: state.cameraDevice?.deviceId ?? null,
            error: state.error
          }
        })
      )

      const pushed = (track$: Observable<MediaStreamTrack>) =>
        partyTracks.push(track$).pipe(map(toTrackRef), startWith(null))

      const published$ = combineLatest({
        audio: pushed(microphone.broadcastTrack$),
        video: pushed(camera.broadcastTrack$),
        screenVideo: pushed(screenshare.video.broadcastTrack$),
        screenAudio: pushed(screenshare.audio.broadcastTrack$)
      })

      const select = (devices: ReadonlyArray<MediaDeviceInfo>, deviceId: string, apply: (device: MediaDeviceInfo) => void) =>
        Effect.sync(() => {
          const device = devices.find((candidate) => candidate.deviceId === deviceId)
          if (device !== undefined) apply(device)
        })

      const pullTrack = (track: TrackRef) => partyTracks.pull(of({ ...track, location: "remote" as const }))

      // Every remote audio track plays through one element, which partytracks
      // restarts whenever a track joins or leaves it.
      const playAudio = (element: HTMLAudioElement, tracks: Stream.Stream<ReadonlyArray<TrackRef>>) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sink = yield* Effect.acquireRelease(
              Effect.sync(() => createAudioSink({ audioElement: element })),
              (sink) => Effect.sync(() => sink.cleanup())
            )
            const attached = new Map<string, Subscription>()
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                for (const subscription of attached.values()) subscription.unsubscribe()
              })
            )
            yield* Stream.runForEach(tracks, (next) =>
              Effect.sync(() => {
                const wanted = new Map(next.map((track) => [trackKey(track), track]))
                for (const [key, subscription] of attached) {
                  if (!wanted.has(key)) {
                    subscription.unsubscribe()
                    attached.delete(key)
                  }
                }
                for (const [key, track] of wanted) {
                  if (!attached.has(key)) attached.set(key, sink.attach(pullTrack(track)))
                }
              }))
          })
        )

      return Media.of({
        local: fromObservable(local$),
        published: fromObservable(published$),
        setMicrophone: (enabled) =>
          Effect.sync(() => enabled ? microphone.startBroadcasting() : microphone.stopBroadcasting()),
        setCamera: (enabled) => Effect.sync(() => enabled ? camera.startBroadcasting() : camera.stopBroadcasting()),
        setScreenshare: (enabled) =>
          Effect.sync(() => enabled ? screenshare.startBroadcasting() : screenshare.disableSource()),
        selectMicrophone: (deviceId) =>
          Effect.suspend(() => select(microphones, deviceId, (device) => microphone.setPreferredDevice(device))),
        selectCamera: (deviceId) =>
          Effect.suspend(() => select(cameras, deviceId, (device) => camera.setPreferredDevice(device))),
        localTrack: (source) =>
          fromObservable(source === "camera" ? camera.broadcastTrack$ : screenshare.video.broadcastTrack$),
        pull: (track) => fromObservable(pullTrack(track)),
        playAudio
      })
    })
  )
}
