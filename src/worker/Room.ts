import { heartbeatRequest, heartbeatResponse } from "#domain/Protocol"
import { DurableObject } from "cloudflare:workers"
import { Layer, ManagedRuntime } from "effect"
import * as RoomPrograms from "./room/RoomPrograms.ts"
import { RoomServicesLive, RoomState } from "./room/RoomServices.ts"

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
      RoomServicesLive.pipe(Layer.provide(Layer.succeed(RoomState, ctx)))
    )
  }

  override fetch(request: Request): Promise<Response> {
    return this.#runtime.runPromise(RoomPrograms.join(request))
  }

  participants() {
    return this.#runtime.runPromise(RoomPrograms.summary)
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.receive(socket, message))
  }

  override webSocketClose(socket: WebSocket): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.leave(socket))
  }

  override webSocketError(socket: WebSocket): Promise<void> {
    return this.#runtime.runPromise(RoomPrograms.leave(socket))
  }
}
