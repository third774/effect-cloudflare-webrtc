import { Command, Head, Router, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Schema } from "effect"
import { AppNavigation } from "./navigation.ts"
import { HomePage } from "./pages/HomePage.ts"
import { RoomPage } from "./pages/rooms/RoomPage.ts"
import { AppRoute } from "./routes.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedBackHome: {}
})

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: {
    ChangedRoute: (_, { route }) => ({ route }),
    ClickedBackHome: ($) => $.run(AppNavigation.Home.push().pipe(Command.asNoop))
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Effect Cloudflare Realtime`),
    HtmlHead.lang("en")
  ],
  view: (h, { route }) =>
    AppRoute.match(route, {
      Home: (route) => HomePage(h, { key: AppRoute.printPath(route) }),
      Room: (route) =>
        RoomPage(h, {
          key: AppRoute.printPath(route),
          props: { roomId: route.params.roomId }
        }),
      NotFound: () =>
        h.main.class("home").children(
          h.section.class("home-card").children(
            h.h1("This page doesn't exist"),
            h.p.class("lede").children("Room codes use lowercase letters, digits and dashes."),
            h.button.class("button primary").on("click", AppMessage.ClickedBackHome()).children("Back home")
          )
        )
    })
})
