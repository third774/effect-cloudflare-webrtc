// Spike S-3: bundle size of a representative client. Minified with esbuild,
// then gzip and brotli.
//   node s3-bundle-size/run.mjs
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const here = fileURLToPath(new URL(".", import.meta.url));
const entries = [
  [
    "partytracks@0.0.56, PartyTracks class only (rxjs)",
    "rxjs-push-pull-entry.ts"
  ],
  ["partytracks@0.0.56, full client (rxjs)", "rxjs-full-entry.ts"],
  ["effect: core modules", "core-entry.ts"],
  ["effect: core + Schema", "schema-entry.ts"],
  ["effect: core + Schema + HttpClient", "http-entry.ts"]
];

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;
const rows = [];
for (const [name, entry] of entries) {
  const result = await build({
    entryPoints: [`${here}${entry}`],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    write: false,
    logLevel: "warning"
  });
  const code = result.outputFiles[0].contents;
  rows.push({
    bundle: name,
    minified: kb(code.length),
    gzip: kb(gzipSync(code).length),
    brotli: kb(brotliCompressSync(code).length)
  });
}
console.table(rows);
