import { expect, test } from "vitest";
import { SECURITY_HEADERS, contentSecurityPolicy, type Env } from "../worker/config.ts";
import worker from "../worker/worker.ts";

const CACHE = "public, max-age=0, must-revalidate";

function env(options: { status?: number; body?: string | null; type?: string } = {}): Env & { seen: string[] } {
  const { status = 200, body = "asset", type = "text/plain" } = options;
  const seen: string[] = [];
  return {
    seen,
    ASSETS: {
      async fetch(request) {
        seen.push(new URL(request.url).pathname);
        return new Response(status === 304 ? null : body, {
          status,
          headers: { "Content-Type": type, "Cache-Control": CACHE },
        });
      },
    },
  };
}

async function sha256(text: string): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("base64");
}

test("www redirects to the bare domain and keeps the path and query", async () => {
  const e = env();
  const res = await worker.fetch(new Request("https://www.autorouter.dev/docs?a=1"), e);
  expect(res.status).toBe(301);
  expect(res.headers.get("Location")).toBe("https://autorouter.dev/docs?a=1");
  expect(e.seen).toEqual([]);
});

test("the bare domain serves the asset with every security header", async () => {
  const res = await worker.fetch(new Request("https://autorouter.dev/llms.txt"), env());
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("asset");
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(name)).toBe(value);
  expect(res.headers.get("Content-Security-Policy")).toBe(contentSecurityPolicy());
  expect(res.headers.get("Cache-Control")).toBe(CACHE);
});

test("a page's policy allows exactly the inline scripts in it", async () => {
  const runs = 'self.__next_f.push([1,"a</b>"])';
  const html =
    `<html><head><script src="/boot.js"></script></head><body><h1>Hi</h1>` +
    `<script>${runs}</script><script id="x">${runs}</script>` +
    `<script type="application/ld+json">{"@type":"WebSite"}</script><script src="/_next/static/a.js" async=""></script>` +
    `</body></html>`;
  const res = await worker.fetch(new Request("https://autorouter.dev/"), env({ body: html, type: "text/html; charset=utf-8" }));
  expect(await res.text()).toBe(html);
  // One hash: the two identical scripts share it, and the JSON-LD block is data.
  expect(res.headers.get("Content-Security-Policy")).toBe(contentSecurityPolicy([await sha256(runs)]));
  expect(res.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
});

test("the build's hashed files are cached for a year, other files are not", async () => {
  const chunk = await worker.fetch(new Request("https://autorouter.dev/_next/static/chunks/a1b2.js"), env());
  expect(chunk.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
  const boot = await worker.fetch(new Request("https://autorouter.dev/boot.js"), env());
  expect(boot.headers.get("Cache-Control")).toBe(CACHE);
});

test("a missing file is not cached for good, and a 304 passes through without a policy", async () => {
  const missing = await worker.fetch(new Request("https://autorouter.dev/_next/static/nope.js"), env({ status: 404 }));
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe(CACHE);

  const notModified = await worker.fetch(new Request("https://autorouter.dev/"), env({ status: 304, type: "text/html" }));
  expect(notModified.status).toBe(304);
  expect(notModified.headers.has("Content-Security-Policy")).toBe(false);
  expect(notModified.headers.get("X-Content-Type-Options")).toBe("nosniff");
});

test("production does not ask to be left out of search", async () => {
  const res = await worker.fetch(new Request("https://autorouter.dev/"), env());
  expect(res.headers.has("X-Robots-Tag")).toBe(false);
  const robots = await worker.fetch(new Request("https://autorouter.dev/robots.txt"), env({ body: "Allow: /" }));
  expect(await robots.text()).toBe("Allow: /");
});

test("the staging site asks not to be indexed, on every response", async () => {
  const dev = (options?: Parameters<typeof env>[0]) => ({ ...env(options), STAGE: "dev" });
  for (const e of [dev(), dev({ status: 404 }), dev({ status: 304, type: "text/html" })]) {
    const res = await worker.fetch(new Request("https://staging.autorouter.dev/llms.txt"), e);
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  }
});

test("the staging site's robots.txt turns every crawler away, whatever the build's says", async () => {
  const e = { ...env({ body: "Allow: /" }), STAGE: "dev" };
  const res = await worker.fetch(new Request("https://staging.autorouter.dev/robots.txt"), e);
  expect(res.status).toBe(200);
  expect(await res.text()).toMatch(/^User-agent: \*\nDisallow: \/$/m);
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(e.seen).toEqual([]);
});
