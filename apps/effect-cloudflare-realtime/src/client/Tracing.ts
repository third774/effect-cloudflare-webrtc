import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"

// In local development, the browser sends its spans to the trace viewer that
// `pnpm traces` starts, through the `/otlp` proxy of the Vite server. The
// Worker sends its spans there too, so one trace goes from the browser to
// the room.
export const TracingLive: Layer.Layer<never> = import.meta.env.DEV
  ? OtlpTracer.layer({
    url: new URL("/otlp/v1/traces", window.location.origin).href,
    resource: { serviceName: "effect-cloudflare-realtime-browser" }
  }).pipe(Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer]))
  : Layer.empty
