// Checks on what `next build` wrote to out/: that the page says what it should to
// readers and search engines, and that the Worker's policy lets all of it run.
// Skipped when the site has not been built; CI builds first.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { SITE } from "../lib/site.ts";
import type { Env } from "../worker/config.ts";
import worker from "../worker/worker.ts";

const out = new URL("../out/", import.meta.url);
const built = existsSync(new URL("index.html", out));
const read = (path: string) => readFile(new URL(path, out), "utf8");
const TYPES: Record<string, string> = { html: "text/html;charset=utf-8", js: "text/javascript;charset=utf-8", css: "text/css;charset=utf-8" };

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
const meta = (html: string, key: string) =>
  html.match(new RegExp(`<meta[^>]*(?:name|property)="${key}"[^>]*content="([^"]*)"`))?.[1];

/** The Worker in front of the built files, as wrangler runs it. */
const assets: Env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const file = new URL(pathname === "/" ? "index.html" : pathname.slice(1), out);
      if (!existsSync(file)) return new Response(await read("404.html"), { status: 404, headers: { "Content-Type": "text/html" } });
      const type = TYPES[file.pathname.split(".").pop()!] ?? "application/octet-stream";
      return new Response(await readFile(file), { headers: { "Content-Type": type } });
    },
  },
};

describe.skipIf(!built)("the built site", () => {
  test("the headline is the one h1 and reads as one sentence", async () => {
    const html = await read("index.html");
    const headings = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)];
    expect(headings).toHaveLength(1);
    expect(text(headings[0]![1]!)).toBe(SITE.headline);
  });

  test("the page describes itself to search engines and link previews", async () => {
    const html = await read("index.html");
    expect(html).toContain('<html lang="en"');
    expect(text(html.match(/<title>([\s\S]*?)<\/title>/)![1]!)).toBe(SITE.title);
    expect(SITE.title.length).toBeLessThanOrEqual(70);
    expect(meta(html, "description")).toBe(SITE.description);
    expect(SITE.description.length).toBeLessThanOrEqual(200);
    expect(html).toMatch(new RegExp(`<link rel="canonical" href="${SITE.url}/?"`));
    expect(meta(html, "robots")).toContain("index");
    expect(meta(html, "og:image")).toBe(`${SITE.url}/og.png`);
    expect(meta(html, "og:url")).toBe(SITE.url);
    expect(meta(html, "twitter:card")).toBe("summary_large_image");
  });

  test("the structured data parses and names the software", async () => {
    const html = await read("index.html");
    const block = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]!;
    const graph = JSON.parse(block)["@graph"] as Array<Record<string, unknown>>;
    expect(graph.map((node) => node["@type"])).toEqual(["Organization", "WebSite", "SoftwareApplication", "FAQPage"]);
    expect(graph[2]!.name).toBe(SITE.name);
    // Every question on the page is in the data, and no answer carries markup.
    const questions = graph[3]!.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>;
    expect(questions.length).toBe(html.match(/<details/g)?.length ?? 0);
    for (const question of questions) expect(question.acceptedAnswer.text).not.toMatch(/[`<]/);
  });

  test("every superscript has its note in the footer, and every note is cited", async () => {
    const html = await read("index.html");
    const cited = new Set([...html.matchAll(/href="#note-(\d+)"/g)].map(([, n]) => n));
    const notes = [...html.matchAll(/<li id="note-(\d+)"/g)].map(([, n]) => n);
    expect(notes.length).toBeGreaterThan(0);
    expect([...cited].sort()).toEqual([...notes].sort());
    // Each note links back to exactly one place in the text.
    for (const n of notes) expect(html.match(new RegExp(`id="note-ref-${n}"`, "g"))).toHaveLength(1);
    expect(text(html)).not.toMatch(/example report/i);
  });

  test("the hero's flow is written into the page in its finished state", async () => {
    const html = await read("index.html");
    const flow = html.match(/<figure class="flow"[\s\S]*?<\/figure>/)?.[0] ?? "";
    // The README's example: the search finds the tool on the server that is marked as used.
    expect(flow).toMatch(/<li class="used">[\s\S]*?deployments/);
    expect(text(flow)).toMatch(/find_capabilities\s*→\s*mcp:deployments\/get_logs/);
    expect(text(flow)).toMatch(/call_capability\s*→\s*get_logs/);
    // Nothing is placed or timed with a style attribute, which the policy would drop.
    expect(html).not.toMatch(/\sstyle="/);
    // The install command comes before the two buttons.
    const copy = html.match(/<div class="hero-copy">[\s\S]*?<div class="hero-visual">/)![0];
    expect(copy.indexOf('class="install"')).toBeGreaterThan(-1);
    expect(copy.indexOf('class="install"')).toBeLessThan(copy.indexOf('class="cta-row"'));
  });

  test("the sitemap, robots file, manifest and images are there", async () => {
    expect(await read("sitemap.xml")).toContain(`<loc>${SITE.url}/</loc>`);
    expect(await read("robots.txt")).toContain(`Sitemap: ${SITE.url}/sitemap.xml`);
    expect(JSON.parse(await read("manifest.webmanifest")).name).toBe(SITE.name);
    for (const image of ["og.png", "apple-touch-icon.png"]) {
      const bytes = new Uint8Array(await readFile(new URL(image, out)));
      expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    }
  });

  test("the 404 page is kept out of search results", async () => {
    expect(meta(await read("404.html"), "robots")).toContain("noindex");
  });

  for (const page of ["index.html", "404.html"]) {
    test(`${page} loads nothing the Content-Security-Policy would block`, async () => {
      const html = await read(page);
      // No inline style (style-src 'self'), and every file comes from this origin.
      expect(html).not.toMatch(/<style[\s>]|\sstyle="/);
      const local: string[] = [];
      const loaded = /<(?:script|link rel="(?:stylesheet|preload|icon|apple-touch-icon|manifest)")[^>]*\s(?:src|href)="([^"]+)"/g;
      for (const [, url] of html.matchAll(loaded)) {
        expect(url).toMatch(/^\//);
        if (url !== "/") local.push(url!.split("?")[0]!);
      }
      expect(local).toContain("/boot.js");
      for (const path of local) expect(existsSync(new URL(path.slice(1), out))).toBe(true);

      // Every inline script the browser would run is named in the policy the Worker sends.
      const path = page === "index.html" ? "/" : "/nothing-here";
      const policy = (await worker.fetch(new Request(`${SITE.url}${path}`), assets)).headers.get("Content-Security-Policy")!;
      const scripts = [...html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)].filter(
        ([, attributes]) => !attributes!.includes("application/ld+json"),
      );
      expect(scripts.length).toBeGreaterThan(0);
      for (const [, , body] of scripts) {
        const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body!))).toString("base64");
        expect(policy).toContain(`'sha256-${hash}'`);
      }
    });
  }
});
