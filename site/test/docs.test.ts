// The pages in content/docs, as lib/docs.ts reads them. What the built pages say about
// each one, and whether their links land, is checked in build.test.ts.

import { expect, test } from "vitest";
import { DOCS, DOC_GROUPS, SECTIONS } from "../lib/docs.ts";

test("every page has what a search result shows, within its limits", () => {
  expect(DOCS.length).toBeGreaterThan(0);
  for (const doc of DOCS) {
    expect(doc.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(doc.title.length).toBeLessThanOrEqual(70);
    expect(doc.description.length).toBeGreaterThanOrEqual(70);
    expect(doc.description.length).toBeLessThanOrEqual(170);
    // The menu is narrow: a label fits on one line of it, or two at most.
    expect(doc.label.length).toBeLessThanOrEqual(28);
  }
  for (const key of ["slug", "title", "label", "description"] as const) {
    expect(new Set(DOCS.map((doc) => doc[key])).size).toBe(DOCS.length);
  }
});

test("pages are in the menu's order, and no two share a place in it", () => {
  expect(DOC_GROUPS.map((group) => group.name)).toEqual(SECTIONS.filter((name) => DOCS.some((doc) => doc.section === name)));
  expect(DOC_GROUPS.flatMap((group) => group.pages)).toEqual(DOCS);
  for (const group of DOC_GROUPS) {
    const orders = group.pages.map((doc) => doc.order);
    expect(orders).toEqual([...new Set(orders)].sort((a, b) => a - b));
  }
  expect(DOCS[0]!.slug).toBe("getting-started");
});

test("the body is HTML with headings to link to, no h1, no inline style and no script", () => {
  for (const doc of DOCS) {
    expect(doc.html).toMatch(/<p>/);
    expect(doc.html).not.toMatch(/<h1|\sstyle="|<script|<style|<iframe|<img/);
    // Every h2 and h3 has an id, each id once, and "On this page" is the h2s.
    const ids = [...doc.html.matchAll(/<h[23] id="([^"]*)">/g)].map(([, id]) => id);
    expect(ids.length).toBe(doc.html.match(/<h[23][\s>]/g)?.length ?? 0);
    expect(ids.every((id) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id!))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(doc.sections.map((section) => section.id)).toEqual([...doc.html.matchAll(/<h2 id="([^"]*)">/g)].map(([, id]) => id));
    expect(doc.sections.length).toBeGreaterThan(1);
  }
});
