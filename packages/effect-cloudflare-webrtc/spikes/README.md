# Spikes

Throwaway experiments for the `effect-cloudflare-webrtc` design. The results are in
[`../wiki/07-spike-results.md`](../wiki/07-spike-results.md).

This folder is not a workspace package. It has its own `node_modules`.

```sh
cd packages/effect-cloudflare-webrtc/spikes
npm install
npx playwright install chromium webkit firefox

node s1-user-activation/run.mjs          # S-1, three browsers
node s1-user-activation/run.mjs --serve  # S-1, manual test in a real browser
npx esbuild s2-batching/run.ts --bundle --platform=node --format=esm | node --input-type=module  # S-2
node s3-bundle-size/run.mjs              # S-3, representative client
node s3-bundle-size/steps.mjs            # S-3, each module
node s3-bundle-size/import-style.mjs     # S-3, import style and bundler
node s6-http-client/run.mjs              # S-6, three browsers
```

S-4 and S-5 have no code. They need a Realtime SFU app.
