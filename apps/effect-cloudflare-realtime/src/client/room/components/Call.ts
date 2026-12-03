import {
  ChatMessage,
  MediaStatus,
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
import { Icon } from "../../components/Icon.ts"
import { LocalMedia, Media } from "../../media/Media.ts"
import { PlayRemoteAudio, ShowLocalVideo, ShowRemoteVideo } from "../../media/mounts.ts"
import { noSize, type Placement, placeTiles, Size } from "../layout.ts"
import { type ConnectionEvent, RoomConnection } from "../RoomConnection.ts"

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
  PublishedLocalTracks: { tracks: PublishedTracks },
  ToggledMicrophone: { pressed: Schema.Boolean },
  ToggledCamera: { pressed: Schema.Boolean },
  ToggledScreenshare: { pressed: Schema.Boolean },
  ToggledHand: { pressed: Schema.Boolean },
  ToggledChat: { pressed: Schema.Boolean },
  ClickedCloseChat: {},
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
  selfId: Schema.NullOr(Schema.String),
  participants: Schema.Array(Participant),
  chat: Schema.Array(ChatMessage),
  published: PublishedTracks,
  handRaised: Schema.Boolean,
  chatOpen: Schema.Boolean,
  chatDraft: Schema.String,
  unreadChat: Schema.Number,
  copyNotice: Schema.Literals(["None", "Copied", "Failed"]),
  // The measured areas of the stage: the shared screens and the cameras.
  stage: Schema.Struct({ focus: Size, grid: Size })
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
interface Tile {
  readonly key: string
  readonly kind: "camera" | "screen"
  readonly name: string
  readonly self: boolean
  readonly connected: boolean
  readonly status: MediaStatus
  readonly video: TrackRef | null
}

const initials = (name: string) =>
  name.split(/\s+/).filter((part) => part !== "").slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("")

const statusOf = (local: LocalMedia, handRaised: boolean): MediaStatus => ({
  audioEnabled: local.microphoneOn,
  videoEnabled: local.cameraOn,
  screensharing: local.screensharing,
  handRaised
})

const px = (value: number) => `${value}px`

const tileView = CallDef.fragment((h, tile: Tile, placement: Placement) => {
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
    .class("tile", tile.kind, tile.status.handRaised && tile.kind === "camera" && "hand", !tile.connected && "away")
    .style({
      top: px(placement.top),
      left: px(placement.left),
      width: px(placement.width),
      height: px(placement.height)
    })
    .children(
      video ?? h.div.class("avatar").attr("aria-hidden", "true").children(initials(tile.name) || "?"),
      h.figcaption.class("tile-label").children(
        tile.kind === "camera" && !tile.status.audioEnabled &&
          h.span.class("badge muted").attr("title", "Muted").children(Icon(h, "microphoneOff")),
        tile.kind === "camera" && tile.status.handRaised &&
          h.span.class("badge hand").attr("title", "Hand raised").children(Icon(h, "hand")),
        !tile.connected && h.span.class("badge away").children("Reconnecting…"),
        h.span.class("tile-name").children(
          tile.kind === "screen" ? `${tile.name}'s screen` : tile.self ? `${tile.name} (you)` : tile.name
        )
      )
    )
})

// The tiles of one area of the stage. Before the area is measured, it shows
// no tiles, so that the tiles do not grow from nothing.
const stageTiles = CallDef.fragment((h, area: Size, tiles: ReadonlyArray<Tile>) =>
  area.width === 0 || area.height === 0
    ? []
    : placeTiles(area, tiles).map(({ item, placement }) => tileView(h, item, placement))
)

const chatView = CallDef.fragment((h, model: CallModel) =>
  h.aside.class("chat").attr("aria-label", "Chat").children(
    h.header.class("chat-header").children(
      h.h2("Chat"),
      Button(h, { onPress: CallMessage.ClickedCloseChat() })
        .class("icon-button")
        .attr("aria-label", "Close chat")
        .children(Icon(h, "close"))
    ),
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

const ControlToggle = CallDef.fragment((h, options: {
  readonly pressed: boolean
  readonly label: string
  readonly icon: Parameters<typeof Icon>[1]
  readonly className: string
  readonly onToggle: (state: { readonly pressed: boolean }) => typeof CallMessage.Type
  readonly badge?: number
}) =>
  Toggle(h, { props: { pressed: options.pressed }, onToggle: options.onToggle })
    .class("control", options.className)
    .attrs({ "aria-label": options.label, title: options.label })
    .children(
      Icon(h, options.icon),
      options.badge !== undefined && options.badge > 0 && h.span.class("control-badge").children(String(options.badge))
    )
)

export const CallNoDeps = CallDef.make({
  init: () => ({
    connection: "Connecting",
    selfId: null,
    participants: [],
    chat: [],
    published: noPublishedTracks,
    handRaised: false,
    chatOpen: false,
    chatDraft: "",
    unreadChat: 0,
    copyNotice: "None",
    stage: { focus: noSize, grid: noSize }
  }),
  update: {
    StartedConnecting: ($) =>
      $.evolve({ connection: (connection) => connection === "Connected" ? "Reconnecting" : connection }),
    ReceivedWelcome: ($, { chat, participants, selfId }) =>
      $.evolve({ connection: "Connected", selfId, participants, chat }),
    ChangedParticipants: ($, { participants }) => $.evolve({ participants }),
    ReceivedChatMessage: ($, { message }) =>
      $.evolve({
        chat: (chat) => [...chat, message],
        unreadChat: (unread) => $.model.chatOpen || message.authorId === $.model.selfId ? unread : unread + 1
      }),
    LostConnection: ($) => $.evolve({ connection: "Reconnecting" }),
    PublishedLocalTracks: ($, { tracks }) => $.evolve({ published: tracks }),
    ToggledMicrophone: ($, { pressed }) => $.emit(CallEvents.RequestedMicrophone({ enabled: pressed })),
    ToggledCamera: ($, { pressed }) => $.emit(CallEvents.RequestedCamera({ enabled: pressed })),
    ToggledScreenshare: ($, { pressed }) => $.emit(CallEvents.RequestedScreenshare({ enabled: pressed })),
    ToggledHand: ($, { pressed }) => $.evolve({ handRaised: pressed }),
    ToggledChat: ($, { pressed }) => $.evolve({ chatOpen: pressed, unreadChat: 0 }),
    ClickedCloseChat: ($) => $.evolve({ chatOpen: false }),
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
      encodeAnnouncement({ tracks: model.published, status: statusOf(props.local, model.handRaised) }),
      (announcement) =>
        Stream.fromEffect(
          Effect.flatMap(RoomConnection, (connection) => connection.announce(decodeAnnouncement(announcement)))
        ).pipe(Stream.drain)
    )
  ],
  view: (h, model) => {
    const { local, name, roomId } = h.props
    const remote = model.participants.filter((participant) => participant.id !== model.selfId)
    const selfStatus = statusOf(local, model.handRaised)
    const selfTiles: ReadonlyArray<Tile> = [
      { key: "self-camera", kind: "camera", name, self: true, connected: true, status: selfStatus, video: null },
      ...(local.screensharing
        ? [{ key: "self-screen", kind: "screen", name, self: true, connected: true, status: selfStatus, video: null } satisfies Tile]
        : [])
    ]
    const remoteTiles: ReadonlyArray<Tile> = remote.flatMap((participant): ReadonlyArray<Tile> => [
      {
        key: `camera-${participant.id}`,
        kind: "camera",
        name: participant.name,
        self: false,
        connected: participant.connected,
        status: participant.status,
        video: participant.tracks.video
      },
      ...(participant.status.screensharing && participant.tracks.screenVideo !== null
        ? [{
          key: `screen-${participant.id}`,
          kind: "screen",
          name: participant.name,
          self: false,
          connected: participant.connected,
          status: participant.status,
          video: participant.tracks.screenVideo
        } satisfies Tile]
        : [])
    ])
    const tiles = [...selfTiles, ...remoteTiles]
    const screens = tiles.filter((tile) => tile.kind === "screen")
    const cameras = tiles.filter((tile) => tile.kind === "camera")
    const audioTracks = remote.flatMap((participant) => [
      ...(participant.tracks.audio === null ? [] : [participant.tracks.audio]),
      ...(participant.status.screensharing && participant.tracks.screenAudio !== null
        ? [participant.tracks.screenAudio]
        : [])
    ])

    return h.div.class("call", model.chatOpen && "with-chat").children(
      h.header.class("call-header").children(
        h.div.class("brand small").children(
          h.span.class("brand-mark").attr("aria-hidden", "true").children("◉"),
          h.span.class("room-name").children(roomId)
        ),
        h.span.class("connection", model.connection.toLowerCase()).attr("role", "status").children(
          model.connection === "Connected"
            ? `${model.participants.length} in the room`
            : model.connection === "Connecting"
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
            .children(stageTiles(h, model.stage.focus, screens)),
        h.div.class("grid")
          .onMount(MeasureSize().pipe(Mount.map((size) => CallMessage.ResizedStageArea({ area: "grid", size }))))
          .children(stageTiles(h, model.stage.grid, cameras))
      ),
      model.chatOpen && chatView(h, model),
      h.audio.class("audio-sink").attr("aria-hidden", "true").onMount(PlayRemoteAudio({ tracks: audioTracks })),
      local.error !== null && h.p.class("media-error").attr("role", "alert").children(local.error),
      h.footer.class("controls").attr("aria-label", "Call controls").children(
        ControlToggle(h, {
          pressed: local.microphoneOn,
          label: local.microphoneOn ? "Mute microphone" : "Unmute microphone",
          icon: local.microphoneOn ? "microphone" : "microphoneOff",
          className: local.microphoneOn ? "on" : "off",
          onToggle: ({ pressed }) => CallMessage.ToggledMicrophone({ pressed })
        }),
        ControlToggle(h, {
          pressed: local.cameraOn,
          label: local.cameraOn ? "Turn off camera" : "Turn on camera",
          icon: local.cameraOn ? "camera" : "cameraOff",
          className: local.cameraOn ? "on" : "off",
          onToggle: ({ pressed }) => CallMessage.ToggledCamera({ pressed })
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
          pressed: model.chatOpen,
          label: model.chatOpen ? "Close chat" : "Open chat",
          icon: "chat",
          className: model.chatOpen ? "active" : "",
          onToggle: ({ pressed }) => CallMessage.ToggledChat({ pressed }),
          badge: model.unreadChat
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
  Component.provide(PostChat.layer.pipe(Layer.provideMerge(RoomConnection.layer)))
)
