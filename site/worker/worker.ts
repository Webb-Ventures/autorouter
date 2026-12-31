// autorouter.dev: the landing page. `next build` exports it as static files (out/),
// and this Worker serves them.
//
// The Worker runs in front of the files for what they cannot do alone: send www to the
// bare domain, put security headers on every response, and cache the build's hashed
// files for good. Both hostnames are custom domains that Pulumi (infra/pulumi)
// attaches; wrangler only uploads this code.
//
// The same code is the staging site (staging.autorouter.dev, `wrangler deploy --env dev`), which sits
// behind Cloudflare Access. There it also asks not to be indexed.

import {
  CANONICAL_HOST,
  NOINDEX,
  ROBOTS_DISALLOW_ALL,
  SECURITY_HEADERS,
  contentSecurityPolicy,
  type Env,
} from "./config.ts";

const IMMUTABLE = "public, max-age=31536000, immutable";
const CSP = "Content-Security-Policy";

// An inline script: a <script> with no src. Group 1 is its attributes, group 2 its body.
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g;
// JSON and JSON-LD blocks are data; the browser never runs them, so they need no hash.
const DATA_BLOCK = /\stype="application\/(?:ld\+)?json"/;

/** The base64 SHA-256 of every inline script the page would run. */
async function inlineScriptHashes(html: string): Promise<string[]> {
  const hashes = new Set<string>();
  for (const [, attributes, body] of html.matchAll(INLINE_SCRIPT)) {
    if (!body || DATA_BLOCK.test(attributes!)) continue;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    hashes.add(btoa(String.fromCharCode(...new Uint8Array(digest))));
  }
  return [...hashes];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.hostname === `www.${CANONICAL_HOST}`) {
      url.hostname = CANONICAL_HOST;
      return new Response(null, { status: 301, headers: { Location: url.toString() } });
    }

    const dev = env.STAGE === "dev";
    // The build's robots.txt invites crawlers and names production's sitemap.
    if (dev && url.pathname === "/robots.txt") {
      return new Response(ROBOTS_DISALLOW_ALL, {
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": NOINDEX, ...SECURITY_HEADERS },
      });
    }

    const asset = await env.ASSETS.fetch(request);
    const isPage = asset.body !== null && (asset.headers.get("Content-Type") ?? "").includes("text/html");

    // A page is read whole so its policy can name the inline scripts in it. The policy
    // is derived from the bytes being served, so the two cannot drift apart.
    const html = isPage ? await asset.text() : null;
    const response = new Response(html ?? asset.body, asset);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
    if (dev) response.headers.set("X-Robots-Tag", NOINDEX);

    // A 304 tells the browser to reuse the page it has, and replaces that page's stored
    // headers with these. It carries no body to hash, so it carries no policy either,
    // and the one stored with the page stays in force.
    if (asset.status !== 304) {
      response.headers.set(CSP, contentSecurityPolicy(html === null ? [] : await inlineScriptHashes(html)));
    }

    // Next names these files by their content, so a name never changes meaning.
    if (asset.ok && url.pathname.startsWith("/_next/static/")) response.headers.set("Cache-Control", IMMUTABLE);
    return response;
  },
};
