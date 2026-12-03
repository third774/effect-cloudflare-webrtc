import { Context, Effect, Layer } from "effect"

const storageKey = "effect-cloudflare-realtime:name"

// The display name the user joined with last, so the next room asks once.
export class NameStore extends Context.Service<NameStore, {
  readonly load: Effect.Effect<string>
  readonly save: (name: string) => Effect.Effect<void>
}>()("calls/NameStore") {
  static readonly layerLocalStorage = Layer.succeed(
    NameStore,
    NameStore.of({
      load: Effect.sync(() => window.localStorage.getItem(storageKey) ?? ""),
      save: (name) => Effect.sync(() => window.localStorage.setItem(storageKey, name))
    })
  )
}
