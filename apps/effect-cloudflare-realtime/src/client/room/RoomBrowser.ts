import { Context, Effect, Layer, type Scope } from "effect"

export interface RoomSocketHandlers {
  readonly onOpen: () => void
  // The `data` of the socket's message event.
  readonly onMessage: (data: unknown) => void
  readonly onClose: (code: number) => void
}

export interface RoomSocket {
  readonly isOpen: () => boolean
  readonly send: (data: string) => void
  readonly close: (code: number, reason: string) => void
}

// The browser APIs that `RoomConnection` uses. Tests give a fake.
export class RoomBrowser extends Context.Service<RoomBrowser, {
  // The URL of the page now.
  readonly pageUrl: () => string
  // Opens a socket and connects the handlers to its events.
  readonly openSocket: (url: string, protocols: ReadonlyArray<string>, handlers: RoomSocketHandlers) => RoomSocket
  // Calls the listener on each `pagehide` while the scope is open.
  readonly onPageHide: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
}>()("calls/RoomBrowser") {
  static readonly layer = Layer.succeed(RoomBrowser, RoomBrowser.of({
    pageUrl: () => window.location.href,
    openSocket: (url, protocols, handlers) => {
      const ws = new WebSocket(url, [...protocols])
      ws.addEventListener("open", () => handlers.onOpen())
      ws.addEventListener("message", (event) => handlers.onMessage(event.data))
      ws.addEventListener("close", (event) => handlers.onClose(event.code))
      return {
        isOpen: () => ws.readyState === WebSocket.OPEN,
        send: (data) => ws.send(data),
        close: (code, reason) => ws.close(code, reason)
      }
    },
    onPageHide: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => window.addEventListener("pagehide", listener)),
        () => Effect.sync(() => window.removeEventListener("pagehide", listener))
      )
  }))
}
