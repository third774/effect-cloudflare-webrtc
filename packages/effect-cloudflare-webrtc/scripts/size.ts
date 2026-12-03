// Reports the size of each entry point as an application bundles it:
// minified, with `effect` included. Run at the end of each phase.
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";

const packageJson: unknown = JSON.parse(readFileSync("package.json", "utf8"));

function entryPoints(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  if (!("exports" in value)) return [];
  const { exports } = value;
  if (typeof exports !== "object" || exports === null) return [];
  return Object.keys(exports);
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;

const rows = [];
for (const entry of entryPoints(packageJson)) {
  const result = await build({
    entryPoints: [`src/${entry.replace("./", "")}/index.ts`],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    external: ["react"],
    write: false,
    logLevel: "warning"
  });
  const code = result.outputFiles[0]?.contents;
  if (code === undefined) continue;
  rows.push({
    entry,
    minified: kb(code.length),
    gzip: kb(gzipSync(code).length),
    brotli: kb(brotliCompressSync(code).length)
  });
}

console.table(rows);
