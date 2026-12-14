// The documentation: one Markdown file per page in content/docs, read at build time. The
// file's name is the page's address (/docs/<name>). Its head places it in the menu:
//
//   ---
//   title: Under 70 characters: the page's title and its h1
//   label: A shorter name for the menu     (optional; the title otherwise)
//   description: One or two sentences, under 170 characters, for search results
//   section: Start | Concepts | Guides | Reference
//   order: 1                               (its place within the section)
//   ---
//
// The README is where these facts are kept first. A page here says the same thing at
// more length, so a change to one is a change to the other.
//
// Only server components and routes import this: it reads the disk (lib/markdown.ts).
import { type Section, minutes, sources, titled, toAnchoredHtml } from "./markdown";

/** The menu's groups, in the order a new reader needs them. */
export const SECTIONS = ["Start", "Concepts", "Guides", "Reference"] as const;
type SectionName = (typeof SECTIONS)[number];

export interface Doc {
  slug: string;
  title: string;
  label: string;
  description: string;
  section: SectionName;
  order: number;
  /** The body as HTML, each h2 and h3 with an id. */
  html: string;
  /** The h2s, for "On this page". */
  sections: Section[];
  minutes: number;
}

/** Every page, in the menu's order. */
export const DOCS: Doc[] = sources("docs")
  .map((source): Doc => {
    const { title, description } = titled(source);
    const section = source.need("section") as SectionName;
    if (!SECTIONS.includes(section)) source.fail(`section is one of ${SECTIONS.join(", ")}, not "${section}"`);
    const order = Number(source.need("order"));
    if (!Number.isInteger(order)) source.fail("order is a whole number");
    return { slug: source.slug, title, label: source.get("label") ?? title, description, section, order, ...toAnchoredHtml(source), minutes: minutes(source.body) };
  })
  .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || a.order - b.order);

export const DOC_GROUPS = SECTIONS.map((name) => ({ name, pages: DOCS.filter((doc) => doc.section === name) })).filter((group) => group.pages.length > 0);

export const DOCS_HOME = {
  title: "Documentation",
  description:
    "How to install autorouter, move your MCP servers, skills and plugins behind it, add and authorize servers, and configure what the router does.",
} as const;
