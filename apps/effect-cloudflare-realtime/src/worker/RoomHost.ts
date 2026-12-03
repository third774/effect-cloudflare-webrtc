import {
  ClientMessage,
  ClientMessageJson,
  closeCodes,
  DisplayName,
  heartbeatRequest,
  heartbeatResponse,
  parseResumeProtocol,
  socketProtocol
} from "#domain/Protocol"
import { CloudflareCluster, CloudflareDurableObjectPrograms } from "@effect/platform-cloudflare"
import { DurableObject } from "cloudflare:workers"
import { Clock, type Context, Effect, Option, Schema } from "effect"
import type { RoomResources } from "./room/RoomHandlers.ts"
import type { Sharding } from "effect/cluster"
import { initialize, registerRoom } from "./Application.ts"
import { Room } from "./room/RoomEntity.ts"
import { flushTraces, invocationContext, remoteParent } from "./Tracing.ts"
import {
  acceptSocket,
  closeSocket,
  makeRoomSequence,
  makeRoomSockets,
  makeRoomStorage,
  readAttachment,
  rememberObjectName
} from "./room/RoomServices.ts"

const decodeName = Schema.decodeUnknownEffect(DisplayName)

// How long a tab waits for the room to let it in.
const connectTimeout = "10 seconds"
const decodeClientMessage = Schema.decodeUnknownEffect(ClientMessageJson)

// What the host programs need from the object.
interface Host {
  readonly state: DurableObjectState
  readonly roomId: string
  readonly sequence: () => number
}

// Upgrades a request to a WebSocket and asks the room to let the tab in.
// The socket opens before the room decides, so the room can send it
// `Welcomed` as its first message. When the room does not let the tab in,
// for any reason, the socket is closed again.
const connect = (host: Host, request: Request) =>
  Effect.gen(function*() {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 })
    }
    const name = yield* decodeName(new URL(request.url).searchParams.get("name")?.trim()).pipe(Effect.option)
    if (Option.isNone(name)) {
      return new Response("A name of 1 to 40 characters is required", { status: 400 })
    }
    const protocolHeader = request.headers.get("Sec-WebSocket-Protocol")
    const resume = parseResumeProtocol(protocolHeader)
    const at = yield* Clock.currentTimeMillis
    const connectionId = crypto.randomUUID()
    const { 0: client, 1: server } = new WebSocketPair()
    acceptSocket(host.state, server, { connectionId, participantId: null, connectedAt: at })

    const rooms = yield* Room.client
    const joined = yield* rooms(host.roomId).Connect({
      seq: host.sequence(),
      connectionId,
      name: name.value,
      resume: resume === null ? null : { participantId: resume.participantId, token: resume.token },
      newParticipant: { participantId: crypto.randomUUID(), resumeToken: crypto.randomUUID() },
      at
    }).pipe(
      Effect.timeout(connectTimeout),
      Effect.as(true),
      Effect.catchCause((cause) => Effect.as(Effect.logWarning("The room did not let a tab in", cause), false))
    )
    if (!joined) {
      closeSocket(server, closeCodes.removed, "Could not join the room")
      return new Response("Could not join the room", { status: 503 })
    }

    const offered = protocolHeader?.split(",").some((part) => part.trim() === socketProtocol) ?? false
    return new Response(null, {
      status: 101,
      webSocket: client,
      ...(offered ? { headers: { "Sec-WebSocket-Protocol": socketProtocol } } : {})
    })
  }).pipe(
    Effect.withSpan("RoomHost.connect", {
      kind: "server",
      parent: remoteParent(request.headers.get("traceparent")),
      attributes: { "room.id": host.roomId }
    })
  )

// Sends one message from a socket to the room. The participant comes from
// the socket, never from the message. A message the room can't read is
// logged and dropped, so one bad client can't take the room down.
const receive = (host: Host, socket: WebSocket, data: string | ArrayBuffer) =>
  Effect.gen(function*() {
    if (typeof data !== "string") return yield* Effect.logWarning("Dropped a binary message")
    const attachment = readAttachment(socket)
    if (Option.isNone(attachment) || attachment.value.participantId === null) {
      return yield* Effect.logWarning("Dropped a message from a socket without a participant")
    }
    const { connectionId, participantId } = attachment.value
    const message = yield* decodeClientMessage(data)
    const at = yield* Clock.currentTimeMillis
    const seq = host.sequence()
    const room = (yield* Room.client)(host.roomId)
    yield* ClientMessage.match(message, {
      Announced: ({ status, tracks }) =>
        room.Announce({ seq, connectionId, participantId, tracks, status, at }, { discard: true }),
      PostedChat: ({ text }) =>
        room.PostChat({ seq, connectionId, participantId, messageId: crypto.randomUUID(), text, at }, {
          discard: true
        }),
      Spoke: () => room.ReportSpeech({ seq, connectionId, participantId, at }, { discard: true })
    }).pipe(
      Effect.withSpan(`RoomHost.receive ${message._tag}`, {
        kind: "consumer",
        parent: remoteParent(message.traceparent),
        attributes: { "room.id": host.roomId, "room.participant.id": participantId }
      })
    )
  }).pipe(
    Effect.catchTag("SchemaError", (error) => Effect.logWarning("Dropped an invalid message", error.message)),
    Effect.catch((error) => Effect.logError("Could not send a message to the room", error))
  )

const disconnect = (host: Host, socket: WebSocket, code: number) =>
  Effect.gen(function*() {
    closeSocket(socket, closeCodes.left, "Left the room")
    const attachment = readAttachment(socket)
    if (Option.isNone(attachment) || attachment.value.participantId === null) return
    const { connectionId, participantId } = attachment.value
    const at = yield* Clock.currentTimeMillis
    const seq = host.sequence()
    const room = (yield* Room.client)(host.roomId)
    yield* room.Close({ seq, connectionId, participantId, code, at }, { discard: true })
  }).pipe(
    Effect.catch((error) => Effect.logError("Could not tell the room that a socket closed", error)),
    Effect.withSpan("RoomHost.disconnect", {
      kind: "server",
      attributes: { "room.id": host.roomId, "websocket.close.code": code }
    })
  )

// The Durable Object class of every cluster entity. It runs the cluster's
// entity program and forwards the cluster's calls to it, like the
// `ClusterEntity` class of `@effect/platform-cloudflare`. It also holds the
// room's hibernatable WebSockets and turns their events into room messages.
//
// The cluster finds this class by its export name, so it must be exported
// as `ClusterEntity`.
export class ClusterEntity extends DurableObject<Env> {
  readonly #program: Promise<CloudflareDurableObjectPrograms.ClusterEntityProgram>
  readonly #host: Host | undefined
  // The room's handlers find these through a weak reference, so the
  // instance holds them for as long as it lives.
  readonly #resources: RoomResources | undefined

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(heartbeatRequest, heartbeatResponse))
    const name = rememberObjectName(ctx.storage, ctx.id.name)
    const address = name === undefined ? undefined : CloudflareCluster.decodeName(name)
    if (address !== undefined && address.type === Room.type) {
      this.#host = { state: ctx, roomId: address.id, sequence: makeRoomSequence(ctx.storage) }
      this.#resources = {
        sockets: makeRoomSockets(ctx),
        storage: makeRoomStorage(ctx.storage)
      }
      registerRoom(address.id, this.#resources)
    }
    // The object takes no event until the cluster is built and the entity
    // program has started. If the build hangs, Cloudflare ends this wait
    // after 30 seconds and resets the object.
    this.#program = initialize(env).then(() =>
      Effect.runPromise(CloudflareDurableObjectPrograms.makeClusterEntityProgram(ctx))
    )
    void ctx.blockConcurrencyWhile(() => this.#program)
  }

  async #entity<A>(f: (program: CloudflareDurableObjectPrograms.ClusterEntityProgram) => Effect.Effect<A>): Promise<A> {
    const program = await this.#program
    try {
      return await Effect.runPromise(f(program))
    } finally {
      this.ctx.waitUntil(initialize(this.env).then(flushTraces))
    }
  }

  async #room<A>(
    f: (host: Host) => Effect.Effect<A, never, Sharding.Sharding>,
    otherwise: A
  ): Promise<A> {
    if (this.#host === undefined) return otherwise
    const host = this.#host
    const context: Context.Context<Sharding.Sharding> = await initialize(this.env)
    try {
      return await Effect.runPromise(Effect.provideContext(f(host), invocationContext(context)))
    } finally {
      this.ctx.waitUntil(flushTraces(context))
    }
  }

  override alarm(): Promise<void> {
    return this.#entity((program) => program.alarm())
  }

  hold(): Promise<void> {
    return this.#entity((program) => program.hold())
  }

  invoke(
    envelopeText: string,
    discard: boolean,
    delivery?: CloudflareDurableObjectPrograms.EntityDeliveryOptions
  ): Promise<CloudflareDurableObjectPrograms.EntityInvokeResult> {
    return this.#entity((program) => program.invoke(envelopeText, discard, delivery))
  }

  acknowledge(requestId: string, replyId: string): Promise<ReadonlyArray<string>> {
    return this.#entity((program) => program.acknowledge(requestId, replyId))
  }

  interrupt(storageRequestId: string, clientRequestId = storageRequestId): Promise<void> {
    return this.#entity((program) => program.interrupt(storageRequestId, clientRequestId))
  }

  reset(requestId: string): Promise<void> {
    return this.#entity((program) => program.reset(requestId))
  }

  deliverReply(requestId: string, reply: string): Promise<boolean> {
    return this.#entity((program) => program.deliverReply(requestId, reply))
  }

  override fetch(request: Request): Promise<Response> {
    return this.#room((host) => connect(host, request), new Response("Not found", { status: 404 }))
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#room((host) => receive(host, socket, message), undefined)
  }

  override webSocketClose(socket: WebSocket, code: number): Promise<void> {
    return this.#room((host) => disconnect(host, socket, code), undefined)
  }

  override webSocketError(socket: WebSocket): Promise<void> {
    return this.#room((host) => disconnect(host, socket, closeCodes.abnormal), undefined)
  }
}
