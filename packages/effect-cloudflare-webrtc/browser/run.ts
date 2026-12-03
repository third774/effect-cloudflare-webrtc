// Browser tests: code that is only browser API calls runs in real browser
// engines. Each `*.page.ts` file of this directory is one test page. It sets
// `window.runTests`.
//
//   npm run check:browser                 all pages, all browsers
//   npm run check:browser -- chromium     one browser
//   npm run check:browser -- fallback     one page
import { build } from "esbuild";
import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

import type { BrowserType } from "playwright";

export interface BrowserTestResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  /** The browser of the test environment cannot do this. */
  readonly skipped: boolean;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const browsers: ReadonlyArray<readonly [string, BrowserType]> = [
  ["chromium", chromium],
  ["webkit", webkit],
  ["firefox", firefox]
];
const browserNames = browsers.map(([name]) => name);
const args = process.argv.slice(2);
const selectedBrowsers = args.filter((arg) => browserNames.includes(arg));
const selectedPages = args.filter((arg) => !browserNames.includes(arg));

const pages = readdirSync(here)
  .filter((file) => file.endsWith(".page.ts"))
  .map((file) => file.replace(".page.ts", ""))
  .filter((page) => selectedPages.length === 0 || selectedPages.includes(page));

const scripts = new Map<string, string>();
for (const page of pages) {
  const bundle = await build({
    entryPoints: [`${here}${page}.page.ts`],
    bundle: true,
    format: "iife",
    write: false,
    target: "es2022"
  });
  scripts.set(page, bundle.outputFiles[0]?.text ?? "");
}

const server = createServer((incoming, outgoing) => {
  const name = (incoming.url ?? "/").slice(1);
  const script = scripts.get(name.replace(".js", ""));
  if (script === undefined) {
    outgoing.statusCode = 404;
    outgoing.end();
  } else if (name.endsWith(".js")) {
    outgoing.setHeader("content-type", "text/javascript");
    outgoing.end(script);
  } else {
    outgoing.setHeader("content-type", "text/html");
    outgoing.end(
      `<!doctype html><body><script src="/${name}.js"></script></body>`
    );
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const port = typeof address === "object" && address !== null ? address.port : 0;

let failed = false;
for (const [browserName, type] of browsers) {
  if (selectedBrowsers.length > 0 && !selectedBrowsers.includes(browserName)) {
    continue;
  }
  const browser = await type.launch(
    browserName === "chromium"
      ? {
          channel: "chromium",
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream"
          ]
        }
      : browserName === "firefox"
        ? {
            firefoxUserPrefs: {
              "media.navigator.streams.fake": true,
              "media.navigator.permission.disabled": true
            }
          }
        : {}
  );
  for (const pageName of pages) {
    console.log(`\n## ${browserName}: ${pageName}`);
    const page = await browser.newPage();
    try {
      await page.exposeFunction("userClick", () => page.mouse.click(5, 5));
      await page.goto(`http://localhost:${port}/${pageName}`);
      await page.waitForFunction(() => window.runTests !== undefined);
      const results = await page.evaluate(() => window.runTests());
      for (const { name, ok, detail, skipped } of results) {
        if (!ok) failed = true;
        const status = skipped ? "skip" : ok ? "ok  " : "FAIL";
        console.log(
          `${status} ${name}${detail === "" ? "" : `\n       ${detail}`}`
        );
      }
    } catch (error) {
      failed = true;
      console.log(`FAIL the page ran\n       ${String(error)}`);
    }
    await page.close();
  }
  await browser.close();
}

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
