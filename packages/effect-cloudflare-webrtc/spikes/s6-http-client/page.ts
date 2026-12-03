// Spike S-6: does Effect's fetch HttpClient do what the RealtimeApi service
// needs in a browser?
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

declare global {
  interface Window {
    results: Record<string, unknown>;
    done: boolean;
  }
}
window.results = {};

const clientLayer = (init: RequestInit) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, init))
  );

const get = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url));
    return {
      status: response.status,
      body: yield* response.text.pipe(
        Effect.catch((error) => Effect.succeed(`body error: ${String(error)}`))
      )
    };
  });

const describe = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.match({
        onSuccess: (value) => ({ ok: value }),
        onFailure: (error) => ({ error: String(error) })
      })
    )
  );

const main = async () => {
  document.cookie = "spike=1; path=/";

  // 1. Baseline: plain fetch with `redirect: "manual"`.
  const plain = await fetch("/redirect", { redirect: "manual" });
  window.results["1 plain fetch, redirect manual"] = {
    status: plain.status,
    type: plain.type
  };

  // 2. HttpClient with the default RequestInit: fetch follows the redirect.
  window.results["2 HttpClient, default"] = await describe(
    get("/redirect").pipe(Effect.provide(FetchHttpClient.layer))
  );

  // 3. HttpClient with `redirect: "manual"` (API-04, API-05).
  window.results["3 HttpClient, redirect manual"] = await describe(
    get("/redirect").pipe(Effect.provide(clientLayer({ redirect: "manual" })))
  );

  // 4. The same, with the status filter that a real client uses.
  window.results["4 HttpClient, redirect manual, filterStatusOk"] =
    await describe(
      Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(
          HttpClient.filterStatusOk
        );
        const response = yield* client.execute(
          HttpClientRequest.get("/redirect")
        );
        return response.status;
      }).pipe(Effect.provide(clientLayer({ redirect: "manual" })))
    );

  // 5. `credentials` goes to fetch: with "omit", the cookie is not sent.
  window.results["5 HttpClient, credentials default"] = await describe(
    get("/echo").pipe(Effect.provide(FetchHttpClient.layer))
  );
  window.results["5 HttpClient, credentials omit"] = await describe(
    get("/echo").pipe(Effect.provide(clientLayer({ credentials: "omit" })))
  );

  // 6. Interruption aborts the request.
  const fiber = Effect.runFork(
    get("/slow").pipe(Effect.provide(FetchHttpClient.layer))
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  const exit = await Effect.runPromise(
    Fiber.interrupt(fiber).pipe(Effect.exit)
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  window.results["6 interrupt"] = {
    interruptCompleted: Exit.isSuccess(exit),
    serverSawAbort: await fetch("/slow-status").then((r) => r.json())
  };

  // 7. A JSON POST: which headers does the client add? An extra header
  // matters for CORS with a cross-origin prefix.
  window.results["7 POST headers"] = await describe(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const request = yield* HttpClientRequest.post("/echo").pipe(
        HttpClientRequest.bodyJson({ tracks: [] })
      );
      const response = yield* client.execute(request);
      return yield* response.json;
    }).pipe(Effect.provide(FetchHttpClient.layer))
  );
};

void main()
  .catch((error: unknown) => {
    window.results["failure"] = String(error);
  })
  .finally(() => {
    window.done = true;
  });
