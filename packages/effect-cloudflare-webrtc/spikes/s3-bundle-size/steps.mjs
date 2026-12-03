// Spike S-3, part 2: what each Effect module adds. Each step is a small
// program that uses one more module.
//   node s3-bundle-size/steps.mjs
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = fileURLToPath(new URL(".", import.meta.url));
const steps = [
  [
    "Effect only",
    `import { Effect } from "effect"; out(Effect.runFork(Effect.succeed(1)));`
  ],
  [
    "+ Layer, Context, ManagedRuntime",
    `import { Context, Effect, Layer, ManagedRuntime } from "effect"; const S = Context.Service("S"); out(ManagedRuntime.make(Layer.succeed(S, 1)).runFork(Effect.succeed(1)));`
  ],
  [
    "+ SubscriptionRef",
    `import { Effect, SubscriptionRef } from "effect"; out(Effect.runFork(SubscriptionRef.make(1)));`
  ],
  [
    "+ Stream (switchMap, zipLatest, changes)",
    `import { Effect, Stream } from "effect"; out(Effect.runFork(Stream.make(1).pipe(Stream.switchMap((n) => Stream.make(n)), Stream.zipLatest(Stream.make(2)), Stream.changes, Stream.runDrain)));`
  ],
  [
    "+ Stream.share",
    `import { Effect, Stream } from "effect"; out(Effect.runFork(Stream.make(1).pipe(Stream.share({ capacity: 1, replay: 1 }), Effect.scoped)));`
  ],
  [
    "+ Schedule (retry)",
    `import { Effect, Schedule } from "effect"; out(Effect.runFork(Effect.retry(Effect.fail(1), Schedule.exponential(250))));`
  ],
  [
    "+ Request, RequestResolver",
    `import { Effect, Exit, Request, RequestResolver } from "effect"; class R extends Request.TaggedClass("R") {} const r = RequestResolver.make((es) => Effect.sync(() => es.forEach((e) => e.completeUnsafe(Exit.succeed(1))))).pipe(RequestResolver.batchN(32)); out(Effect.runFork(Effect.request(new R({}), r)));`
  ],
  [
    "+ RcRef, Semaphore",
    `import { Effect, RcRef, Semaphore } from "effect"; out(Effect.runFork(Effect.gen(function* () { const s = yield* Semaphore.make(1); const r = yield* RcRef.make({ acquire: Effect.succeed(1) }); return yield* s.withPermit(RcRef.get(r)); }).pipe(Effect.scoped)));`
  ],
  [
    "Schema only (Struct decode)",
    `import { Schema } from "effect"; out(Schema.decodeUnknownSync(Schema.Struct({ a: Schema.String, b: Schema.optional(Schema.Literal("x")) })));`
  ],
  [
    "Schema.TaggedError only",
    `import { Schema } from "effect"; class E extends Schema.TaggedError()("E", { a: Schema.String }) {} out(E);`
  ],
  [
    "Data.TaggedError only",
    `import { Data } from "effect"; class E extends Data.TaggedError("E") {} out(E);`
  ],
  [
    "HttpClient + FetchHttpClient only",
    `import { Effect } from "effect"; import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"; out(Effect.runFork(Effect.gen(function* () { const c = yield* HttpClient.HttpClient; return yield* c.execute(HttpClientRequest.get("/")); }).pipe(Effect.provide(FetchHttpClient.layer))));`
  ]
];

const rows = [];
for (const [name, code] of steps) {
  const result = await build({
    stdin: {
      contents: `const out = (v) => { globalThis.out = v; };\n${code}`,
      resolveDir: here,
      loader: "js"
    },
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    write: false,
    logLevel: "warning"
  });
  const bytes = result.outputFiles[0].contents;
  rows.push({
    program: name,
    minified: `${(bytes.length / 1024).toFixed(1)} kB`,
    gzip: `${(gzipSync(bytes).length / 1024).toFixed(1)} kB`
  });
}
console.table(rows);
