// Runs the S-6 page in Chromium, WebKit, and Firefox.
//   node s6-http-client/run.mjs
import { build } from "esbuild";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

const here = fileURLToPath(new URL(".", import.meta.url));
const bundle = await build({
  entryPoints: [`${here}page.ts`],
  bundle: true,
  format: "iife",
  write: false,
  target: "es2022"
});
const script = bundle.outputFiles[0].text;

let slowAborted = false;
const browserHeaders = new Set([
  "host",
  "connection",
  "user-agent",
  "accept-encoding",
  "accept-language",
  "referer",
  "origin",
  "content-length",
  "priority",
  "pragma",
  "cache-control"
]);

const server = createServer((request, response) => {
  const json = (value) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(value));
  };
  switch (request.url) {
    case "/page.js":
      response.setHeader("content-type", "text/javascript");
      return response.end(script);
    case "/redirect":
      response.statusCode = 302;
      response.setHeader("location", "/target");
      return response.end();
    case "/target":
      return json({ redirected: true });
    case "/echo": {
      // Only the headers that are not added by all browsers themselves.
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          ([name]) => !browserHeaders.has(name) && !name.startsWith("sec-")
        )
      );
      return json({ method: request.method, headers });
    }
    case "/slow":
      slowAborted = false;
      request.on("close", () => {
        slowAborted = true;
      });
      return undefined;
    case "/slow-status":
      return json(slowAborted);
    default:
      response.setHeader("content-type", "text/html");
      return response.end(
        `<!doctype html><body><script src="/page.js"></script></body>`
      );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://localhost:${server.address().port}/`;

for (const [name, type] of [
  ["chromium", chromium],
  ["webkit", webkit],
  ["firefox", firefox]
]) {
  const browser = await type.launch();
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.done === true, null, {
    timeout: 20000
  });
  console.log(`\n## ${name} ${browser.version()}`);
  const results = await page.evaluate(() => window.results);
  for (const [key, value] of Object.entries(results)) {
    console.log(`${key}\n  ${JSON.stringify(value)}`);
  }
  await browser.close();
}
server.closeAllConnections();
server.close();
