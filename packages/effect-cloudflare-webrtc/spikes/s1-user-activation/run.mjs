// Runs the S-1 page in Chromium, WebKit, and Firefox with real (trusted)
// clicks, and prints one table for each browser.
//
//   node s1-user-activation/run.mjs            headless
//   node s1-user-activation/run.mjs --headed   to see the prompts
//   node s1-user-activation/run.mjs --serve    only serve the page, for a
//                                              manual test in a real browser
import { build } from "esbuild";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

const headed = process.argv.includes("--headed");
const here = fileURLToPath(new URL(".", import.meta.url));

const bundle = await build({
  entryPoints: [`${here}page.ts`],
  bundle: true,
  format: "iife",
  write: false,
  target: "es2022"
});
const script = bundle.outputFiles[0].text;

const server = createServer((request, response) => {
  if (request.url === "/page.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(script);
    return;
  }
  response.setHeader("content-type", "text/html");
  response.end(`<!doctype html><body><script src="/page.js"></script></body>`);
});
const serveOnly = process.argv.includes("--serve");
await new Promise((resolve) =>
  server.listen(serveOnly ? 4173 : 0, "127.0.0.1", resolve)
);
const url = `http://localhost:${server.address().port}/`;

if (serveOnly) {
  // For a manual test in a real browser (for example Safari). Load the page
  // again before each button, so that one gesture cannot help the next.
  console.log(`Open ${url} and click one button for each page load.`);
  await new Promise(() => {});
}

const variants = [
  "control-direct",
  "rxjs",
  "effect-runFork",
  "effect-yieldNow",
  "effect-switchMap-runFork",
  "effect-switchMap-runSync",
  "effect-deep-runFork",
  "effect-deep-runSync",
  "effect-switchMap-runFork-microtask",
  "effect-deep-runFork-microtask",
  "effect-deep-runSync-microtask",
  "effect-after-await",
  "control-timeout"
];

const browsers = [
  [
    "chromium",
    chromium,
    {
      // The full browser in the new headless mode. The headless shell has no
      // getDisplayMedia.
      channel: "chromium",
      args: [
        "--auto-select-desktop-capture-source=Entire screen",
        "--autoplay-policy=user-gesture-required"
      ]
    }
  ],
  ["webkit", webkit, {}],
  [
    "firefox",
    firefox,
    {
      firefoxUserPrefs: {
        "media.navigator.permission.disabled": true,
        "media.autoplay.default": 5,
        "media.autoplay.blocking_policy": 0
      }
    }
  ]
];

for (const [name, type, options] of browsers) {
  const browser = await type.launch({ headless: !headed, ...options });
  const rows = [];
  for (const variant of variants) {
    // A new page for each variant, so that one gesture cannot help the next.
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.ready === true);
    await page.click(`#${variant}`);
    await page
      .waitForFunction(() => window.results.length > 0, null, {
        timeout: 12000
      })
      .catch(() => undefined);
    const [result] = await page.evaluate(() => window.results);
    rows.push(result ?? { variant, displayMedia: "no result" });
    await page.close();
  }
  console.log(`\n## ${name} ${browser.version()}`);
  console.table(rows.map(({ displayMediaMessage: _message, ...row }) => row));
  for (const row of rows) {
    if (row.displayMediaMessage) {
      console.log(`${row.variant}: ${row.displayMediaMessage}`);
    }
  }
  await browser.close();
}

server.close();
