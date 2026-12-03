// Core + Schema + HttpClient: one typed request to the proxy route.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TracksResponse } from "./schema";

export const newTracks = (sessionId: string, body: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = yield* HttpClientRequest.post(
      `/partytracks/sessions/${sessionId}/tracks/new`
    ).pipe(HttpClientRequest.bodyJson(body));
    const response = yield* client.execute(request);
    return yield* HttpClientResponse.schemaBodyJson(TracksResponse)(response);
  });

export const HttpLive = FetchHttpClient.layer.pipe(
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, {
      redirect: "manual",
      credentials: "include"
    })
  )
);
