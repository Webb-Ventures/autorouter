// Checks on what `next build` wrote to out/: that the page says what it should to
// readers and search engines, and that the Worker's policy lets all of it run.
// Skipped when the site has not been built; CI builds first.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { BLOG, POSTS } from "../lib/blog.ts";
import { DOCS, DOCS_HOME, DOC_GROUPS } from "../lib/docs.ts";
import { SITE } from "../lib/site.ts";
import type { Env } from "../worker/config.ts";
import worker from "../worker/worker.ts";

const out = new URL("../out/", import.meta.url);
const built = existsSync(new URL("index.html", out));
const read = (path: string) => readFile(new URL(path, out), "utf8");
const TYPES: Record<string, string> = { html: "text/html;charset=utf-8", js: "text/javascript;charset=utf-8", css: "text/css;charset=utf-8" };

const ENTITIES: Record<string, string> = { "&amp;": "&", "&#x27;": "'", "&quot;": '"', "&lt;": "<", "&gt;": ">" };
const decode = (html: string) => html.replace(/&(?:amp|#x27|quot|lt|gt);/g, (entity) => ENTITIES[entity]!);
const text = (html: string) =>
  decode(
    html
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
const meta = (html: string, key: string) => {
  const content = html.match(new RegExp(`<meta[^>]*(?:name|property)="${key}"[^>]*content="([^"]*)"`))?.[1];
  return content === undefined ? undefined : decode(content);
};
const jsonLd = (html: string) =>
  JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]!)["@graph"] as Array<Record<string, unknown>>;

/** Every page of the build, as the file `next build` writes for it. */
const POST_PAGES = POSTS.map((post) => `blog/${post.slug}.html`);
const DOC_PAGES = DOCS.map((doc) => `docs/${doc.slug}.html`);
const PAGES = ["index.html", "404.html", "docs.html", ...DOC_PAGES, "blog.html", ...POST_PAGES];

/** The Worker in front of the built files, as wrangler runs it. */
const assets: Env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      // As wrangler serves them (html_handling): /blog is blog.html.
      const named = new URL(pathname === "/" ? "index.html" : pathname.slice(1), out);
      const file = pathname === "/" || /\.\w+$/.test(pathname) ? named : new URL(`${pathname.slice(1)}.html`, out);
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
    const graph = jsonLd(html);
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

  test("the hero's example session is written into the page in its finished state", async () => {
    const html = await read("index.html");
    const session = html.match(/<figure class="session"[\s\S]*?<\/figure>/)?.[0] ?? "";
    // The README's example: the search finds the deployments server's get_logs tool first.
    expect(text(session)).toMatch(/find_capabilities\s*“inspect recent deployment errors”/);
    expect(session).toMatch(/<li class="picked"><code>mcp:deployments\/get_logs<\/code>/);
    expect(text(session)).toMatch(/call_capability\s*→\s*get_logs/);
    // After its first use the tool is in the prompt itself.
    expect(session).toMatch(/<li class="promoted"><code>get_logs<\/code>/);
    // Nothing is placed or timed with a style attribute, which the policy would drop.
    expect(html).not.toMatch(/\sstyle="/);
    // The install command comes before the two buttons.
    const action = html.match(/<div class="hero-action">[\s\S]*?<div class="hero-visual">/)![0];
    expect(action.indexOf('class="install"')).toBeGreaterThan(-1);
    expect(action.indexOf('class="install"')).toBeLessThan(action.indexOf('class="cta-row"'));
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

  test("every page names the icon in both forms, and both are in the build", async () => {
    for (const page of PAGES) {
      const html = await read(page);
      expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32"/>');
      expect(html).toContain('<link rel="icon" href="/icon.svg" type="image/svg+xml"/>');
    }
    // An .ico starts 00 00 01 00; test/favicon.test.ts checks what is drawn in it.
    expect([...new Uint8Array(await readFile(new URL("favicon.ico", out))).slice(0, 4)]).toEqual([0, 0, 1, 0]);
    expect(await read("icon.svg")).toMatch(/^<svg /);
  });

  test("the blog lists every post, newest first, and offers its feed", async () => {
    const html = await read("blog.html");
    expect(POSTS.length).toBeGreaterThan(0);
    expect(text(html.match(/<title>([\s\S]*?)<\/title>/)![1]!)).toBe(`${BLOG.title} | ${SITE.name}`);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(meta(html, "description")).toBe(BLOG.description);
    expect(html).toContain(`<link rel="canonical" href="${SITE.url}/blog"/>`);
    expect(meta(html, "og:image")).toBe(`${SITE.url}/og.png`);
    expect(html).toMatch(/<link rel="alternate" type="application\/rss\+xml"[^>]*href="[^"]*\/blog\/rss\.xml"/);
    const listed = [...html.matchAll(/<h2[^>]*><a href="\/blog\/([^"]+)"/g)].map(([, slug]) => slug);
    expect(listed).toEqual(POSTS.map((post) => post.slug));
    expect(jsonLd(html).map((node) => node["@type"])).toEqual(["Blog", "BreadcrumbList"]);
    // The home page's masthead and footer both lead here.
    expect((await read("index.html")).match(/href="\/blog"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test("the documentation's front page lists every page under its section", async () => {
    const html = await read("docs.html");
    expect(DOCS.length).toBeGreaterThan(0);
    expect(text(html.match(/<title>([\s\S]*?)<\/title>/)![1]!)).toBe(`${DOCS_HOME.title} | ${SITE.name}`);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(meta(html, "description")).toBe(DOCS_HOME.description);
    expect(html).toContain(`<link rel="canonical" href="${SITE.url}/docs"/>`);
    expect(meta(html, "og:image")).toBe(`${SITE.url}/og.png`);
    const sections = [...html.matchAll(/<section class="doc-group"[\s\S]*?<\/section>/g)].map(([section]) => section);
    expect(sections.map((section) => text(section.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)![1]!))).toEqual(DOC_GROUPS.map((group) => group.name));
    const listed = sections.map((section) => [...section.matchAll(/<h3><a href="\/docs\/([^"]+)"/g)].map(([, slug]) => slug));
    expect(listed).toEqual(DOC_GROUPS.map((group) => group.pages.map((doc) => doc.slug)));
    expect(jsonLd(html).map((node) => node["@type"])).toEqual(["CollectionPage", "BreadcrumbList"]);
    // The home page's masthead, quick start, questions, closing and footer lead to the docs.
    expect((await read("index.html")).match(/href="\/docs(?:\/getting-started)?"/g)?.length).toBeGreaterThanOrEqual(4);
  });

  test("each doc is one article with its own title, description, address and menu", async () => {
    for (const doc of DOCS) {
      const html = await read(`docs/${doc.slug}.html`);
      const url = `${SITE.url}/docs/${doc.slug}`;
      const headings = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)];
      expect(headings).toHaveLength(1);
      expect(text(headings[0]![1]!)).toBe(doc.title);
      expect(text(html.match(/<title>([\s\S]*?)<\/title>/)![1]!)).toBe(`${doc.title} | ${SITE.name}`);
      expect(meta(html, "description")).toBe(doc.description);
      expect(html).toContain(`<link rel="canonical" href="${url}"/>`);
      expect(meta(html, "og:url")).toBe(url);
      const [article, crumbs] = jsonLd(html);
      expect(article).toMatchObject({ "@type": "TechArticle", headline: doc.title, articleSection: doc.section });
      expect(crumbs!["@type"]).toBe("BreadcrumbList");
      // The menu (beside the page, and folded above it) names every page and marks this one.
      for (const other of DOCS) expect(html.match(new RegExp(`<a href="/docs/${other.slug}"[^>]*>`, "g"))?.length).toBeGreaterThanOrEqual(2);
      expect(html.match(new RegExp(`<a href="/docs/${doc.slug}" aria-current="page"`, "g"))).toHaveLength(2);
      // "On this page" points at headings that are there.
      for (const section of doc.sections) expect(html).toContain(` id="${section.id}"`);
      expect(html).toContain(`/site/content/docs/${doc.slug}.md`);
    }
  });

  test("every link between pages, and to a heading on one, lands somewhere", async () => {
    const pages = new Map<string, string>();
    for (const page of PAGES) pages.set(page === "index.html" ? "/" : `/${page.replace(/\.html$/, "")}`, await read(page));
    for (const [from, html] of pages) {
      for (const [, href] of html.matchAll(/<a\s[^>]*href="([^"]+)"/g)) {
        if (!/^[/#]/.test(href!) || /\.\w+$/.test(href!)) continue; // another site, or a file
        const [path, hash] = href!.split("#") as [string, string | undefined];
        const target = pages.get(path === "" ? from : path);
        expect(target, `${from} links to ${href}`).toBeDefined();
        if (hash) expect(target, `${from} links to ${href}`).toContain(` id="${hash}"`);
      }
    }
  });

  test("each post is one article with its own title, description, address and data", async () => {
    for (const post of POSTS) {
      const html = await read(`blog/${post.slug}.html`);
      const url = `${SITE.url}/blog/${post.slug}`;
      const headings = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)];
      expect(headings).toHaveLength(1);
      expect(text(headings[0]![1]!)).toBe(post.title);
      expect(text(html.match(/<title>([\s\S]*?)<\/title>/)![1]!)).toBe(`${post.title} | ${SITE.name}`);
      expect(meta(html, "description")).toBe(post.description);
      expect(html).toContain(`<link rel="canonical" href="${url}"/>`);
      expect(meta(html, "og:type")).toBe("article");
      expect(meta(html, "og:url")).toBe(url);
      expect(meta(html, "og:image")).toBe(`${SITE.url}/og.png`);
      expect(meta(html, "article:published_time")).toContain(post.date);
      const [posting, crumbs] = jsonLd(html);
      expect(posting).toMatchObject({ "@type": "BlogPosting", headline: post.title, datePublished: post.date, dateModified: post.updated });
      expect(crumbs!["@type"]).toBe("BreadcrumbList");
      // A post has something to read, sections to scan, and a way back and on.
      const prose = html.match(/<div class="prose">([\s\S]*?)<\/div>/)![1]!;
      expect(text(prose).split(" ").length).toBeGreaterThan(300);
      expect(prose).toMatch(/<h2/);
      expect(html).toContain('href="/blog"');
      expect(html).toContain('href="/#get-started"');
    }
  });

  test("the sitemap and the feed carry the blog and every post", async () => {
    const [sitemap, feed] = [await read("sitemap.xml"), await read("blog/rss.xml")];
    expect(sitemap).toContain(`<loc>${SITE.url}/blog</loc>`);
    expect(sitemap).toContain(`<loc>${SITE.url}/docs</loc>`);
    for (const doc of DOCS) expect(sitemap).toContain(`<loc>${SITE.url}/docs/${doc.slug}</loc>`);
    expect(feed).toContain(`<link>${SITE.url}/blog</link>`);
    for (const post of POSTS) {
      expect(sitemap).toContain(`<loc>${SITE.url}/blog/${post.slug}</loc>`);
      expect(feed).toContain(`<link>${SITE.url}/blog/${post.slug}</link>`);
      expect(feed).toContain(`<guid isPermaLink="true">${SITE.url}/blog/${post.slug}</guid>`);
    }
    expect(feed.match(/<item>/g)).toHaveLength(POSTS.length);
    // llms.txt is written from the same lists, so it names every doc and post once.
    const llms = await read("llms.txt");
    expect(llms.match(new RegExp(`${SITE.url}/blog/`, "g"))).toHaveLength(POSTS.length);
    expect(llms.match(new RegExp(`${SITE.url}/docs/`, "g"))).toHaveLength(DOCS.length);
  });

  test("Donate goes to the Stripe link when one is set, and is nowhere when none is", async () => {
    const { url } = SITE.donate;
    if (url) expect(url).toMatch(/^https:\/\/(?:donate|buy)\.stripe\.com\/[\w/]+$/);
    // The repository's Sponsor button goes to the same place, or nowhere.
    const funding = new URL("../../.github/FUNDING.yml", import.meta.url);
    if (url) expect(await readFile(funding, "utf8")).toContain(`custom: ["${url}"]`);
    else expect(existsSync(funding)).toBe(false);
    for (const page of PAGES) {
      const html = await read(page);
      const links = [...html.matchAll(/<a\s[^>]*>\s*Donate\s*<\/a>/g)].map(([tag]) => tag);
      if (!url) {
        expect(links).toEqual([]);
        expect(html).not.toContain("stripe.com");
        continue;
      }
      // The masthead and the footer on every page; the home page also asks under the plans.
      expect(links.length).toBeGreaterThanOrEqual(page === "index.html" ? 3 : page === "404.html" ? 0 : 2);
      for (const link of links) {
        expect(link).toContain(`href="${url}"`);
        expect(link).toContain('rel="noopener"');
      }
    }
  });

  test("Antigravity is among the clients the page names", async () => {
    const html = await read("index.html");
    expect(SITE.description).toContain("Antigravity");
    // A tab in the quick start, a mark among the clients, and the answer to "which clients".
    expect(html).toContain("Antigravity</span></label>");
    expect(html).toContain("Antigravity</li>");
    expect(text(html)).toContain("Claude Code, Codex, Cursor, VS Code and Antigravity");
    expect(await read("llms.txt")).toContain("`antigravity`");
  });

  test("the 404 page is kept out of search results", async () => {
    expect(meta(await read("404.html"), "robots")).toContain("noindex");
  });

  for (const page of PAGES) {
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
      const path = page === "index.html" ? "/" : page === "404.html" ? "/nothing-here" : `/${page.replace(/\.html$/, "")}`;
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
