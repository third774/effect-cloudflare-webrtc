import { DisplayName, RoomId } from "#domain/Protocol"
import { Command, Component, Head, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Input, Toggle } from "@effect/ui-kit"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon } from "../../components/Icon.ts"
import { LocalMedia, Media, type MediaDevice } from "../../media/Media.ts"
import { ShowLocalVideo } from "../../media/mounts.ts"
import { AppNavigation } from "../../navigation.ts"
import { Call } from "../../room/components/Call.ts"
import { NameStore } from "../../room/NameStore.ts"

export const RoomPageMessage = UiSchema.TaggedEnum({
  CompletedLoadSavedName: { name: Schema.String },
  ChangedLocalMedia: { local: LocalMedia },
  UpdatedName: { value: Schema.String },
  ToggledMicrophone: { pressed: Schema.Boolean },
  ToggledCamera: { pressed: Schema.Boolean },
  PickedMicrophone: { deviceId: Schema.String },
  PickedCamera: { deviceId: Schema.String },
  SubmittedJoinForm: {},
  RequestedCallMicrophone: { enabled: Schema.Boolean },
  RequestedCallCamera: { enabled: Schema.Boolean },
  RequestedCallScreenshare: { enabled: Schema.Boolean },
  LeftCall: {}
})

export class LoadSavedName extends Command.Service<LoadSavedName>()("rooms/LoadSavedName", {
  success: RoomPageMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const names = yield* NameStore
      return () => Effect.map(names.load, (name) => RoomPageMessage.CompletedLoadSavedName({ name }))
    })
  )
}

export class SaveName extends Command.Service<SaveName>()("rooms/SaveName", {
  args: { name: Schema.String }
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const names = yield* NameStore
      return ({ name }) => names.save(name)
    })
  )
}

const MediaDeviceKind = Schema.Literals(["microphone", "camera", "screen"])

export class SetMediaEnabled extends Command.Service<SetMediaEnabled>()("rooms/SetMediaEnabled", {
  args: { kind: MediaDeviceKind, enabled: Schema.Boolean },
  mode: "switch",
  group: ["kind"]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const media = yield* Media
      return ({ enabled, kind }) =>
        kind === "microphone"
          ? media.setMicrophone(enabled)
          : kind === "camera"
          ? media.setCamera(enabled)
          : media.setScreenshare(enabled)
    })
  )
}

export class SelectDevice extends Command.Service<SelectDevice>()("rooms/SelectDevice", {
  args: { kind: Schema.Literals(["microphone", "camera"]), deviceId: Schema.String }
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const media = yield* Media
      return ({ deviceId, kind }) =>
        kind === "microphone" ? media.selectMicrophone(deviceId) : media.selectCamera(deviceId)
    })
  )
}

const isDisplayName = Schema.is(DisplayName)

const RoomPageModel = Schema.Struct({
  phase: Schema.Literals(["Lobby", "InCall"]),
  name: Schema.String,
  nameError: Schema.NullOr(Schema.String),
  local: Schema.NullOr(LocalMedia)
})
type RoomPageModel = typeof RoomPageModel.Type

const RoomPageDef = Html.component({
  name: "RoomPage",
  props: Schema.Struct({ roomId: RoomId }),
  model: RoomPageModel,
  message: RoomPageMessage,
  // Back, Forward and a reload show the lobby, so that a tab joins a call
  // only when the user clicks "Join now". The devices are read again.
  restore: (model): RoomPageModel => ({ ...model, phase: "Lobby", nameError: null, local: null })
})

const DeviceSelect = RoomPageDef.fragment((h, options: {
  readonly label: string
  readonly devices: ReadonlyArray<MediaDevice>
  readonly selected: string | null
  readonly onPick: (deviceId: string) => typeof RoomPageMessage.Type
}) =>
  h.label.class("field").children(
    h.span.class("field-label").children(options.label),
    h.select.class("input")
      .disabled(options.devices.length === 0)
      .on("change", ({ value }) => options.onPick(value))
      .children(
        options.devices.length === 0
          ? h.option.attr("value", "").children("No devices found")
          : options.devices.map((device) =>
            h.option.key(device.deviceId)
              .attr("value", device.deviceId)
              .prop("selected", device.deviceId === options.selected)
              .children(device.label)
          )
      )
  )
)

const lobbyView = RoomPageDef.fragment((h, model: { readonly name: string; readonly nameError: string | null; readonly local: LocalMedia | null }) => {
  const local = model.local
  return h.main.class("lobby").children(
    h.section.class("preview").attr("aria-label", "Camera preview").children(
      h.div.class("preview-frame").children(
        local !== null && local.cameraOn
          ? h.video.class("tile-video mirror")
            .attrs({ autoplay: "", playsinline: "" })
            .prop("muted", true)
            .onMount(ShowLocalVideo({ source: "camera" }))
          : h.div.class("preview-off").children(
            local === null ? "Starting your camera and microphone…" : "Your camera is off"
          ),
        local !== null && h.div.class("preview-controls").children(
          Toggle(h, {
            props: { pressed: local.microphoneOn },
            onToggle: ({ pressed }) => RoomPageMessage.ToggledMicrophone({ pressed })
          })
            .class("control", local.microphoneOn ? "on" : "off")
            .attrs({ "aria-label": local.microphoneOn ? "Mute microphone" : "Unmute microphone" })
            .children(Icon(h, local.microphoneOn ? "microphone" : "microphoneOff")),
          Toggle(h, {
            props: { pressed: local.cameraOn },
            onToggle: ({ pressed }) => RoomPageMessage.ToggledCamera({ pressed })
          })
            .class("control", local.cameraOn ? "on" : "off")
            .attrs({ "aria-label": local.cameraOn ? "Turn off camera" : "Turn on camera" })
            .children(Icon(h, local.cameraOn ? "camera" : "cameraOff"))
        )
      )
    ),
    h.section.class("join-panel").children(
      h.a.class("brand").attr("href", "/").children(
        h.span.class("brand-mark").attr("aria-hidden", "true").children("◉"),
        h.span("Effect Cloudflare Realtime")
      ),
      h.h1("Ready to join?"),
      h.p.class("lede").children("Room ", h.code(h.props.roomId)),
      h.form.class("join-details").attr("aria-label", "Join the call")
        .on("submit", RoomPageMessage.SubmittedJoinForm())
        .children(
          h.label.class("field").children(
            h.span.class("field-label").children("Your name"),
            Input(h, {
              props: { value: model.name },
              onUpdate: ({ value }) => RoomPageMessage.UpdatedName({ value })
            })
              .class("input")
              .attrs({ placeholder: "What should we call you?", maxlength: "40", autocomplete: "name" })
          ),
          model.nameError !== null && h.p.class("form-error").attr("role", "alert").children(model.nameError),
          local !== null && DeviceSelect(h, {
            label: "Microphone",
            devices: local.microphones,
            selected: local.microphoneId,
            onPick: (deviceId) => RoomPageMessage.PickedMicrophone({ deviceId })
          }),
          local !== null && DeviceSelect(h, {
            label: "Camera",
            devices: local.cameras,
            selected: local.cameraId,
            onPick: (deviceId) => RoomPageMessage.PickedCamera({ deviceId })
          }),
          local !== null && local.error !== null && h.p.class("form-error").attr("role", "alert").children(local.error),
          h.button.class("button primary wide").attr("type", "submit")
            .disabled(local === null)
            .children("Join now")
        )
    )
  )
})

export const RoomPageNoDeps = RoomPageDef.make({
  init: ($) => $.set({ phase: "Lobby", name: "", nameError: null, local: null }).run(LoadSavedName.make()),
  update: {
    CompletedLoadSavedName: ($, { name }) => $.model.name === "" ? $.evolve({ name }) : $.model,
    ChangedLocalMedia: ($, { local }) => $.evolve({ local }),
    UpdatedName: ($, { value }) => $.evolve({ name: value, nameError: null }),
    ToggledMicrophone: ($, { pressed }) => $.run(SetMediaEnabled.make({ kind: "microphone", enabled: pressed })),
    ToggledCamera: ($, { pressed }) => $.run(SetMediaEnabled.make({ kind: "camera", enabled: pressed })),
    PickedMicrophone: ($, { deviceId }) => $.run(SelectDevice.make({ kind: "microphone", deviceId })),
    PickedCamera: ($, { deviceId }) => $.run(SelectDevice.make({ kind: "camera", deviceId })),
    SubmittedJoinForm: ($) => {
      const name = $.model.name.trim()
      if (!isDisplayName(name)) {
        return $.evolve({ nameError: "Enter a name of 1 to 40 characters." })
      }
      return $.model.local === null
        ? $.model
        : $.evolve({ phase: "InCall", name, nameError: null }).run(SaveName.make({ name }))
    },
    RequestedCallMicrophone: ($, { enabled }) =>
      $.run(SetMediaEnabled.make({ kind: "microphone", enabled })),
    RequestedCallCamera: ($, { enabled }) => $.run(SetMediaEnabled.make({ kind: "camera", enabled })),
    RequestedCallScreenshare: ($, { enabled }) => $.run(SetMediaEnabled.make({ kind: "screen", enabled })),
    LeftCall: ($) => $.run(AppNavigation.Home.push().pipe(Command.asNoop))
  },
  subscriptions: () => [
    Subscription.make(
      "local-media",
      Stream.unwrap(Effect.map(Media, (media) => media.local)).pipe(
        Stream.map((local) => RoomPageMessage.ChangedLocalMedia({ local }))
      )
    )
  ],
  head: ($) => [Head.title(`Room ${$.props.roomId}`)],
  view: (h, model) =>
    model.phase === "InCall" && model.local !== null
      ? Call(h, {
        props: { roomId: h.props.roomId, name: model.name, local: model.local },
        onEmit: {
          RequestedMicrophone: ({ enabled }) => RoomPageMessage.RequestedCallMicrophone({ enabled }),
          RequestedCamera: ({ enabled }) => RoomPageMessage.RequestedCallCamera({ enabled }),
          RequestedScreenshare: ({ enabled }) => RoomPageMessage.RequestedCallScreenshare({ enabled }),
          Left: () => RoomPageMessage.LeftCall()
        }
      })
      : lobbyView(h, model)
})

export const RoomPage = RoomPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LoadSavedName.layer, SaveName.layer, SetMediaEnabled.layer, SelectDevice.layer).pipe(
      Layer.provideMerge(Layer.mergeAll(Media.layer, NameStore.layerLocalStorage))
    )
  )
)
