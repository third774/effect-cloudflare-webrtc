// The live tests: push and pull on a real Realtime SFU app, in three browser
// engines, with the Effect API and with the plain API. The server is the
// server route of this package, with the session lock on.
//
//   npm run live                 all browsers, the two APIs
//   npm run live -- chromium     one browser
//   npm run live -- plain        one API ("effect" or "plain")
//   npm run live -- --serve      only the server, for a manual test
//
// It needs `live/.env` with SFU_APP_ID and SFU_APP_TOKEN. Git ignores the
// file.
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

import { routePartyTracksRequest } from "../src/server/index";

import type { BrowserType, Page } from "playwright";

const here = fileURLToPath(new URL(".", import.meta.url));

function readEnv(): Record<string, string> {
  const file = `${here}.env`;
  if (!existsSync(file)) return {};
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)] as const;
    });
  return Object.fromEntries(entries);
}

const env = readEnv();
const appId = env.SFU_APP_ID;
const token = env.SFU_APP_TOKEN;
if (appId === undefined || token === undefined) {
  console.error("live/.env must have SFU_APP_ID and SFU_APP_TOKEN.");
  process.exit(1);
}

// One page for each API. The two pages have the same `window.live`.
const apis = ["effect", "plain"];
const scripts = new Map<string, string>();
for (const api of apis) {
  const bundle = await build({
    entryPoints: [`${here}${api === "effect" ? "page.ts" : "plain.page.ts"}`],
    bundle: true,
    format: "iife",
    write: false,
    target: "es2022"
  });
  scripts.set(`/${api}.js`, bundle.outputFiles[0]?.text ?? "");
}

const server = createServer((incoming, outgoing) => {
  const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host}`);
  const script = scripts.get(url.pathname);
  if (script !== undefined) {
    outgoing.setHeader("content-type", "text/javascript");
    outgoing.end(script);
    return;
  }
  if (!url.pathname.startsWith("/partytracks")) {
    const api = url.pathname === "/plain" ? "plain" : "effect";
    outgoing.setHeader("content-type", "text/html");
    outgoing.end(
      `<!doctype html><body><script src="/${api}.js"></script></body>`
    );
    return;
  }
  const chunks: Buffer[] = [];
  incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
  incoming.on("end", () => {
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    headers.delete("host");
    headers.delete("connection");
    const request = new Request(url, {
      method: incoming.method,
      headers,
      body: body.length === 0 ? undefined : body
    });
    // The session lock is on (the default).
    routePartyTracksRequest({ appId, token, request })
      .then(async (response) => {
        outgoing.statusCode = response.status;
        const contentType = response.headers.get("content-type");
        if (contentType !== null) {
          outgoing.setHeader("content-type", contentType);
        }
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      })
      .catch((error: unknown) => {
        outgoing.statusCode = 502;
        outgoing.end(String(error));
      });
  });
});

const serveOnly = process.argv.includes("--serve");
await new Promise<void>((resolve) =>
  server.listen(serveOnly ? 4174 : 0, "127.0.0.1", resolve)
);
const address = server.address();
const port = typeof address === "object" && address !== null ? address.port : 0;
const origin = `http://localhost:${port}/`;

if (serveOnly) {
  console.log(
    `Open ${origin}effect or ${origin}plain and use window.live in the console.`
  );
  await new Promise(() => {});
}

// --- The test ---------------------------------------------------------------

interface Step {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const sleep = (millis: number) =>
  new Promise((resolve) => setTimeout(resolve, millis));

async function until<A>(
  check: () => Promise<A | undefined | false>,
  timeout = 20_000
): Promise<A | undefined> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result !== undefined && result !== false) return result;
    await sleep(100);
  }
  return undefined;
}

async function runBrowser(
  name: string,
  type: BrowserType,
  api: string
): Promise<Step[]> {
  const steps: Step[] = [];
  const step = (stepName: string, ok: boolean, detail = "") => {
    steps.push({ name: stepName, ok, detail });
    return ok;
  };
  const browser = await type.launch(
    name === "chromium"
      ? { channel: "chromium" }
      : name === "firefox"
        ? {
            firefoxUserPrefs: {
              "media.navigator.streams.fake": true,
              "media.navigator.permission.disabled": true
            }
          }
        : {}
  );
  /** Each warning that a session ended, from the two pages. */
  const sessionEnds: string[] = [];
  const open = async (): Promise<Page> => {
    const page = await browser.newPage();
    page.on("console", (message) => {
      const text = message.text();
      if (text.includes("The session ended")) {
        sessionEnds.push(text.split("\n")[0] ?? text);
      }
    });
    await page.goto(`${origin}${api}`);
    await page.waitForFunction(() => window.live !== undefined);
    return page;
  };

  try {
    const publisher = await open();
    const subscriber = await open();
    const started = Date.now();

    // 1. Push.
    await publisher.evaluate(() => window.live.publish("canvas"));
    const first = await until(() =>
      publisher.evaluate(() => window.live.publishedMetadata[0])
    );
    if (first === undefined) {
      step(
        "push gives metadata",
        false,
        (await publisher.evaluate(() => window.live.log)).join(" | ")
      );
      return steps;
    }
    step("push gives metadata", true, `${Date.now() - started} ms`);

    // 1b. The session lock of the server route.
    const noToken = await fetch(
      `${origin}partytracks/sessions/${first.sessionId}/tracks/new`,
      { method: "POST", body: "{}" }
    );
    step(
      "SRV-04 a request with no session token is refused",
      noToken.status === 401,
      `status ${noToken.status}`
    );

    // 2. Pull on a second page.
    const pullStarted = Date.now();
    await subscriber.evaluate(
      (metadata) => window.live.subscribe("canvas", metadata),
      first
    );
    const received = await until(async () => {
      const result = await subscriber.evaluate(() =>
        window.live.received("canvas")
      );
      return result.bytes > 0 ? result : undefined;
    });
    step(
      "pull receives media",
      received !== undefined,
      received === undefined
        ? (await subscriber.evaluate(() => window.live.log)).join(" | ")
        : `${Date.now() - pullStarted} ms, ${received.bytes} bytes`
    );

    // 3. A track that does not exist (Q-08).
    await subscriber.evaluate(
      (metadata) =>
        window.live.subscribe("missing", {
          ...metadata,
          trackName: "no-such-track"
        }),
      first
    );
    const missing = await until(async () => {
      const state = await subscriber.evaluate(() =>
        window.live.pullState("missing")
      );
      return state?.error === undefined ? undefined : state;
    }, 10_000);
    step(
      "Q-08 pull of a track that does not exist",
      missing?.tag === "Retrying",
      JSON.stringify(missing)
    );
    await subscriber.evaluate(() => window.live.unsubscribe("missing"));

    // 4. A simulcast update of a track that has no simulcast (Q-08).
    const update = await subscriber.evaluate(() =>
      window.live.setPreferredRid("canvas", "h")
    );
    step("Q-08 preferred rid on a track with no simulcast", true, update);

    // 5. Reconnect of the publisher.
    const reconnectStarted = Date.now();
    await publisher.evaluate(() => window.live.killConnection());
    const second = await until(() =>
      publisher.evaluate(() => window.live.publishedMetadata[1])
    );
    step(
      "PUSH-10 the publisher publishes again after its connection ends",
      second !== undefined && second.sessionId !== first.sessionId,
      `${Date.now() - reconnectStarted} ms`
    );
    if (second !== undefined) {
      await subscriber.evaluate(
        (metadata) => window.live.update("canvas", metadata),
        second
      );
      const again = await until(async () => {
        const result = await subscriber.evaluate(() =>
          window.live.received("canvas")
        );
        return result.tracks === 2 && result.bytes > 0 ? result : undefined;
      });
      step(
        "PULL-03 the subscriber pulls the new track",
        again !== undefined,
        again === undefined
          ? (await subscriber.evaluate(() => window.live.log)).join(" | ")
          : `${again.bytes} bytes`
      );
    }

    // 6. Reconnect of the subscriber.
    await subscriber.evaluate(() => window.live.killConnection());
    const repulled = await until(async () => {
      const result = await subscriber.evaluate(() =>
        window.live.received("canvas")
      );
      return result.tracks === 3 && result.bytes > 0 ? result : undefined;
    });
    step(
      "PULL-03 the subscriber pulls again after its connection ends",
      repulled !== undefined,
      repulled === undefined
        ? (await subscriber.evaluate(() => window.live.log)).join(" | ")
        : `${repulled.bytes} bytes`
    );

    // 7. Close.
    await subscriber.evaluate(() => window.live.unsubscribe("canvas"));
    await publisher.evaluate(() => window.live.unpublish("canvas"));
    const closes = await until(async () => {
      const responses = [
        ...(await publisher.evaluate(() => window.live.history())),
        ...(await subscriber.evaluate(() => window.live.history()))
      ].filter(
        (entry) =>
          entry.type === "response" && entry.endpoint.includes("/tracks/close")
      );
      return responses.length >= 2 ? responses : undefined;
    }, 10_000);
    step(
      "CLOSE-04 the two tracks are closed",
      closes !== undefined &&
        closes.every(
          (entry) => entry.type === "response" && entry.status === 200
        ),
      JSON.stringify(closes?.map((entry) => entry.body))
    );

    // 7b. The session can negotiate again after its last track is closed.
    if (second !== undefined) {
      await publisher.evaluate(() => window.live.publish("again"));
      const third = await until(() =>
        publisher.evaluate(() => window.live.publishedMetadata[2])
      );
      step(
        "CLOSE-04 a new push works on the same session after the last track is closed",
        third !== undefined && third.sessionId === second.sessionId,
        third === undefined
          ? (await publisher.evaluate(() => window.live.log))
              .slice(-12)
              .join(" | ")
          : third.sessionId === second.sessionId
            ? ""
            : `The push used a new session: ${(
                await publisher.evaluate(() => window.live.history())
              )
                .slice(-12)
                .map((entry) =>
                  entry.type === "response"
                    ? `${entry.status} ${entry.endpoint.replace(/[0-9a-f]{64}/, "S")}`
                    : `> ${entry.endpoint.replace(/[0-9a-f]{64}/, "S")}`
                )
                .join(" | ")}`
      );
    }

    if (closes === undefined) {
      const compact = async (page: Page) =>
        (await page.evaluate(() => window.live.history()))
          .map((entry) =>
            entry.type === "response"
              ? `${entry.status} ${entry.endpoint.replace(/[0-9a-f]{64}/, "S")}`
              : `> ${entry.endpoint.replace(/[0-9a-f]{64}/, "S")}`
          )
          .join(" | ");
      step("publisher history", false, await compact(publisher));
      step("subscriber history", false, await compact(subscriber));
    }

    step("sessions that ended", true, sessionEnds.join(" | "));

    // 8. All responses that were not a plain success, for the Q-08 table.
    const problems = [
      ...(await publisher.evaluate(() => window.live.history())),
      ...(await subscriber.evaluate(() => window.live.history()))
    ].filter(
      (entry) =>
        entry.type === "response" &&
        (entry.status !== 200 ||
          JSON.stringify(entry.body).includes("errorCode"))
    );
    step("responses with an error", true, JSON.stringify(problems));
  } catch (error) {
    step("the test ran", false, String(error));
  } finally {
    await browser.close();
  }
  return steps;
}

const browsers: ReadonlyArray<readonly [string, BrowserType]> = [
  ["chromium", chromium],
  ["webkit", webkit],
  ["firefox", firefox]
];
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const selected = args.filter((arg) => !apis.includes(arg));
const selectedApis = args.filter((arg) => apis.includes(arg));

let failed = false;
for (const [name, type] of browsers) {
  if (selected.length > 0 && !selected.includes(name)) continue;
  for (const api of apis) {
    if (selectedApis.length > 0 && !selectedApis.includes(api)) continue;
    console.log(`\n## ${name}, ${api} API`);
    const steps = await runBrowser(name, type, api);
    for (const { name: stepName, ok, detail } of steps) {
      if (!ok) failed = true;
      console.log(
        `${ok ? "ok  " : "FAIL"} ${stepName}${detail === "" ? "" : `\n       ${detail}`}`
      );
    }
  }
}

server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
