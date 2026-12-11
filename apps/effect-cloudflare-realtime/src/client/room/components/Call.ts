import {
  ChatMessage,
  MediaStatus,
  type NetworkQuality,
  Participant,
  PublishedTracks,
  noPublishedTracks,
  RoomId,
  type TrackRef
} from "#domain/Protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Button, Input, Toggle } from "@effect/ui-kit"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { DeviceSelect } from "../../components/DeviceSelect.ts"
import { Icon } from "../../components/Icon.ts"
import { LocalMedia, Media } from "../../media/Media.ts"
import { initialNetworkState, isPoor, LinkSample, NetworkState, nextNetworkState } from "../../media/networkQuality.ts"
import {
  PlayRemoteAudio,
  ShowLocalVideo,
  ShowOwnVoiceLevel,
  ShowRemoteVideo,
  ShowRemoteVoiceLevel
} from "../../media/mounts.ts"
import { noSize, type Placement, placeTiles, Size } from "../layout.ts"
import { RoomBrowser } from "../RoomBrowser.ts"
import { type ConnectionEvent, RoomConnection } from "../RoomConnection.ts"
import { commandShortcut, isApplePlatform, type Shortcut, shortcutOf, type ShortcutKeys } from "../shortcuts.ts"
import { noticeTimers, pendingNotices, retainNotices } from "../reconnect.ts"
import { arrangeGrid } from "../stage.ts"

export const CallMessage = UiSchema.TaggedEnum({
  StartedConnecting: {},
  ReceivedWelcome: {
    selfId: Schema.String,
    participants: Schema.Array(Participant),
    chat: Schema.Array(ChatMessage)
  },
  ChangedParticipants: { participants: Schema.Array(Participant) },
  ReceivedChatMessage: { message: ChatMessage },
  LostConnection: {},
  ShowReconnectNotice: { id: Schema.NullOr(Schema.String) },
  PublishedLocalTracks: { tracks: PublishedTracks },
  SampledLink: { sample: LinkSample },
  ChangedMediaConnection: { connected: Schema.Boolean },
  ChangedOwnVoice: { speaking: Schema.Boolean },
  ChangedRemoteVoice: { participantId: Schema.String, speaking: Schema.Boolean },
  ExpiredMutedNotice: {},
  ClickedUnmute: {},
  DetectedPlatform: { apple: Schema.Boolean },
  PressedShortcut: { shortcut: Schema.Literals(["ToggleMicrophone", "ToggleCamera", "ClosePanel"]) },
  ToggledMicrophone: { pressed: Schema.Boolean },
  ToggledCamera: { pressed: Schema.Boolean },
  ToggledScreenshare: { pressed: Schema.Boolean },
  ClickedStopSharing: {},
  ToggledHand: { pressed: Schema.Boolean },
  ToggledChat: { pressed: Schema.Boolean },
  ToggledPeople: { pressed: Schema.Boolean },
  ToggledSettings: { pressed: Schema.Boolean },
  PickedMicrophone: { deviceId: Schema.String },
  PickedCamera: { deviceId: Schema.String },
  ClickedClosePanel: {},
  ClickedMoreParticipants: {},
  ClickedLeave: {},
  ClickedCopyLink: {},
  CompletedCopyRoomLink: { copied: Schema.Boolean },
  CompletedCopiedNoticeDelay: {},
  UpdatedChatDraft: { value: Schema.String },
  SubmittedChatForm: {},
  ResizedStageArea: { area: Schema.Literals(["focus", "grid"]), size: Size }
})

// What the call asks of the page around it, which owns the devices.
export const CallEvents = UiSchema.TaggedEnum({
  RequestedMicrophone: { enabled: Schema.Boolean },
  RequestedCamera: { enabled: Schema.Boolean },
  RequestedScreenshare: { enabled: Schema.Boolean },
  PickedMicrophone: { deviceId: Schema.String },
  PickedCamera: { deviceId: Schema.String },
  Left: {}
})

const AnnouncementJson = Schema.fromJsonString(Schema.Struct({ tracks: PublishedTracks, status: MediaStatus }))
const encodeAnnouncement = Schema.encodeSync(AnnouncementJson)
const decodeAnnouncement = Schema.decodeSync(AnnouncementJson)

const ConnectionState = Schema.Literals(["Connecting", "Connected", "Reconnecting"])

export class PostChat extends Command.Service<PostChat>()("calls/PostChat", {
  args: { text: Schema.String },
  mode: "queue"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const connection = yield* RoomConnection
      return ({ text }) => connection.postChat(text)
    })
  )
}

export const CopyRoomLink = Command.make(
  "CopyRoomLink",
  {},
  () =>
    Effect.tryPromise(() => navigator.clipboard.writeText(window.location.href)).pipe(
      Effect.match({
        onSuccess: () => CallMessage.CompletedCopyRoomLink({ copied: true }),
        onFailure: () => CallMessage.CompletedCopyRoomLink({ copied: false })
      })
    )
)

export const WaitBeforeHidingCopiedNotice = Command.make(
  "WaitBeforeHidingCopiedNotice",
  {},
  () => Effect.as(Effect.sleep("2 seconds"), CallMessage.CompletedCopiedNoticeDelay())
)

// Keeps the newest chat message in view as messages arrive.
const FollowChat = Mount.make(
  "FollowChat",
  { args: { count: Schema.Number } },
  (node: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(() =>
        Effect.sync(() => {
          node.scrollTop = node.scrollHeight
        })
      ),
      Effect.as(Component.noop)
    )
)

type KeyboardEvent = { readonly _tag: "Platform"; readonly apple: boolean } | {
  readonly _tag: "Shortcut"
  readonly shortcut: Shortcut
}

// Reports the platform, then each keyboard shortcut that the user presses
// anywhere in the page. The browser does not do its own action for the
// shortcut, for example a bookmark for Command+D.
const CallKeyboard = Mount.makeStream(
  "CallKeyboard",
  {},
  (node: HTMLElement) =>
    Stream.callback<KeyboardEvent>((queue) =>
      Effect.gen(function*() {
        const document = node.ownerDocument
        const apple = isApplePlatform(document.defaultView?.navigator.platform ?? "")
        Queue.offerUnsafe(queue, { _tag: "Platform", apple })
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const listener = (event: globalThis.KeyboardEvent) => {
              const shortcut = shortcutOf(event, apple)
              if (shortcut === null) return
              if (shortcut !== "ClosePanel") event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "Shortcut", shortcut })
            }
            document.addEventListener("keydown", listener)
            return listener
          }),
          (listener) => Effect.sync(() => document.removeEventListener("keydown", listener))
        )
      })
    )
)

// Reports the size of the element now and after each change.
const MeasureSize = Mount.makeStream(
  "MeasureSize",
  {},
  (node: HTMLElement) =>
    Stream.callback<Size>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
              Queue.offerUnsafe(queue, { width: entry.contentRect.width, height: entry.contentRect.height })
            }
          })
          observer.observe(node)
          return observer
        }),
        (observer) => Effect.sync(() => observer.disconnect())
      )
    )
)

const toMessage = (event: ConnectionEvent) => {
  switch (event._tag) {
    case "Connecting":
      return CallMessage.StartedConnecting()
    case "Disconnected":
      return CallMessage.LostConnection()
    case "Received": {
      const message = event.message
      switch (message._tag) {
        case "Welcomed":
          return CallMessage.ReceivedWelcome({
            selfId: message.selfId,
            participants: message.participants,
            chat: message.chat
          })
        case "ChangedParticipants":
          return CallMessage.ChangedParticipants(message)
        case "PostedChat":
          return CallMessage.ReceivedChatMessage(message)
      }
    }
  }
}

const CallModel = Schema.Struct({
  connection: ConnectionState,
  notices: Schema.Array(Schema.NullOr(Schema.String)),
  selfId: Schema.NullOr(Schema.String),
  participants: Schema.Array(Participant),
  chat: Schema.Array(ChatMessage),
  published: PublishedTracks,
  handRaised: Schema.Boolean,
  // The quality of the tab's connection to the SFU, from its statistics.
  network: NetworkState,
  // False while the connection to the SFU is down.
  mediaConnected: Schema.Boolean,
  // True while the user speaks into the microphone, also while it is muted.
  ownVoice: Schema.Boolean,
  // The other participants whose audio has speech now.
  speaking: Schema.Array(Schema.String),
  // True after the user spoke while muted, until a short time after the
  // speech stops.
  mutedNotice: Schema.Boolean,
  // Command is the key of the shortcuts on Apple platforms, Control on the
  // others.
  applePlatform: Schema.Boolean,
  // The side panel that is open, if any.
  panel: Schema.Literals(["None", "Chat", "People", "Settings"]),
  chatDraft: Schema.String,
  unreadChat: Schema.Number,
  copyNotice: Schema.Literals(["None", "Copied", "Failed"]),
  // The measured areas of the stage: the shared screens and the cameras.
  stage: Schema.Struct({ focus: Size, grid: Size }),
  // The other participants that have a camera tile, in the order of their
  // tiles. See `arrangeGrid`.
  gridSlots: Schema.Array(Schema.String)
})
type CallModel = typeof CallModel.Type

const CallDef = Html.component({
  name: "Call",
  props: Schema.Struct({
    roomId: RoomId,
    name: Schema.String,
    local: LocalMedia
  }),
  model: CallModel,
  message: CallMessage,
  events: CallEvents,
  // The call's state belongs to its connection, so each call starts from
  // `init`, also after Back or a reload.
  restore: false
})

// One tile on the stage: a participant's camera, or a screen they share.
interface MediaTile {
  readonly key: string
  readonly kind: "camera" | "screen"
  readonly name: string
  readonly self: boolean
  readonly away: boolean
  readonly status: MediaStatus
  readonly speaking: boolean
  readonly video: TrackRef | null
  // The audio that the speaking indicator measures. It is null for the
  // tab's own tiles, which measure the microphone, and while the
  // participant is muted.
  readonly audio: TrackRef | null
}

// The last tile of a full grid: the participants that have no tile.
interface MoreTile {
  readonly key: string
  readonly kind: "more"
  readonly hidden: ReadonlyArray<Participant>
}

type Tile = MediaTile | MoreTile

const initials = (name: string) =>
  name.split(/\s+/).filter((part) => part !== "").slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("")

// A connection to the SFU that is down is poor at once.
const ownNetwork = (model: CallModel): NetworkQuality => model.mediaConnected ? model.network.quality : "Poor"

const statusOf = (local: LocalMedia, model: CallModel): MediaStatus => ({
  audioEnabled: local.microphoneOn,
  videoEnabled: local.cameraOn,
  screensharing: local.screensharing,
  handRaised: model.handRaised,
  network: ownNetwork(model)
})

// The SFU sessions of the participants that report a poor connection.
const poorSenders = (participants: ReadonlyArray<Participant>): ReadonlySet<string> =>
  new Set(
    participants
      .filter((participant) => participant.status.network === "Poor")
      .flatMap((participant) => Object.values(participant.tracks))
      .flatMap((track) => track === null ? [] : [track.sessionId])
  )

const px = (value: number) => `${value}px`

const others = (participants: ReadonlyArray<Participant>, selfId: string | null) =>
  participants.filter((participant) => participant.id !== selfId)

const placementStyle = (placement: Placement) => ({
  top: px(placement.top),
  left: px(placement.left),
  width: px(placement.width),
  height: px(placement.height)
})

const avatar = CallDef.fragment((h, name: string, size: "large" | "small" = "large", speaking: boolean = false) =>
  h.div.class("avatar", size === "small" && "small", speaking && "speaking").attr("aria-hidden", "true").children(
    initials(name) || "?"
  )
)

// The number of avatars that the "more" tile shows.
const moreTileAvatars = 3

const moreTileView = CallDef.fragment((h, tile: MoreTile, placement: Placement, speaking: ReadonlySet<string>) =>
  Button(h, { onPress: CallMessage.ClickedMoreParticipants(), element: h.button.key(tile.key) })
    .class("tile more")
    .attr("aria-label", `${tile.hidden.length} more participants. Show all participants`)
    .style(placementStyle(placement))
    .children(
      h.div.class("more-avatars").children(
        tile.hidden.slice(0, moreTileAvatars).map((participant) =>
          avatar(h, participant.name, "small", speaking.has(participant.id)).key(participant.id)
        )
      ),
      h.span.class("more-count").children(`+${tile.hidden.length} more`)
    )
)

// The tile of the tab's own screen share. A full-size picture of a shared
// screen that shows this call has the call inside it again and again, so
// the tile shows a small preview, to let the user see that the share works.
const selfShareView = CallDef.fragment((h, tile: MediaTile, placement: Placement) =>
  h.figure.key(tile.key)
    .class("tile screen self-share")
    .attr("aria-label", "Your screen share")
    .style(placementStyle(placement))
    .children(
      h.div.class("self-share-preview").children(
        h.video
          .class("tile-video contain")
          .attrs({ autoplay: "", playsinline: "", "aria-label": "Preview of your screen" })
          .prop("muted", true)
          .onMount(ShowLocalVideo({ source: "screen" }))
      ),
      h.div.class("self-share-text").children(
        h.h2("You are sharing your screen"),
        h.p("Everyone in the call sees your screen.")
      ),
      Button(h, { onPress: CallMessage.ClickedStopSharing() })
        .class("button danger small")
        .children("Stop sharing")
    )
)

const mediaTileView = CallDef.fragment((h, tile: MediaTile, placement: Placement) => {
  if (tile.kind === "screen" && tile.self) return selfShareView(h, tile, placement)
  const showVideo = tile.kind === "screen" || tile.status.videoEnabled
  const video = !showVideo
    ? null
    : tile.self
    ? h.video
      .class("tile-video", tile.kind === "camera" && "mirror")
      .attrs({ autoplay: "", playsinline: "" })
      .prop("muted", true)
      .onMount(ShowLocalVideo({ source: tile.kind }))
    : tile.video === null
    ? null
    : h.video
      .class("tile-video", tile.kind === "screen" && "contain")
      .attrs({ autoplay: "", playsinline: "" })
      .prop("muted", true)
      .onMount(ShowRemoteVideo({ track: tile.video }))

  return h.figure.key(tile.key)
    .class(
      "tile",
      tile.kind,
      tile.status.handRaised && tile.kind === "camera" && "hand",
      tile.speaking && tile.kind === "camera" && "speaking",
      tile.away && "away"
    )
    .style(placementStyle(placement))
    .children(
      video ?? avatar(h, tile.name),
      // Always in the tile, so that it does not move anything when it shows.
      tile.kind === "camera" && speakingIndicator(h, tile),
      h.figcaption.class("tile-label").children(
        tile.kind === "camera" && !tile.status.audioEnabled &&
          h.span.class("badge muted").attr("title", "Muted").children(Icon(h, "microphoneOff")),
        tile.kind === "camera" && tile.status.handRaised &&
          h.span.class("badge hand").attr("title", "Hand raised").children(Icon(h, "hand")),
        tile.kind === "camera" && tile.status.network === "Poor" && networkBadge(h, tile.self),
        tile.away && h.span.class("badge away").children("Reconnecting…"),
        h.span.class("tile-name").children(
          tile.kind === "screen" ? `${tile.name}'s screen` : tile.self ? `${tile.name} (you)` : tile.name
        )
      )
    )
})

// The bars follow the level of the participant's voice.
const speakingIndicator = CallDef.fragment((h, tile: MediaTile) =>
  h.span.class("speaking-indicator", tile.speaking && "on").attr("aria-hidden", "true").onMount(
    tile.self ? ShowOwnVoiceLevel() : ShowRemoteVoiceLevel({ track: tile.audio })
  ).children(
    h.span.class("speaking-bar"),
    h.span.class("speaking-bar"),
    h.span.class("speaking-bar")
  )
)

// The tiles of one area of the stage. Before the area is measured, it shows
// no tiles, so that the tiles do not grow from nothing.
const stageTiles = CallDef.fragment((h, area: Size, tiles: ReadonlyArray<Tile>, speaking: ReadonlySet<string>) =>
  area.width === 0 || area.height === 0
    ? []
    : placeTiles(area, tiles).map(({ item, placement }) =>
      item.kind === "more" ? moreTileView(h, item, placement, speaking) : mediaTileView(h, item, placement)
    )
)

const networkBadge = CallDef.fragment((h, self: boolean) => {
  const label = self ? "Your connection is poor" : "Poor connection"
  return h.span.class("badge network").attrs({ title: label, role: "img", "aria-label": label }).children(
    Icon(h, "networkPoor")
  )
})

const panelHeader = CallDef.fragment((h, title: string, closeLabel: string) =>
  h.header.class("panel-header").children(
    h.h2(title),
    Button(h, { onPress: CallMessage.ClickedClosePanel() })
      .class("icon-button")
      .attr("aria-label", closeLabel)
      .children(Icon(h, "close"))
  )
)

// Everyone in the room: the tab's own participant first, then the others in
// the order that they joined.
const peopleView = CallDef.fragment((h, people: ReadonlyArray<{
  readonly participant: Participant
  readonly away: boolean
  readonly self: boolean
  readonly speaking: boolean
}>) =>
  h.aside.class("panel people").attr("aria-label", "People").children(
    panelHeader(h, `People (${people.length})`, "Close the list of people"),
    h.ul.class("people-list").children(
      people.map(({ participant, self, speaking, away }) =>
        h.li.key(participant.id).class("person", away && "away").children(
          avatar(h, participant.name, "small", speaking),
          h.span.class("person-name").children(self ? `${participant.name} (you)` : participant.name),
          h.span.class("person-status").children(
            away && h.span.class("badge away").children("Reconnecting…"),
            participant.status.handRaised &&
              h.span.class("badge hand").attrs({ title: "Hand raised", role: "img", "aria-label": "Hand raised" })
                .children(Icon(h, "hand")),
            participant.status.network === "Poor" && networkBadge(h, self),
            !participant.status.audioEnabled &&
              h.span.class("badge muted").attrs({ title: "Muted", role: "img", "aria-label": "Muted" })
                .children(Icon(h, "microphoneOff"))
          )
        )
      )
    )
  )
)

// The devices that the tab captures. A change applies at once: the other
// participants get the new device's track without a new connection.
const settingsView = CallDef.fragment((h, local: LocalMedia) =>
  h.aside.class("panel settings").attr("aria-label", "Settings").children(
    panelHeader(h, "Settings", "Close settings"),
    h.div.class("settings-body").children(
      DeviceSelect(h, {
        label: "Microphone",
        devices: local.microphones,
        selected: local.microphoneId,
        onPick: (deviceId) => CallMessage.PickedMicrophone({ deviceId })
      }),
      DeviceSelect(h, {
        label: "Camera",
        devices: local.cameras,
        selected: local.cameraId,
        onPick: (deviceId) => CallMessage.PickedCamera({ deviceId })
      })
    )
  )
)

const chatView = CallDef.fragment((h, model: CallModel) =>
  h.aside.class("panel chat").attr("aria-label", "Chat").children(
    panelHeader(h, "Chat", "Close chat"),
    h.ol.class("chat-log").onMount(FollowChat({ count: model.chat.length })).children(
      model.chat.length === 0
        ? h.li.class("chat-empty").children("No messages yet. Say hello!")
        : model.chat.map((message) =>
          h.li.key(message.id).class("chat-message", message.authorId === model.selfId && "own").children(
            h.div.class("chat-meta").children(
              h.span.class("chat-author").children(message.authorName),
              h.time.attr("datetime", new Date(message.sentAt).toISOString()).children(
                new Date(message.sentAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
              )
            ),
            h.p.class("chat-text").children(message.text)
          )
        )
    ),
    h.form.class("chat-form").attr("aria-label", "Send a message")
      .on("submit", CallMessage.SubmittedChatForm())
      .children(
        Input(h, {
          props: { value: model.chatDraft },
          onUpdate: ({ value }) => CallMessage.UpdatedChatDraft({ value })
        })
          .class("input")
          .attrs({ placeholder: "Send a message", "aria-label": "Message", maxlength: "2000", autocomplete: "off" }),
        h.button.class("icon-button primary").attr("type", "submit")
          .attr("aria-label", "Send")
          .disabled(model.chatDraft.trim() === "" || model.connection !== "Connected")
          .children(Icon(h, "send"))
      )
  )
)

// Shown when the user speaks while the microphone is muted.
const mutedNoticeView = CallDef.fragment((h, shortcut: ShortcutKeys) =>
  h.div.class("muted-notice").attr("role", "status").children(
    Icon(h, "microphoneOff"),
    h.span(`You are muted. Press ${shortcut.label} to unmute.`),
    Button(h, { onPress: CallMessage.ClickedUnmute() })
      .class("button small")
      .children("Unmute")
  )
)

const ControlToggle = CallDef.fragment((h, options: {
  readonly pressed: boolean
  readonly label: string
  readonly icon: Parameters<typeof Icon>[1]
  readonly className: string
  readonly onToggle: (state: { readonly pressed: boolean }) => typeof CallMessage.Type
  readonly badge?: number
  readonly shortcut?: ShortcutKeys
}) =>
  Toggle(h, { props: { pressed: options.pressed }, onToggle: options.onToggle })
    .class("control", options.className)
    .attrs({
      "aria-label": options.label,
      title: options.shortcut === undefined ? options.label : `${options.label} (${options.shortcut.label})`,
      ...(options.shortcut === undefined ? {} : { "aria-keyshortcuts": options.shortcut.aria })
    })
    .children(
      Icon(h, options.icon),
      options.badge !== undefined && options.badge > 0 && h.span.class("control-badge").children(String(options.badge))
    )
)

export const CallNoDeps = CallDef.make({
  init: () => ({
    connection: "Connecting",
    notices: [],
    selfId: null,
    participants: [],
    chat: [],
    published: noPublishedTracks,
    handRaised: false,
    network: initialNetworkState,
    mediaConnected: true,
    ownVoice: false,
    speaking: [],
    mutedNotice: false,
    applePlatform: false,
    panel: "None",
    chatDraft: "",
    unreadChat: 0,
    copyNotice: "None",
    stage: { focus: noSize, grid: noSize },
    gridSlots: []
  }),
  update: {
    StartedConnecting: ($) =>
      $.evolve({ connection: (connection) => connection === "Connected" ? "Reconnecting" : connection }),
    ReceivedWelcome: ($, { chat, participants, selfId }) =>
      $.evolve({
        connection: "Connected",
        notices: retainNotices($.model.notices, pendingNotices(false, participants)),
        selfId,
        participants,
        chat,
        gridSlots: arrangeGrid($.model.gridSlots, others(participants, selfId))
      }),
    ChangedParticipants: ($, { participants }) =>
      $.evolve({
        participants,
        notices: retainNotices($.model.notices, pendingNotices($.model.connection === "Reconnecting", participants)),
        gridSlots: arrangeGrid($.model.gridSlots, others(participants, $.model.selfId)),
        speaking: (speaking) => speaking.filter((id) => participants.some((participant) => participant.id === id))
      }),
    ReceivedChatMessage: ($, { message }) =>
      $.evolve({
        chat: (chat) => [...chat, message],
        unreadChat: (unread) => $.model.panel === "Chat" || message.authorId === $.model.selfId ? unread : unread + 1
      }),
    ShowReconnectNotice: ($, { id }) =>
      pendingNotices($.model.connection === "Reconnecting", $.model.participants).includes(id)
        ? $.evolve({ notices: (ids) => [...ids, id] })
        : $.model,
    LostConnection: ($) => $.evolve({ connection: "Reconnecting" }),
    PublishedLocalTracks: ($, { tracks }) => $.evolve({ published: tracks }),
    SampledLink: ($, { sample }) =>
      $.evolve({ network: (network) => nextNetworkState(network, isPoor(sample, poorSenders($.model.participants))) }),
    ChangedMediaConnection: ($, { connected }) => $.evolve({ mediaConnected: connected }),
    ChangedOwnVoice: ($, { speaking }) =>
      $.evolve({
        ownVoice: speaking,
        mutedNotice: (shown) => shown || (speaking && !$.props.local.microphoneOn)
      }),
    ChangedRemoteVoice: ($, { participantId, speaking }) =>
      $.evolve({
        speaking: (ids) => [...ids.filter((id) => id !== participantId), ...(speaking ? [participantId] : [])]
      }),
    ExpiredMutedNotice: ($) => $.evolve({ mutedNotice: false }),
    ClickedUnmute: ($) => $.evolve({ mutedNotice: false }).emit(CallEvents.RequestedMicrophone({ enabled: true })),
    DetectedPlatform: ($, { apple }) => $.evolve({ applePlatform: apple }),
    PressedShortcut: ($, { shortcut }) => {
      switch (shortcut) {
        case "ToggleMicrophone":
          return $.evolve({ mutedNotice: false }).emit(
            CallEvents.RequestedMicrophone({ enabled: !$.props.local.microphoneOn })
          )
        case "ToggleCamera":
          return $.emit(CallEvents.RequestedCamera({ enabled: !$.props.local.cameraOn }))
        case "ClosePanel":
          return $.model.panel === "None" ? $.model : $.evolve({ panel: "None" })
      }
    },
    ToggledMicrophone: ($, { pressed }) =>
      $.evolve({ mutedNotice: false }).emit(CallEvents.RequestedMicrophone({ enabled: pressed })),
    ToggledCamera: ($, { pressed }) => $.emit(CallEvents.RequestedCamera({ enabled: pressed })),
    ToggledScreenshare: ($, { pressed }) => $.emit(CallEvents.RequestedScreenshare({ enabled: pressed })),
    ClickedStopSharing: ($) => $.emit(CallEvents.RequestedScreenshare({ enabled: false })),
    ToggledHand: ($, { pressed }) => $.evolve({ handRaised: pressed }),
    ToggledChat: ($, { pressed }) => $.evolve({ panel: pressed ? "Chat" : "None", unreadChat: 0 }),
    ToggledPeople: ($, { pressed }) => $.evolve({ panel: pressed ? "People" : "None" }),
    ToggledSettings: ($, { pressed }) => $.evolve({ panel: pressed ? "Settings" : "None" }),
    PickedMicrophone: ($, { deviceId }) => $.emit(CallEvents.PickedMicrophone({ deviceId })),
    PickedCamera: ($, { deviceId }) => $.emit(CallEvents.PickedCamera({ deviceId })),
    ClickedClosePanel: ($) => $.evolve({ panel: "None" }),
    ClickedMoreParticipants: ($) => $.evolve({ panel: "People" }),
    ClickedLeave: ($) => $.emit(CallEvents.Left()),
    ClickedCopyLink: ($) => $.run(CopyRoomLink.make()),
    CompletedCopyRoomLink: ($, { copied }) =>
      $.evolve({ copyNotice: copied ? "Copied" : "Failed" }).run(WaitBeforeHidingCopiedNotice.make()),
    CompletedCopiedNoticeDelay: ($) => $.evolve({ copyNotice: "None" }),
    UpdatedChatDraft: ($, { value }) => $.evolve({ chatDraft: value }),
    SubmittedChatForm: ($) => {
      const text = $.model.chatDraft.trim()
      return text === "" ? $.model : $.evolve({ chatDraft: "" }).run(PostChat.make({ text }))
    },
    ResizedStageArea: ($, { area, size }) =>
      $.evolve({ stage: (stage) => area === "focus" ? { ...stage, focus: size } : { ...stage, grid: size } })
  },
  subscriptions: ({ model, props }) => [
    ...noticeTimers(
      pendingNotices(model.connection === "Reconnecting", model.participants),
      (id) => CallMessage.ShowReconnectNotice({ id })
    ),
    Subscription.make(
      "room",
      [props.roomId, props.name],
      ([roomId, name]) =>
        Stream.unwrap(Effect.map(RoomConnection, (connection) => connection.connect(roomId, name))).pipe(
          Stream.map(toMessage)
        )
    ),
    Subscription.make(
      "published",
      Stream.unwrap(Effect.map(Media, (media) => media.published)).pipe(
        Stream.map((tracks) => CallMessage.PublishedLocalTracks({ tracks }))
      )
    ),
    // While the call shows this status and these tracks, the room knows them.
    Subscription.make(
      "announce",
      encodeAnnouncement({ tracks: model.published, status: statusOf(props.local, model) }),
      (announcement) =>
        Stream.fromEffect(
          Effect.flatMap(RoomConnection, (connection) => connection.announce(decodeAnnouncement(announcement)))
        ).pipe(Stream.drain)
    ),
    Subscription.make(
      "link",
      Stream.unwrap(Effect.map(Media, (media) => media.link)).pipe(
        Stream.map((sample) => CallMessage.SampledLink({ sample }))
      )
    ),
    Subscription.make(
      "mediaConnected",
      Stream.unwrap(Effect.map(Media, (media) => media.mediaConnected)).pipe(
        Stream.map((connected) => CallMessage.ChangedMediaConnection({ connected }))
      )
    ),
    Subscription.make(
      "ownVoice",
      Stream.unwrap(Effect.map(Media, (media) => media.localVoice)).pipe(
        Stream.map((speaking) => CallMessage.ChangedOwnVoice({ speaking }))
      )
    ),
    // The notice stays while the user speaks, and for a short time after.
    model.mutedNotice && !model.ownVoice &&
    Subscription.make(
      "hideMutedNotice",
      Stream.fromEffect(Effect.as(Effect.sleep("3 seconds"), CallMessage.ExpiredMutedNotice()))
    ),
    // The audio of each participant that is not muted is measured here,
    // so that the speaking indicator does not wait for the room.
    ...others(model.participants, model.selfId).flatMap((participant) =>
      participant.status.audioEnabled && participant.tracks.audio !== null
        ? [
          Subscription.make(
            "remoteVoice",
            [participant.id, participant.tracks.audio.sessionId, participant.tracks.audio.trackName],
            ([participantId, sessionId, trackName]) =>
              Stream.unwrap(Effect.map(Media, (media) => media.remoteVoice({ sessionId, trackName }))).pipe(
                Stream.map((speaking) => CallMessage.ChangedRemoteVoice({ participantId, speaking }))
              )
          )
        ]
        : []
    ),
    Subscription.make(
      "speech",
      Stream.unwrap(Effect.gen(function*() {
        const media = yield* Media
        const connection = yield* RoomConnection
        return media.speech.pipe(Stream.mapEffect(() => connection.reportSpeech), Stream.drain)
      }))
    )
  ],
  view: (h, model) => {
    const { local, name, roomId } = h.props
    // Only presentation waits. Chat and media still use the actual connection state.
    const displayedConnection = model.connection === "Reconnecting" && !model.notices.includes(null)
      ? model.selfId === null ? "Connecting" : "Connected"
      : model.connection
    const remote = others(model.participants, model.selfId)
    const away = new Set(model.notices)
    const selfStatus = statusOf(local, model)
    const selfSpeaking = model.ownVoice && local.microphoneOn
    // A muted participant's last report can be stale, so only those that
    // are not muted count.
    const speaking = new Set(
      remote.filter((participant) => participant.status.audioEnabled && model.speaking.includes(participant.id))
        .map((participant) => participant.id)
    )
    const microphoneShortcut = commandShortcut("D", model.applePlatform)
    const cameraShortcut = commandShortcut("E", model.applePlatform)
    const selfTile = (kind: MediaTile["kind"]): MediaTile => ({
      key: `self-${kind}`,
      kind,
      name,
      self: true,
      away: false,
      status: selfStatus,
      speaking: kind === "camera" && selfSpeaking,
      video: null,
      audio: null
    })
    const remoteTile = (participant: Participant, kind: MediaTile["kind"]): MediaTile => ({
      key: `${kind}-${participant.id}`,
      kind,
      name: participant.name,
      self: false,
      away: away.has(participant.id),
      status: participant.status,
      speaking: kind === "camera" && speaking.has(participant.id),
      video: kind === "camera" ? participant.tracks.video : participant.tracks.screenVideo,
      audio: kind === "camera" && participant.status.audioEnabled ? participant.tracks.audio : null
    })
    // Every shared screen has a tile, also of a participant without a
    // camera tile.
    const screens: ReadonlyArray<Tile> = [
      ...(local.screensharing ? [selfTile("screen")] : []),
      ...remote.flatMap((participant) =>
        participant.status.screensharing && participant.tracks.screenVideo !== null
          ? [remoteTile(participant, "screen")]
          : []
      )
    ]
    const inGrid = new Set(model.gridSlots)
    const hidden = remote.filter((participant) => !inGrid.has(participant.id))
    const cameras: ReadonlyArray<Tile> = [
      selfTile("camera"),
      ...model.gridSlots.flatMap((id) => {
        const participant = remote.find((candidate) => candidate.id === id)
        return participant === undefined ? [] : [remoteTile(participant, "camera")]
      }),
      ...(hidden.length > 0 ? [{ key: "more", kind: "more", hidden } satisfies MoreTile] : [])
    ]
    const self = model.participants.find((participant) => participant.id === model.selfId)
    const people = [
      ...(self === undefined ? [] : [{ participant: { ...self, status: selfStatus }, self: true, away: false, speaking: selfSpeaking }]),
      ...remote.map((participant) => ({ participant, self: false, away: away.has(participant.id), speaking: speaking.has(participant.id) }))
    ]
    const audioTracks = remote.flatMap((participant) => [
      ...(participant.tracks.audio === null ? [] : [participant.tracks.audio]),
      ...(participant.status.screensharing && participant.tracks.screenAudio !== null
        ? [participant.tracks.screenAudio]
        : [])
    ])

    return h.div.class("call", model.panel !== "None" && "with-panel").onMount(
      CallKeyboard().pipe(Mount.map((event) =>
        event._tag === "Platform"
          ? CallMessage.DetectedPlatform({ apple: event.apple })
          : CallMessage.PressedShortcut({ shortcut: event.shortcut })
      ))
    ).children(
      h.header.class("call-header").children(
        h.div.class("brand small").children(
          h.span.class("brand-mark").attr("aria-hidden", "true").children("◉"),
          h.span.class("room-name").children(roomId)
        ),
        h.span.class("connection", displayedConnection.toLowerCase()).attr("role", "status").children(
          displayedConnection === "Connected"
            ? `${model.participants.length} in the room`
            : displayedConnection === "Connecting"
            ? "Connecting…"
            : "Reconnecting…"
        ),
        Button(h, { onPress: CallMessage.ClickedCopyLink() })
          .class("button ghost small")
          .children(
            Icon(h, "link"),
            model.copyNotice === "Copied" ? "Link copied" : model.copyNotice === "Failed" ? "Copy failed" : "Copy link"
          )
      ),
      h.main.class("stage", screens.length > 0 && "presenting").children(
        screens.length > 0 &&
          h.div.class("focus")
            .onMount(MeasureSize().pipe(Mount.map((size) => CallMessage.ResizedStageArea({ area: "focus", size }))))
            .children(stageTiles(h, model.stage.focus, screens, speaking)),
        h.div.class("grid")
          .onMount(MeasureSize().pipe(Mount.map((size) => CallMessage.ResizedStageArea({ area: "grid", size }))))
          .children(stageTiles(h, model.stage.grid, cameras, speaking))
      ),
      model.panel === "Chat" && chatView(h, model),
      model.panel === "People" && peopleView(h, people),
      model.panel === "Settings" && settingsView(h, local),
      h.audio.class("audio-sink").attr("aria-hidden", "true").onMount(PlayRemoteAudio({ tracks: audioTracks })),
      h.div.class("call-notices").children(
        h.div.class("call-notices-stack").children(
          model.mutedNotice && !local.microphoneOn && mutedNoticeView(h, microphoneShortcut),
          local.error !== null && h.p.class("media-error").attr("role", "alert").children(local.error)
        )
      ),
      h.footer.class("controls").attr("aria-label", "Call controls").children(
        ControlToggle(h, {
          pressed: local.microphoneOn,
          label: local.microphoneOn ? "Mute microphone" : "Unmute microphone",
          icon: local.microphoneOn ? "microphone" : "microphoneOff",
          className: local.microphoneOn ? "on" : "off",
          onToggle: ({ pressed }) => CallMessage.ToggledMicrophone({ pressed }),
          shortcut: microphoneShortcut
        }),
        ControlToggle(h, {
          pressed: local.cameraOn,
          label: local.cameraOn ? "Turn off camera" : "Turn on camera",
          icon: local.cameraOn ? "camera" : "cameraOff",
          className: local.cameraOn ? "on" : "off",
          onToggle: ({ pressed }) => CallMessage.ToggledCamera({ pressed }),
          shortcut: cameraShortcut
        }),
        ControlToggle(h, {
          pressed: local.screensharing,
          label: local.screensharing ? "Stop sharing your screen" : "Share your screen",
          icon: "screen",
          className: local.screensharing ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledScreenshare({ pressed })
        }),
        ControlToggle(h, {
          pressed: model.handRaised,
          label: model.handRaised ? "Lower your hand" : "Raise your hand",
          icon: "hand",
          className: model.handRaised ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledHand({ pressed })
        }),
        ControlToggle(h, {
          pressed: model.panel === "People",
          label: model.panel === "People" ? "Close the list of people" : "Show everyone in the room",
          icon: "users",
          className: model.panel === "People" ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledPeople({ pressed })
        }),
        ControlToggle(h, {
          pressed: model.panel === "Chat",
          label: model.panel === "Chat" ? "Close chat" : "Open chat",
          icon: "chat",
          className: model.panel === "Chat" ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledChat({ pressed }),
          badge: model.unreadChat
        }),
        ControlToggle(h, {
          pressed: model.panel === "Settings",
          label: model.panel === "Settings" ? "Close settings" : "Open settings",
          icon: "settings",
          className: model.panel === "Settings" ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledSettings({ pressed })
        }),
        Button(h, { onPress: CallMessage.ClickedLeave() })
          .class("control leave")
          .attrs({ "aria-label": "Leave the call", title: "Leave the call" })
          .children(Icon(h, "leave"))
      )
    )
  }
})

export const Call = CallNoDeps.pipe(
  Component.provide(
    PostChat.layer.pipe(Layer.provideMerge(RoomConnection.layer.pipe(Layer.provide(RoomBrowser.layer))))
  )
)
