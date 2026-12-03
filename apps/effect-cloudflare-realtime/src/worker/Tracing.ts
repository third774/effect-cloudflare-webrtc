import { makeCloudflareTracer } from "cloudflare-effect-tracer"
import { Context, Effect, Layer, Option, Tracer } from "effect"
import { FetchHttpClient, Headers as HttpHeaders, HttpTraceContext } from "effect/http"
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability"

// Sends the spans that the isolate has not sent yet. Outside local
// development, there is nothing to send.
const FlushTraces = Context.Reference<Effect.Effect<void>>("calls/FlushTraces", {
  defaultValue: () => Effect.void
})

// In local development, the Worker and the Durable Objects send their spans
// to the trace viewer that `pnpm traces` starts. The browser sends its spans
// there too, so one trace goes from the browser to the room.
export const TracingLive: Layer.Layer<never> = import.meta.env.DEV
  ? Layer.effect(FlushTraces, Effect.map(OtlpExporter.Flusher, (flusher) => flusher.flush)).pipe(
    Layer.provideMerge(OtlpTracer.layer({
      url: "http://localhost:4318/v1/traces",
      resource: { serviceName: "effect-cloudflare-realtime-worker" }
    })),
    Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer])
  )
  : Layer.empty

// Cloudflare can stop an invocation when it returns, so each invocation
// keeps the isolate until its spans are sent.
export const flushTraces = (context: Context.Context<never>): Promise<void> =>
  Effect.runPromise(Context.get(context, FlushTraces))

// Gives one Worker or Durable Object invocation its own tracer, so its Effect
// spans are children of the invocation's Cloudflare trace. The tracer must be
// made in the invocation that it traces. In local development, the spans
// also go to the trace viewer.
export const invocationContext = <Services>(context: Context.Context<Services>): Context.Context<Services> =>
  Context.add(
    context,
    Tracer.Tracer,
    makeCloudflareTracer(import.meta.env.DEV ? { delegate: Context.get(context, Tracer.Tracer) } : undefined)
  )

// The span that sent a message, from its W3C `traceparent` value.
export const remoteParent = (traceparent: string | null | undefined): Tracer.ExternalSpan | undefined =>
  traceparent === null || traceparent === undefined
    ? undefined
    : Option.getOrUndefined(HttpTraceContext.w3c(HttpHeaders.fromInput({ traceparent })))

// A copy of the request whose trace headers name the current span, so that
// the receiver's spans are its children.
export const withTraceHeaders = (request: Request): Effect.Effect<Request> =>
  Effect.currentSpan.pipe(
    Effect.map((span) => {
      const headers = new Headers(request.headers)
      for (const [name, value] of Object.entries(HttpTraceContext.toHeaders(span))) headers.set(name, value)
      return new Request(request, { headers })
    }),
    Effect.orElseSucceed(() => request)
  )
