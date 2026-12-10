// The posts in content/blog, as lib/blog.ts reads them. What the built pages say about
// each one is checked in build.test.ts.

import { expect, test } from "vitest";
import { POSTS, longDate } from "../lib/blog.ts";

test("every post has what a search result shows, within its limits", () => {
  expect(POSTS.length).toBeGreaterThan(0);
  for (const post of POSTS) {
    expect(post.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(post.title.length).toBeLessThanOrEqual(70);
    expect(post.description.length).toBeGreaterThanOrEqual(70);
    expect(post.description.length).toBeLessThanOrEqual(170);
    expect(post.keywords.length).toBeGreaterThan(0);
    expect(post.minutes).toBeGreaterThanOrEqual(1);
  }
  expect(new Set(POSTS.map((post) => post.title)).size).toBe(POSTS.length);
  expect(new Set(POSTS.map((post) => post.description)).size).toBe(POSTS.length);
});

test("posts come newest first", () => {
  const dates = POSTS.map((post) => post.date);
  expect(dates).toEqual([...dates].sort().reverse());
});

test("the body is HTML with no h1, no inline style and no script", () => {
  for (const post of POSTS) {
    expect(post.html).toMatch(/<p>/);
    // The page's title is the h1; the policy drops inline style; a post runs nothing.
    expect(post.html).not.toMatch(/<h1|\sstyle="|<script|<style|<iframe/);
    // Images and links to files load from this origin or not at all (img-src 'self').
    for (const [, src] of post.html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)) expect(src).toMatch(/^\//);
  }
});

test("a date reads the same in any time zone", () => {
  expect(longDate("2026-12-10")).toBe("10 December 2026");
  expect(longDate("2027-01-01")).toBe("1 January 2027");
});
