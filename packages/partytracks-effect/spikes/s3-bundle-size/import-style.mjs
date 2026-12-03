// Spike S-3, part 3: does the import style or the bundler change the size?
//   node s3-bundle-size/import-style.mjs
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = fileURLToPath(new URL(".", import.meta.url));
const programs = {
  "Effect only": {
    barrel: `import { Effect } from "effect"; out(Effect.runFork(Effect.succeed(1)));`,
    deep: `import * as Effect from "effect/Effect"; out(Effect.runFork(Effect.succeed(1)));`,
    named: `import { runFork, succeed } from "effect/Effect"; out(runFork(succeed(1)));`
  },
  Stream: {
    barrel: `import { Effect, Stream } from "effect"; out(Effect.runFork(Stream.make(1).pipe(Stream.switchMap((n) => Stream.make(n)), Stream.runDrain)));`,
    deep: `import * as Effect from "effect/Effect"; import * as Stream from "effect/Stream"; out(Effect.runFork(Stream.make(1).pipe(Stream.switchMap((n) => Stream.make(n)), Stream.runDrain)));`,
    named: `import { runFork } from "effect/Effect"; import { make, switchMap, runDrain } from "effect/Stream"; out(runFork(make(1).pipe(switchMap((n) => make(n)), runDrain)));`
  },
  "Schema decode": {
    barrel: `import { Schema } from "effect"; out(Schema.decodeUnknownSync(Schema.Struct({ a: Schema.String })));`,
    deep: `import * as Schema from "effect/Schema"; out(Schema.decodeUnknownSync(Schema.Struct({ a: Schema.String })));`,
    named: `import { decodeUnknownSync, Struct, String } from "effect/Schema"; out(decodeUnknownSync(Struct({ a: String })));`
  }
};

const size = (bytes) =>
  `${(bytes.length / 1024).toFixed(1)} / ${(gzipSync(bytes).length / 1024).toFixed(1)} kB`;

const withEsbuild = async (code) => {
  const result = await build({
    stdin: { contents: code, resolveDir: here, loader: "js" },
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    write: false,
    logLevel: "warning"
  });
  return result.outputFiles[0].contents;
};

let rolldown;
try {
  ({ rolldown } = await import(
    new URL("../../../../node_modules/rolldown/dist/index.mjs", import.meta.url)
  ));
} catch {
  rolldown = undefined;
}

const withRolldown = async (code) => {
  const bundle = await rolldown({
    input: "entry",
    cwd: here,
    platform: "browser",
    plugins: [
      {
        name: "virtual-entry",
        resolveId: (id) => (id === "entry" ? `${here}__entry.js` : undefined),
        load: (id) => (id === `${here}__entry.js` ? code : undefined)
      }
    ],
    logLevel: "silent"
  });
  const { output } = await bundle.generate({ format: "esm", minify: true });
  return Buffer.from(output[0].code);
};

const rows = [];
for (const [name, styles] of Object.entries(programs)) {
  for (const [style, code] of Object.entries(styles)) {
    const source = `const out = (v) => { globalThis.out = v; };\n${code}`;
    rows.push({
      program: name,
      "import style": style,
      "esbuild (min / gzip)": size(await withEsbuild(source)),
      "rolldown (min / gzip)": rolldown
        ? size(await withRolldown(source))
        : "not available"
    });
  }
}
console.table(rows);
