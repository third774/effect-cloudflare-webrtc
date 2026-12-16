import { type PublishedTracks, speechReportIntervalMillis, type TrackRef } from "#domain/Protocol"
import { Context, Effect, FiberMap, Layer, Schema, Stream, SubscriptionRef } from "effect"
import {
  AudioSink,
  MediaSources,
  type DeviceSource as InputDevice,
  MediaDevices,
  RealtimeClient,
  ScreenShareSource,
  type SourceError,
  type TrackMetadata,
  type TransformFailed
} from "effect-cloudflare-webrtc/effect/client"
import { type LinkSample, summarize } from "./networkQuality.ts"
import { isLoud, makeAudioMeter, voiceActivity, voiceMeter } from "./voiceActivity.ts"

export const MediaDevice = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String
})
export type MediaDevice = typeof MediaDevice.Type

// What the browser is capturing and sending right now. It comes from the
// devices, so a component reads it from a Subscription and never sets it.
export const LocalMedia = Schema.Struct({
  startingCamera: Schema.Boolean,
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

const toTrackRef = (metadata: TrackMetadata): TrackRef => ({
  sessionId: metadata.sessionId,
  trackName: metadata.trackName
})

const trackKey = (track: TrackRef) => `${track.sessionId}/${track.trackName}`

const toDevices = (devices: ReadonlyArray<MediaDeviceInfo>): ReadonlyArray<MediaDevice> =>
  devices
    .filter((device) => device.deviceId !== "")
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label === "" ? `Device ${index + 1}` : device.label
    }))

const describeError = (error: SourceError | TransformFailed): string => {
  switch (error._tag) {
    case "MediaAccessError":
      return error.errorName === "NotAllowedError"
        ? "The browser blocked access to your camera or microphone."
        : error.message
    case "DevicesExhausted":
      return "No working camera or microphone was found."
    case "TransformFailed":
      return "A camera or microphone track could not be processed."
  }
}

const select = (device: InputDevice, deviceId: string) =>
  Effect.flatMap(device.availableDevices.get, (devices) => {
    const match = devices.find((candidate) => candidate.deviceId === deviceId)
    return match === undefined ? Effect.void : device.setPreferredDevice(match)
  })

// Every device and WebRTC concern goes through this service, so components
// see only Schema data, and mounts only the tracks they draw.
export class Media extends Context.Service<Media, {
  readonly local: Stream.Stream<LocalMedia>
  readonly published: Stream.Stream<PublishedTracks>
  readonly acquireDevices: Effect.Effect<void>
  readonly setMicrophone: (enabled: boolean) => Effect.Effect<void>
  readonly setCamera: (enabled: boolean) => Effect.Effect<void>
  readonly setScreenshare: (enabled: boolean) => Effect.Effect<void>
  readonly selectMicrophone: (deviceId: string) => Effect.Effect<void>
  readonly selectCamera: (deviceId: string) => Effect.Effect<void>
  // Emits when the audio that the tab sends gets loud, at most once in
  // `speechReportIntervalMillis`. It never emits while the microphone is
  // muted.
  readonly speech: Stream.Stream<void>
  // True while the user speaks into the microphone, also while it is muted.
  readonly localVoice: Stream.Stream<boolean>
  // True while a remote audio track has speech. The track is pulled while
  // the stream runs.
  readonly remoteVoice: (track: TrackRef) => Stream.Stream<boolean>
  // The value of the speaking indicator, from 0 to 1, for the microphone
  // and for a remote audio track. See `voiceMeter`.
  readonly localVoiceMeter: Stream.Stream<number>
  readonly remoteVoiceMeter: (track: TrackRef) => Stream.Stream<number>
  // A sample of the connection to the SFU every 2 seconds, while a session
  // is open.
  readonly link: Stream.Stream<LinkSample>
  // False while the connection to the SFU is down or is made again.
  readonly mediaConnected: Stream.Stream<boolean>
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
      const realtime = yield* RealtimeClient
      const mediaDevices = yield* MediaDevices
      // In dev mode, the microphone starts muted, so that tabs on one
      // computer do not send each other echoes.
      const devices = yield* MediaSources.make({
        microphone: { broadcasting: !import.meta.env.DEV },
        camera: { broadcasting: true }
      })
      const { microphone, camera } = devices
      const accessError = yield* SubscriptionRef.make<string | null>(null)
      const reportAccessError = (action: typeof devices.acquire) => SubscriptionRef.set(accessError, null).pipe(
        Effect.andThen(action),
        Effect.catch(error => SubscriptionRef.set(accessError, describeError(error)))
      )
      const screenshare = yield* ScreenShareSource.make({ audio: true })
      const meter = yield* makeAudioMeter

      // The package reports a source as broadcasting only while its broadcast
      // track has a consumer. A source that is off gives a fallback track
      // instead, so a consumer for the service's lifetime keeps no device
      // open.
      yield* Stream.mergeAll([
        microphone.broadcastTrack,
        camera.broadcastTrack,
        screenshare.video.broadcastTrack,
        screenshare.audio.broadcastTrack
      ], { concurrency: "unbounded" }).pipe(Stream.runDrain, Effect.forkScoped)

      const screensharing = Stream.zipLatestWith(
        screenshare.isEnabled.changes,
        screenshare.video.isBroadcasting.changes,
        (enabled, broadcasting) => enabled && broadcasting
      )

      const sourceErrors = Stream.mergeAll([microphone.errors, camera.errors, screenshare.video.errors], {
        concurrency: "unbounded"
      }).pipe(Stream.map(describeError), Stream.prepend([null]))

      const error = Stream.merge(sourceErrors, SubscriptionRef.changes(accessError))
      const local = Stream.zipLatestAll(
        camera.isAcquiring.changes,
        microphone.isBroadcasting.changes,
        camera.isBroadcasting.changes,
        screensharing,
        microphone.availableDevices.changes,
        camera.availableDevices.changes,
        microphone.activeDevice.changes,
        camera.activeDevice.changes,
        error
      ).pipe(
        Stream.map((
          [startingCamera, microphoneOn, cameraOn, screensharing, microphones, cameras, microphoneDevice, cameraDevice, error]
        ): LocalMedia => ({
          startingCamera,
          microphoneOn,
          cameraOn,
          screensharing,
          microphones: toDevices(microphones),
          cameras: toDevices(cameras),
          microphoneId: microphoneDevice?.deviceId ?? null,
          cameraId: cameraDevice?.deviceId ?? null,
          error
        }))
      )

      // The track is published while the stream runs.
      const pushed = (track: typeof camera.broadcastTrack) =>
        Stream.unwrap(Effect.map(realtime.push(track), (handle) => handle.metadata)).pipe(
          Stream.map(toTrackRef),
          Stream.prepend([null])
        )

      const published = Stream.zipLatestAll(
        pushed(microphone.broadcastTrack),
        pushed(camera.broadcastTrack),
        pushed(screenshare.video.broadcastTrack),
        pushed(screenshare.audio.broadcastTrack)
      ).pipe(
        Stream.map(([audio, video, screenVideo, screenAudio]): PublishedTracks => ({
          audio,
          video,
          screenVideo,
          screenAudio
        }))
      )

      // The broadcast track is the track that the other participants hear.
      // While the microphone is muted, it is a silent track, and no track is
      // measured.
      const speech = microphone.isBroadcasting.changes.pipe(
        Stream.switchMap((broadcasting) =>
          broadcasting
            ? microphone.broadcastTrack.pipe(Stream.switchMap(meter.levels), Stream.filter(isLoud), Stream.as(undefined))
            : Stream.empty
        ),
        Stream.rechunk(1),
        Stream.throttle({ cost: () => 1, units: 1, duration: speechReportIntervalMillis, strategy: "enforce" })
      )

      // The local monitor track is the microphone's track also while the
      // broadcast is stopped, so it shows speech while the user is muted.
      const localLevels = Stream.switchMap(microphone.localMonitorTrack, meter.levels)

      const mediaConnected = realtime.sessionState.changes.pipe(
        Stream.map((session) => {
          switch (session._tag) {
            case "Idle":
            case "Connecting":
              return true
            case "Open":
              return session.connectionState !== "disconnected" && session.connectionState !== "failed"
            case "Reconnecting":
            case "Failed":
              return false
          }
        }),
        Stream.changes
      )

      // The track is pulled while the stream runs.
      const pull = (track: TrackRef) =>
        Stream.unwrap(
          Effect.map(realtime.pull({ ...track, location: "remote" }), (handle) => handle.track)
        )

      const remoteLevels = (track: TrackRef) => Stream.switchMap(pull(track), meter.levels)

      // Every remote audio track plays through one element. Each track is
      // pulled while it is in the latest list.
      const playAudio = (element: HTMLAudioElement, tracks: Stream.Stream<ReadonlyArray<TrackRef>>) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sink = yield* AudioSink.make({ audioElement: element }).pipe(
              Effect.provideService(MediaDevices, mediaDevices)
            )
            const attached = yield* FiberMap.make<string>()
            const play = (track: TrackRef) => Effect.scoped(Effect.andThen(sink.attach(pull(track)), Effect.never))
            yield* Stream.runForEach(tracks, (next) =>
              Effect.gen(function*() {
                const wanted = new Map(next.map((track) => [trackKey(track), track]))
                const stale = Array.from(attached, ([key]) => key).filter((key) => !wanted.has(key))
                for (const key of stale) yield* FiberMap.remove(attached, key)
                for (const [key, track] of wanted) {
                  yield* FiberMap.run(attached, key, play(track), { onlyIfMissing: true })
                }
              }))
          })
        )

      return Media.of({
        local,
        published,
        acquireDevices: reportAccessError(devices.acquire),
        setMicrophone: (enabled) => enabled
          ? reportAccessError(microphone.startBroadcasting)
          : microphone.stopBroadcasting,
        setCamera: (enabled) => enabled
          ? reportAccessError(camera.startBroadcasting)
          : camera.stopBroadcasting,
        setScreenshare: (enabled) => enabled ? screenshare.startBroadcasting : screenshare.disable,
        selectMicrophone: (deviceId) => select(microphone, deviceId),
        selectCamera: (deviceId) => select(camera, deviceId),
        speech,
        localVoice: voiceActivity(localLevels),
        remoteVoice: (track) => voiceActivity(remoteLevels(track)),
        localVoiceMeter: voiceMeter(localLevels),
        remoteVoiceMeter: (track) => voiceMeter(remoteLevels(track)),
        link: realtime.stats().pipe(Stream.map(summarize)),
        mediaConnected,
        localTrack: (source) => source === "camera" ? camera.broadcastTrack : screenshare.video.broadcastTrack,
        pull,
        playAudio
      })
    })
  ).pipe(Layer.provide(RealtimeClient.layerBrowser()))
}
