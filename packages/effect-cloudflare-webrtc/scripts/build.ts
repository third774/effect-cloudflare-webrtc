import { build } from "tsdown";

await build({
  entry: {
    "client/index": "src/client/index.ts",
    "react/index": "src/react/index.ts",
    "server/index": "src/server/index.ts",
    "effect/server/index": "src/effect/server/index.ts",
    "effect/client/index": "src/effect/client/index.ts"
  },
  sourcemap: true,
  clean: true,
  format: "esm",
  dts: true,
  skipNodeModulesBundle: true,
  fixedExtension: false
});

process.exit(0);
