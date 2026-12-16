// The live tests: push and pull on a real Realtime SFU app, in three browser
// engines, with the Effect API and with the plain API. The server is the
// server route of this package, with the session lock on.
//
//   npm run live                 all browsers, the two APIs
//   npm run live -- chromium     one browser
//   npm run live -- plain        one API ("effect" or "plain")
//   npm run live -- --server-events   only the server-events scenario
//   npm run live -- --serve      only the server, for a manual test
//
// It needs `live/.env` with SFU_APP_ID and SFU_APP_TOKEN. Git ignores the
// file.
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

import { routeRealtimeRequest } from "../src/server/index";

import type { BrowserType, Page } from "playwright";
import type { HistoryEntry } from "./api";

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
  if (!url.pathname.startsWith("/realtime")) {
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
    routeRealtimeRequest({ appId, token, request })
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

type Report = (name: string, ok: boolean, detail?: string) => boolean;

/** A value from the API history that is short enough for the output. */
function short(value: unknown): unknown {
  if (typeof value === "string")
    return value.length > 80
      ? `${value.slice(0, 80)}... (${value.length} chars)`
      : value;
  if (Array.isArray(value)) return value.map(short);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === "sessionToken" ? "<redacted>" : short(entry)
      ])
    );
  }
  return value;
}

function describeEvent(entry: HistoryEntry): string {
  const endpoint = entry.endpoint.replace(/[0-9a-f]{64}/g, "S");
  const body = JSON.stringify(short(entry.body));
  return entry.type === "request"
    ? `> ${entry.method} ${endpoint} ${body}`
    : `${entry.status} ${endpoint} ${body}`;
}

/** The media sections of an offer, for the output. */
function offerSections(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  if (!("sessionDescription" in body)) return "";
  const description = body.sessionDescription;
  if (typeof description !== "object" || description === null) return "";
  if (!("sdp" in description)) return "";
  const { sdp } = description;
  if (typeof sdp !== "string") return "";
  return sdp
    .split("\r\n")
    .filter(
      (line) =>
        line.startsWith("m=") ||
        line.startsWith("a=mid:") ||
        line.startsWith("a=group:") ||
        line.startsWith("a=inactive") ||
        line.startsWith("a=sendonly")
    )
    .join(", ");
}

const isResponseFor = (
  entry: HistoryEntry,
  path: string
): entry is Extract<HistoryEntry, { type: "response" }> =>
  entry.type === "response" && entry.endpoint.includes(path);

/** How many tracks a `tracks/close` response says are closed. */
function closedTracks(entry: HistoryEntry): number {
  if (entry.type !== "response") return 0;
  const body = entry.body;
  if (typeof body !== "object" || body === null || !("tracks" in body))
    return 0;
  const { tracks } = body;
  return Array.isArray(tracks) ? tracks.length : 0;
}

/** The log of a page, for the detail of a failed step. */
async function logOf(page: Page): Promise<string> {
  return (await page.evaluate(() => window.live.log)).slice(-8).join(" | ");
}

async function runServerEventsScenario(
  open: () => Promise<Page>,
  step: Report
) {
  const page = await open();
  try {
    await page.evaluate(() => {
      // Cloudflare does not publish a message format. Exercise the actual
      // negotiated channel with synthetic messages once the transport opens.
      const create = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (
        label,
        options
      ) {
        const channel = create.call(this, label, options);
        if (label === "server-events") {
          channel.addEventListener("open", () => {
            for (const data of [
              "not JSON",
              '{"future":true}',
              new ArrayBuffer(3)
            ]) {
              channel.dispatchEvent(new MessageEvent("message", { data }));
            }
          });
        }
        return channel;
      };
      window.live.listen();
      window.live.listen();
    });
    const delivered = await until(
      () =>
        page.evaluate(async () => {
          const { messages } = window.live;
          // Firefox finishes its video reservation after channel.open.
          const current = await window.live.session();
          return (
            current.tag === "Open" &&
            messages.filter((x) => x === "not JSON").length === 2 &&
            messages.filter((x) => x === '{"future":true}').length === 2 &&
            messages.filter(
              (x) => x instanceof ArrayBuffer && x.byteLength === 3
            ).length === 2
          );
        }),
      15000
    );
    const session = await page.evaluate(() => window.live.session());
    const history = await page.evaluate(() => window.live.history());
    step(
      "two listeners share one open server-events channel before media",
      delivered === true &&
        session.connectionState === "connected" &&
        history.filter((entry) =>
          isResponseFor(entry, "/datachannels/establish")
        ).length === 1,
      history
        .filter((entry) => entry.type === "response")
        .map((entry) => `${entry.endpoint.split("/").at(-1)} ${entry.status}`)
        .join(", ")
    );
    if (!delivered) return;
    await page.evaluate(() => window.live.publish("after-events"));
    const published = await until(() =>
      page.evaluate(() => window.live.publishedMetadata[0])
    );
    step(
      "publish on the same session after server-events",
      published !== undefined && published.sessionId === session.sessionId
    );
    await page.evaluate(() => window.live.killConnection());
    const replacement = await until(() =>
      page.evaluate(async () => {
        const current = await window.live.session();
        return current.connectionState === "connected" &&
          window.live.messages.filter((item) => item === "not JSON").length ===
            4
          ? current.sessionId
          : undefined;
      })
    );
    step(
      "server-events listeners follow the replacement session",
      replacement !== undefined && replacement !== session.sessionId
    );
  } finally {
    await page.close();
  }
}

async function runBatchCloseScenario(
  open: () => Promise<Page>,
  step: Report
): Promise<void> {
  const publisher = await open();
  const subscriber = await open();
  try {
    await publisher.evaluate(() => window.live.publish("first"));
    await until(async () => {
      const count = await publisher.evaluate(
        () => window.live.publishedMetadata.length
      );
      return count >= 1 ? count : undefined;
    }, 30_000);
    await publisher.evaluate(() => window.live.publish("second"));
    const published = await until(async () => {
      const count = await publisher.evaluate(
        () => window.live.publishedMetadata.length
      );
      return count >= 2 ? count : undefined;
    }, 30_000);
    if (
      !step(
        "BUG-56 two tracks are published",
        published === 2,
        `${published ?? 0} metadata; session ${JSON.stringify(
          await publisher.evaluate(() => window.live.session())
        )}; ${await logOf(publisher)}; ${(
          await publisher.evaluate(() => window.live.history())
        )
          .map(describeEvent)
          .join(" || ")}`
      )
    ) {
      return;
    }
    const session = await publisher.evaluate(() => window.live.session());
    const start = (await publisher.evaluate(() => window.live.history()))
      .length;

    // Both closes in the same turn of the event loop, so that they batch.
    await publisher.evaluate(() =>
      window.live.unpublishMany(["first", "second"])
    );
    const events = await until(async () => {
      const entries = (
        await publisher.evaluate(() => window.live.history())
      ).slice(start);
      const closed = entries
        .filter((entry) => isResponseFor(entry, "/tracks/close"))
        .reduce((count, entry) => count + closedTracks(entry), 0);
      return closed >= 2 ? entries : undefined;
    }, 20_000);
    const closeRequests =
      events?.filter(
        (entry) =>
          entry.type === "request" && entry.endpoint.includes("/tracks/close")
      ).length ?? 0;
    step(
      "BUG-56 the two last tracks close in one batch",
      events !== undefined &&
        closeRequests === 1 &&
        events
          .filter((entry) => isResponseFor(entry, "/tracks/close"))
          .every((entry) => entry.type === "response" && entry.status === 200),
      events === undefined
        ? await logOf(publisher)
        : events
            .filter((entry) => entry.endpoint.includes("/tracks/close"))
            .map(describeEvent)
            .join(" || ")
    );

    await publisher.evaluate(() => window.live.publish("third"));
    const third = await until(
      () => publisher.evaluate(() => window.live.publishedMetadata[2]),
      30_000
    );
    step(
      "BUG-56 a push after two tracks are closed in one batch is Published",
      third !== undefined && third.sessionId === session.sessionId,
      third === undefined
        ? `${await logOf(publisher)} || ${(
            await publisher.evaluate(() => window.live.history())
          )
            .slice(start)
            .filter((entry) => entry.endpoint.includes("/tracks/new"))
            .map(describeEvent)
            .join(" || ")}`
        : `the session was ${third.sessionId === session.sessionId ? "kept" : "replaced"}`
    );

    if (third !== undefined) {
      await subscriber.evaluate(
        (metadata) => window.live.subscribe("third", metadata),
        third
      );
      const received = await until(async () => {
        const result = await subscriber.evaluate(() =>
          window.live.received("third")
        );
        return result.bytes > 0 ? result : undefined;
      }, 30_000);
      step(
        "BUG-56 a second page pulls the third track",
        received !== undefined,
        received === undefined
          ? await logOf(subscriber)
          : `${received.bytes} bytes`
      );
    }
  } finally {
    await publisher.close();
    await subscriber.close();
  }
}

async function runFailedPushScenario(
  open: () => Promise<Page>,
  step: Report
): Promise<void> {
  const publisher = await open();
  try {
    const start = (await publisher.evaluate(() => window.live.history()))
      .length;
    await publisher.evaluate(() =>
      window.live.failNext({
        path: "/tracks/new",
        status: 503,
        body: {
          errorCode: "temporarily_unavailable_error",
          errorDescription: "The live test refused this request"
        }
      })
    );
    await publisher.evaluate(() => window.live.publish("retried"));
    const published = await until(
      () => publisher.evaluate(() => window.live.publishedMetadata[0]),
      30_000
    );
    const events = (
      await publisher.evaluate(() => window.live.history())
    ).slice(start);
    const refused = events.some(
      (entry) => isResponseFor(entry, "/tracks/new") && entry.status === 503
    );
    const accepted = events.some(
      (entry) => isResponseFor(entry, "/tracks/new") && entry.status === 200
    );
    // The retry uses the session that the first attempt made.
    const newSessions = events.filter(
      (entry) =>
        entry.type === "response" && entry.endpoint.includes("/sessions/new")
    ).length;
    step(
      "BUG-57 a push retries after a 503 tracks/new and is Published",
      published !== undefined && refused && accepted && newSessions === 1,
      `${published === undefined ? `${await logOf(publisher)} || ` : ""}${
        newSessions === 1
          ? "the session was kept"
          : `${newSessions} sessions were made`
      } || ${events
        .filter((entry) => entry.endpoint.includes("/tracks/new"))
        .map(
          (entry) => `${describeEvent(entry)} [${offerSections(entry.body)}]`
        )
        .join(" || ")}`
    );
  } finally {
    await publisher.close();
  }
}

async function runRetriedCloseScenario(
  open: () => Promise<Page>,
  step: Report
): Promise<void> {
  const publisher = await open();
  try {
    await publisher.evaluate(() => window.live.publish("keep"));
    await until(async () => {
      const count = await publisher.evaluate(
        () => window.live.publishedMetadata.length
      );
      return count >= 1 ? count : undefined;
    }, 30_000);
    await publisher.evaluate(() => window.live.publish("drop"));
    const published = await until(async () => {
      const count = await publisher.evaluate(
        () => window.live.publishedMetadata.length
      );
      return count >= 2 ? count : undefined;
    }, 30_000);
    if (
      !step(
        "BUG-22 two tracks are published",
        published === 2,
        `${published ?? 0} metadata; ${await logOf(publisher)}`
      )
    ) {
      return;
    }
    const session = await publisher.evaluate(() => window.live.session());
    const start = (await publisher.evaluate(() => window.live.history()))
      .length;
    await publisher.evaluate(() =>
      window.live.failNext({
        path: "/tracks/close",
        status: 503,
        body: {
          errorCode: "temporarily_unavailable_error",
          errorDescription: "The live test refused this request"
        }
      })
    );
    await publisher.evaluate(() => window.live.unpublish("drop"));
    const closes = await until(async () => {
      const responses = (await publisher.evaluate(() => window.live.history()))
        .slice(start)
        .filter((entry) => isResponseFor(entry, "/tracks/close"));
      return responses.length >= 2 ? responses : undefined;
    }, 30_000);
    const statuses = (closes ?? []).map((entry) =>
      entry.type === "response" ? entry.status : 0
    );
    const keep = await publisher.evaluate(() => window.live.pushState("keep"));
    const after = await publisher.evaluate(() => window.live.session());
    step(
      "BUG-22 a close refused one time is tried again and the other track stays published",
      closes !== undefined &&
        statuses[0] === 503 &&
        statuses.at(-1) === 200 &&
        keep?.tag === "Published" &&
        after.sessionId === session.sessionId,
      `close statuses ${JSON.stringify(statuses)}, the kept track ${JSON.stringify(keep)}, the session was ${
        after.sessionId === session.sessionId ? "kept" : "replaced"
      } || ${await logOf(publisher)} || ${(
        await publisher.evaluate(() => window.live.history())
      )
        .slice(start)
        .map(describeEvent)
        .join(" || ")}`
    );
  } finally {
    await publisher.close();
  }
}

async function runFirstSectionCloseScenario(
  open: () => Promise<Page>,
  step: Report
): Promise<void> {
  const remote = await open();
  const local = await open();
  try {
    // Exercise a video push after a video pull on the same session.
    await remote.evaluate(() => window.live.publish("remote"));
    const remoteTrack = await until(
      () => remote.evaluate(() => window.live.publishedMetadata[0]),
      30_000
    );
    if (
      !step(
        "BUG-59 the remote track is published",
        remoteTrack !== undefined,
        await logOf(remote)
      ) ||
      remoteTrack === undefined
    ) {
      return;
    }
    await local.evaluate(
      (metadata) => window.live.subscribe("remote", metadata),
      remoteTrack
    );
    const pulled = await until(async () => {
      const result = await local.evaluate(() => window.live.received("remote"));
      return result.bytes > 0 ? result : undefined;
    }, 30_000);
    await local.evaluate(() => window.live.publish("local"));
    const localTrack = await until(
      () => local.evaluate(() => window.live.publishedMetadata[0]),
      30_000
    );
    if (
      !step(
        "BUG-59 a page pulls a track, then pushes a track",
        pulled !== undefined && localTrack !== undefined,
        await logOf(local)
      ) ||
      localTrack === undefined
    ) {
      return;
    }
    await remote.evaluate(
      (metadata) => window.live.subscribe("local", metadata),
      localTrack
    );
    const watched = await until(async () => {
      const result = await remote.evaluate(() => window.live.received("local"));
      return result.bytes > 0 ? result : undefined;
    }, 30_000);
    if (
      !step(
        "BUG-59 the other page pulls the pushed track",
        watched !== undefined,
        await logOf(remote)
      )
    ) {
      return;
    }

    const session = await local.evaluate(() => window.live.session());
    const start = (await local.evaluate(() => window.live.history())).length;
    await local.evaluate(() => window.live.unsubscribe("remote"));
    const closed = await until(async () => {
      const entries = (await local.evaluate(() => window.live.history())).slice(
        start
      );
      return entries.some((entry) => isResponseFor(entry, "/tracks/close"))
        ? entries
        : undefined;
    }, 20_000);
    // Media that the other page gets after the close, from the same session.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const before = await remote.evaluate(() => window.live.received("local"));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const after = await remote.evaluate(() => window.live.received("local"));
    const sessionAfter = await local.evaluate(() => window.live.session());
    step(
      "BUG-59 a closed pull in the first media section keeps the connection",
      closed !== undefined &&
        sessionAfter.sessionId === session.sessionId &&
        sessionAfter.connectionState === "connected" &&
        after.tracks === before.tracks &&
        after.bytes > before.bytes,
      `the session was ${
        sessionAfter.sessionId === session.sessionId ? "kept" : "replaced"
      }, connection ${sessionAfter.connectionState}, bytes ${before.bytes} -> ${
        after.bytes
      } || ${(closed ?? [])
        .filter((entry) => entry.endpoint.includes("/tracks/close"))
        .map(
          (entry) => `${describeEvent(entry)} [${offerSections(entry.body)}]`
        )
        .join(" || ")} || ${await logOf(local)}`
    );

    await local.evaluate(
      (metadata) => window.live.subscribe("again", metadata),
      remoteTrack
    );
    const again = await until(async () => {
      const result = await local.evaluate(() => window.live.received("again"));
      return result.bytes > 0 ? result : undefined;
    }, 30_000);
    const sessionAgain = await local.evaluate(() => window.live.session());
    step(
      "BUG-59 the same session pulls the track again after the close",
      again !== undefined && sessionAgain.sessionId === session.sessionId,
      `the session was ${
        sessionAgain.sessionId === session.sessionId ? "kept" : "replaced"
      } || ${await logOf(local)}`
    );
  } finally {
    await remote.close();
    await local.close();
  }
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
    if (process.argv.includes("--server-events")) {
      await runServerEventsScenario(open, step);
      return steps;
    }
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
      `${origin}realtime/sessions/${first.sessionId}/tracks/new`,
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

    // 2b. The statistics of the two pages.
    const [sent, pulledStats] = await Promise.all([
      publisher.evaluate(() => window.live.stats(3000)),
      subscriber.evaluate(() => window.live.stats(1000))
    ]);
    const sentCanvas = sent.sent.find((track) => track.trackName === "canvas");
    const sentStream = sentCanvas?.streams[0];
    const receivedCanvas = pulledStats.received.find(
      (track) => track.metadata.trackName === "canvas"
    );
    step(
      "stats gives the sent track, with the report of the SFU",
      sentStream !== undefined &&
        sentStream.bitrate > 0 &&
        sentStream.packetsSent > 0 &&
        sentStream.remote !== null,
      JSON.stringify({ transport: sent.transport, sent: sentCanvas })
    );
    step(
      "stats gives the pulled track",
      receivedCanvas !== undefined &&
        receivedCanvas.bitrate > 0 &&
        receivedCanvas.packetsReceived > 0 &&
        receivedCanvas.metadata.sessionId === first.sessionId,
      JSON.stringify({
        transport: pulledStats.transport,
        received: receivedCanvas
      })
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
    step(
      "responses with an error",
      true,
      problems.map(describeEvent).join(" || ")
    );

    await runServerEventsScenario(open, step);
    // The scenarios of BUG-56, BUG-57, BUG-22, and BUG-59 use the Effect API.
    if (api === "effect") {
      await runBatchCloseScenario(open, step);
      await runFailedPushScenario(open, step);
      await runRetriedCloseScenario(open, step);
      await runFirstSectionCloseScenario(open, step);
    }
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
