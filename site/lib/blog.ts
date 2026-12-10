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
// Only server components and routes import this: it reads the disk.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";

export interface Post {
  slug: string;
  title: string;
  description: string;
  /** YYYY-MM-DD */
  date: string;
  updated: string;
  keywords: string[];
  /** The body as HTML. Markdown from this repository only, so it is trusted. */
  html: string;
  minutes: number;
}

const DIR = join(process.cwd(), "content", "blog");
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function parse(file: string): Post {
  const slug = file.replace(/\.md$/, "");
  const fail = (why: string): never => {
    throw new Error(`content/blog/${file}: ${why}`);
  };
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail("name it in lower case with hyphens: it is the post's address");

  const source = readFileSync(join(DIR, file), "utf8");
  const head = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!head) return fail("starts with no --- head");
  const fields = new Map<string, string>();
  for (const line of head[1]!.split("\n")) {
    const pair = /^([a-z]+):\s*(.+)$/.exec(line);
    if (!pair) return fail(`expected "key: value" in the head, got: ${line}`);
    fields.set(pair[1]!, pair[2]!.trim());
  }
  const need = (key: string) => fields.get(key) ?? fail(`the head has no ${key}`);

  const [title, description, date] = [need("title"), need("description"), need("date")];
  const updated = fields.get("updated") ?? date;
  if (title.length > 70) fail(`the title is ${title.length} characters; 70 is what a search result shows`);
  if (description.length > 170) fail(`the description is ${description.length} characters; keep it under 170`);
  for (const day of [date, updated]) {
    if (!DAY.test(day) || Number.isNaN(Date.parse(day))) fail(`"${day}" is not a date (YYYY-MM-DD)`);
  }
  if (updated < date) fail("updated is before date");

  const body = source.slice(head[0].length);
  // The page has the one h1, from the title.
  if (/^# /m.test(body.replace(/```[\s\S]*?```/g, ""))) fail("start headings at ## (the title is the h1)");
  return {
    slug,
    title,
    description,
    date,
    updated,
    keywords: (fields.get("keywords") ?? "").split(",").map((k) => k.trim()).filter(Boolean),
    html: marked.parse(body, { async: false, gfm: true }),
    minutes: Math.max(1, Math.round(body.split(/\s+/).length / 220)),
  };
}

/** Every post, newest first; posts of one day in the order of their names. */
export const POSTS: Post[] = readdirSync(DIR)
  .filter((file) => file.endsWith(".md"))
  .sort()
  .map(parse)
  .sort((a, b) => b.date.localeCompare(a.date));

/** "10 December 2026", whatever the machine's own time zone. */
export const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const BLOG = {
  title: "Blog",
  description:
    "Notes from building autorouter: what MCP tool definitions cost in context, how the router finds the right tool, and how to set it up.",
} as const;
