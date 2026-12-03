import "webrtc-adapter"
import "./styles.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"
import { TracingLive } from "./Tracing.ts"

const root = document.getElementById("app")
if (root === null) throw new Error("The page has no #app element")

const Main = BrowserHost.mount(App, Router.props(AppRoute), root).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
  Layer.provide(TracingLive)
)

Layer.launch(Main).pipe(Effect.runFork)
