// The blog: one Markdown file per post in content/blog, read at build time. The file's
// name is the post's address (/blog/<name>), and its head says what the pages, the feed,
// the sitemap and the structured data say about it:
//
//   ---
//   title: Under 70 characters, since it is the page's title
//   description: One or two sentences, under 170 characters, for search results
//   date: 2026-12-10
//   updated: 2026-12-20        (optional)
//   keywords: comma, separated
//   ---
//
// Only server components and routes import this: it reads the disk (lib/markdown.ts).
import { minutes, sources, titled, toHtml } from "./markdown";

export interface Post {
  slug: string;
  title: string;
  description: string;
  /** YYYY-MM-DD */
  date: string;
  updated: string;
  keywords: string[];
  /** The body as HTML. */
  html: string;
  minutes: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Every post, newest first; posts of one day in the order of their names. */
export const POSTS: Post[] = sources("blog")
  .map((source): Post => {
    const date = source.need("date");
    const updated = source.get("updated") ?? date;
    for (const day of [date, updated]) {
      if (!DAY.test(day) || Number.isNaN(Date.parse(day))) source.fail(`"${day}" is not a date (YYYY-MM-DD)`);
    }
    if (updated < date) source.fail("updated is before date");
    return {
      slug: source.slug,
      ...titled(source),
      date,
      updated,
      keywords: (source.get("keywords") ?? "").split(",").map((k) => k.trim()).filter(Boolean),
      html: toHtml(source.body),
      minutes: minutes(source.body),
    };
  })
  .sort((a, b) => b.date.localeCompare(a.date));

/** "10 December 2026", whatever the machine's own time zone. */
export const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const BLOG = {
  title: "Blog",
  description:
    "Notes from building autorouter: what MCP tool definitions cost in context, how the router finds the right tool, and how to set it up.",
} as const;
