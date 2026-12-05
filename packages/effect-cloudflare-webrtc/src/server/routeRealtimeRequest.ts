import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Realtime from "../effect/server/Realtime";

export {
  sessionTokenHeader,
  sessionTokenInvalidCode,
  invalidPathCode,
  pathEscapesSession
} from "../effect/server/Realtime";

export interface RouteRealtimeRequestOptions
  extends Realtime.RouteRealtimeRequestOptions {
  /** Replaces the global fetch. */
  fetch?: typeof fetch;
}

export function routeRealtimeRequest({
  fetch: send,
  ...options
}: RouteRealtimeRequestOptions): Promise<Response> {
  return Realtime.routeRealtimeRequest(options).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, send ?? globalThis.fetch),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.runPromise
  );
}
