// Property tests of the server route: the session lock and the path check.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { routeRealtimeRequest, sessionTokenHeader } from "../../server/index";

const appId = "app";
const upstreamBase = "https://rtc.live.cloudflare.com/v1";

/** A Realtime API that records the URL of each request. */
function makeUpstream(sessionId: string) {
  const urls: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    urls.push(request.url);
    return Response.json({ sessionId }, { status: 201 });
  };
  return { urls, fetch };
}

const route = (upstream: ReturnType<typeof makeUpstream>, request: Request) =>
  routeRealtimeRequest({
    appId,
    token: "app-token",
    request,
    fetch: upstream.fetch
  });

async function newSession(upstream: ReturnType<typeof makeUpstream>) {
  const response = await route(
    upstream,
    new Request("https://example.com/realtime/sessions/new", { method: "POST" })
  );
  const body: unknown = await response.json();
  if (
    typeof body === "object" &&
    body !== null &&
    "sessionToken" in body &&
    typeof body.sessionToken === "string"
  ) {
    return body.sessionToken;
  }
  throw new Error("The response has no sessionToken");
}

const withToken = (path: string, token: string) =>
  new Request(`https://example.com/realtime${path}`, {
    method: "PUT",
    headers: { [sessionTokenHeader]: token },
    body: "{}"
  });

/** The bytes of each part of a token, or the text when it is not base64url. */
const decoded = (token: string) =>
  token
    .split(".")
    .map((part) => {
      try {
        return atob(part.replace(/-/g, "+").replace(/_/g, "/"));
      } catch {
        return `text:${part}`;
      }
    })
    .join(".");

// The SFU gives session IDs of 32 hexadecimal digits.
const sessionId = fc.stringMatching(/^[0-9a-f]{32}$/);

/**
 * The path that a server that is not strict about paths can use: it decodes
 * the percent-encoding, removes the parameters of each segment (`..;x`), and
 * resolves the dot segments.
 */
function lenientPath(url: string): string {
  const decoded = decodeURIComponent(new URL(url).pathname).replace(/\\/g, "/");
  const segments: string[] = [];
  for (const raw of decoded.split("/")) {
    const [segment = ""] = raw.split(";");
    if (segment === "..") segments.pop();
    else if (segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

describe("routeRealtimeRequest (property)", () => {
  it("a session token opens only its own session", async () => {
    await fc.assert(
      fc.asyncProperty(sessionId, sessionId, async (own, other) => {
        fc.pre(own !== other);
        const upstream = makeUpstream(own);
        const token = await newSession(upstream);
        const ownResponse = await route(
          upstream,
          withToken(`/sessions/${own}/tracks/close`, token)
        );
        const otherResponse = await route(
          upstream,
          withToken(`/sessions/${other}/tracks/close`, token)
        );
        expect(ownResponse.status).toBe(201);
        expect(otherResponse.status).toBe(401);
      }),
      { numRuns: 50 }
    );
  });

  it("a token that is changed in its bytes is refused", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessionId,
        // A negative position counts from the end of the token.
        fc.oneof(fc.nat(), fc.integer({ min: -3, max: -1 })),
        fc.constantFrom(
          ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        ),
        async (id, position, replacement) => {
          const upstream = makeUpstream(id);
          const token = await newSession(upstream);
          const index =
            position < 0 ? token.length + position : position % token.length;
          const changed =
            token.slice(0, index) + replacement + token.slice(index + 1);
          // The last character of a base64url part also has unused bits. A
          // change of only those bits gives the same token.
          fc.pre(decoded(changed) !== decoded(token));
          const response = await route(
            upstream,
            withToken(`/sessions/${id}/tracks/close`, changed)
          );
          expect(response.status).toBe(401);
        }
      ),
      { numRuns: 300 }
    );
  });

  it("a request that is accepted for a session stays in that session, also on a server that is not strict about paths", async () => {
    const segment = fc.constantFrom(
      "tracks",
      "close",
      ".",
      "..",
      "%2e",
      "%2E%2e",
      "..;",
      ".;x",
      "..;x=1",
      "%2e%2e;",
      "..%3b",
      "..%3Bx",
      "a%2fb",
      "a%5cb",
      "a\\b",
      "OTHER"
    );
    await fc.assert(
      fc.asyncProperty(
        sessionId,
        fc.array(segment, { minLength: 1, maxLength: 5 }),
        async (id, segments) => {
          const upstream = makeUpstream(id);
          const token = await newSession(upstream);
          upstream.urls.length = 0;
          await route(
            upstream,
            withToken(`/sessions/${id}/${segments.join("/")}`, token)
          );
          for (const url of upstream.urls) {
            const path = lenientPath(url);
            const sessionPath = lenientPath(
              `${upstreamBase}/apps/${appId}/sessions/${id}`
            );
            expect(
              path === sessionPath || path.startsWith(`${sessionPath}/`)
            ).toBe(true);
          }
        }
      ),
      { numRuns: 300 }
    );
  });
});
