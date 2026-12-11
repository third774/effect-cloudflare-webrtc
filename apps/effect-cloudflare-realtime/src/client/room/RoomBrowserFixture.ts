import { Effect, Layer } from "effect"
import { RoomBrowser, type RoomSocketHandlers } from "./RoomBrowser.ts"

export type FakeSocketState = "connecting" | "open" | "closed"

export interface FakeRoomSocket {
  readonly url: string
  readonly protocols: ReadonlyArray<string>
  // The data that the client sent, in order.
  readonly sent: ReadonlyArray<string>
  readonly state: () => FakeSocketState
  // The room accepts the socket.
  readonly open: () => void
  // The room sends a message.
  readonly receive: (data: string) => void
  // The room or the network closes the socket.
  readonly drop: (code: number) => void
}

export interface RoomBrowserFixture {
  // The sockets that the client opened, in order.
  readonly sockets: ReadonlyArray<FakeRoomSocket>
  // The socket at the index. Throws if the client did not open it.
  readonly socket: (index: number) => FakeRoomSocket
  // Fires `pagehide`.
  readonly hidePage: () => void
  readonly layer: Layer.Layer<RoomBrowser>
}

export interface RoomBrowserOptions {
  readonly pageUrl?: string
  // Runs after the client opens a socket, before `openSocket` returns. Do not
  // open the socket in this hook. Open it later.
  readonly onCreate?: (socket: FakeRoomSocket) => void
  // Runs after the client sends data, so that the test can answer at once.
  readonly onSend?: (socket: FakeRoomSocket, data: string) => void
}

// A browser for `RoomConnection` without a network. The test drives each
// socket. Each close calls the client's handler at once.
export const makeRoomBrowser = (options: RoomBrowserOptions = {}): RoomBrowserFixture => {
  const sockets: Array<FakeRoomSocket> = []
  const pageHideListeners = new Set<() => void>()

  const makeSocket = (url: string, protocols: ReadonlyArray<string>, handlers: RoomSocketHandlers) => {
    let state: FakeSocketState = "connecting"
    const sent: Array<string> = []
    const close = (code: number) => {
      if (state === "closed") return
      state = "closed"
      handlers.onClose(code)
    }
    const socket: FakeRoomSocket = {
      url,
      protocols: [...protocols],
      sent,
      state: () => state,
      open: () => {
        state = "open"
        handlers.onOpen()
      },
      receive: (data) => handlers.onMessage(data),
      drop: close
    }
    return { socket, close, send: (data: string) => sent.push(data) }
  }

  const layer = Layer.succeed(RoomBrowser, RoomBrowser.of({
    pageUrl: () => options.pageUrl ?? "https://example.org/",
    openSocket: (url, protocols, handlers) => {
      const { close, send, socket } = makeSocket(url, protocols, handlers)
      sockets.push(socket)
      options.onCreate?.(socket)
      return {
        isOpen: () => socket.state() === "open",
        send: (data) => {
          send(data)
          options.onSend?.(socket, data)
        },
        close: (code) => close(code)
      }
    },
    onPageHide: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          pageHideListeners.add(listener)
        }),
        () =>
          Effect.sync(() => {
            pageHideListeners.delete(listener)
          })
      )
  }))

  return {
    sockets,
    socket: (index) => {
      const socket = sockets[index]
      if (socket === undefined) throw new Error(`The client did not open socket ${index}`)
      return socket
    },
    hidePage: () => {
      for (const listener of [...pageHideListeners]) listener()
    },
    layer
  }
}
