import { RoomId } from "#domain/Protocol"
import { Command, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Button, Input } from "@effect/ui-kit"
import { Effect, Random, Schema } from "effect"
import { AppNavigation } from "../navigation.ts"

export const HomePageMessage = UiSchema.TaggedEnum({
  ClickedNewMeeting: {},
  CompletedGenerateRoomId: { roomId: RoomId },
  UpdatedRoomCode: { value: Schema.String },
  SubmittedJoinForm: {}
})

const letters = "abcdefghijklmnopqrstuvwxyz"

const randomWord = (length: number) =>
  Effect.map(
    Effect.forEach(Array.from({ length }), () => Random.nextIntBetween(0, letters.length)),
    (indexes) => indexes.map((index) => letters[index]).join("")
  )

// A room name like "kfr-zqpw-tme", as easy to read out as to type.
export const GenerateRoomId = Command.make(
  "GenerateRoomId",
  {},
  () =>
    Effect.map(
      Effect.all([randomWord(3), randomWord(4), randomWord(3)]),
      (words) => HomePageMessage.CompletedGenerateRoomId({ roomId: words.join("-") })
    )
)

const isRoomId = Schema.is(RoomId)

// Accepts a bare room name or a pasted link to a room.
export const parseRoomCode = (code: string): RoomId | null => {
  const trimmed = code.trim().toLowerCase()
  const candidate = trimmed.split("/rooms/").at(-1)?.split(/[?#/]/)[0] ?? ""
  return isRoomId(candidate) ? candidate : null
}

const joinRoom = (roomId: RoomId) => AppNavigation.Room.push({ params: { roomId } }).pipe(Command.asNoop)

export const HomePage = Html.component({
  name: "HomePage",
  model: Schema.Struct({
    roomCode: Schema.String,
    error: Schema.NullOr(Schema.String)
  }),
  message: HomePageMessage
}).make({
  init: () => ({ roomCode: "", error: null }),
  update: {
    ClickedNewMeeting: ($) => $.run(GenerateRoomId.make()),
    CompletedGenerateRoomId: ($, { roomId }) => $.run(joinRoom(roomId)),
    UpdatedRoomCode: ($, { value }) => $.evolve({ roomCode: value, error: null }),
    SubmittedJoinForm: ($) => {
      const roomId = parseRoomCode($.model.roomCode)
      return roomId === null
        ? $.evolve({ error: "Enter a room code like kfr-zqpw-tme, or paste a link to a room." })
        : $.run(joinRoom(roomId))
    }
  },
  head: () => [Head.title("Home")],
  view: (h, model) =>
    h.main.class("home").children(
      h.section.class("home-card").children(
        h.div.class("brand").children(
          h.span.class("brand-mark").attr("aria-hidden", "true").children("◉"),
          h.span("Effect Cloudflare Realtime")
        ),
        h.h1("Video meetings for everyone"),
        h.p.class("lede").children(
          "Each room is its own Durable Object. Audio and video flow through Cloudflare Realtime."
        ),
        h.div.class("home-actions").children(
          Button(h, { onPress: HomePageMessage.ClickedNewMeeting() })
            .class("button primary")
            .children(h.isRunning(GenerateRoomId) ? "Creating…" : "New meeting"),
          h.form.class("join-form").attr("aria-label", "Join a meeting")
            .on("submit", HomePageMessage.SubmittedJoinForm())
            .children(
              Input(h, {
                props: { value: model.roomCode },
                onUpdate: ({ value }) => HomePageMessage.UpdatedRoomCode({ value })
              })
                .class("input")
                .attrs({ placeholder: "Enter a room code", "aria-label": "Room code", autocomplete: "off" }),
              h.button.class("button ghost").attr("type", "submit")
                .disabled(model.roomCode.trim() === "")
                .children("Join")
            )
        ),
        model.error !== null && h.p.class("form-error").attr("role", "alert").children(model.error)
      )
    )
})
