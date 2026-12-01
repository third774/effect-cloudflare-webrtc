import { closeCodes, heartbeatRequest, heartbeatResponse } from "#domain/Protocol"
import { DurableObject } from "cloudflare:workers"
import { Layer, ManagedRuntime } from "effect"
import * as RoomPrograms from "./room/RoomPrograms.ts"
import { RoomContext } from "./room/RoomServices.ts"
import { RoomLive } from "./room/RoomStore.ts"

// One Durable Object per room. The class only forwards the runtime's events
// to the room's Effect programs, which run on a runtime built once per
// object from its own state.
export class Room extends DurableObject<Env> {
  readonly #runtime

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(heartbeatRequest, heartbeatResponse)
    )
    this.#runtime = ManagedRuntime.make(
      RoomLive.pipe(Layer.provide(Layer.succeed(RoomContext, ctx)))
    )
    // The object starts after a deploy, a crash or hibernation. Before it
    // takes any event, it loads the model and matches it to the sockets that
    // are still open.
    void ctx.blockConcurrencyWhile(() => this.#runtime.runPromise(RoomPrograms.start))
  }

  override fetch(request: Request): Promise<Response> {
    return this.#runtime.runPromise(RoomPrograms.connect(request))
  }

  participants() {
    return this.#runtime.runPromise(RoomPrograms.summary)
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.receive(socket, message))
  }

  override webSocketClose(socket: WebSocket, code: number): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.disconnect(socket, code))
  }

  override webSocketError(socket: WebSocket): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.disconnect(socket, closeCodes.abnormal))
  }

  override alarm(): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.alarm)
  }
}
