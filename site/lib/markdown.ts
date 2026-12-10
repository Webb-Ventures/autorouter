// Markdown files with a --- head, read at build time: the blog's posts (lib/blog.ts) and
// the documentation's pages (lib/docs.ts). A file's name is its page's address, and a
// file that is wrong fails the build with its own name in the message.
//
// Only server components and routes import this: it reads the disk.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Marked, type Tokens } from "marked";

export interface Source {
  /** The file's name without .md. */
  slug: string;
  /** Everything after the head. */
  body: string;
  /** A field of the head, if the file has it. */
  get(key: string): string | undefined;
  /** A field of the head, or a failed build. */
  need(key: string): string;
  fail(why: string): never;
}

/** Every .md file in content/<folder>, in the order of their names. */
export function sources(folder: string): Source[] {
  const dir = join(process.cwd(), "content", folder);
  return readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => {
      const slug = file.replace(/\.md$/, "");
      const fail = (why: string): never => {
        throw new Error(`content/${folder}/${file}: ${why}`);
      };
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail("name it in lower case with hyphens: it is the page's address");

      const source = readFileSync(join(dir, file), "utf8");
      const head = /^---\n([\s\S]*?)\n---\n/.exec(source);
      if (!head) return fail("starts with no --- head");
      const fields = new Map<string, string>();
      for (const line of head[1]!.split("\n")) {
        const pair = /^([a-z]+):\s*(.+)$/.exec(line);
        if (!pair) return fail(`expected "key: value" in the head, got: ${line}`);
        fields.set(pair[1]!, pair[2]!.trim());
      }

      const body = source.slice(head[0].length);
      // The page has the one h1, from the title.
      if (/^# /m.test(body.replace(/```[\s\S]*?```/g, ""))) fail("start headings at ## (the title is the h1)");
      const get = (key: string) => fields.get(key);
      return { slug, body, get, need: (key) => get(key) ?? fail(`the head has no ${key}`), fail };
    });
}

/** The title and description every page needs, within what a search result shows. */
export function titled(source: Source) {
  const [title, description] = [source.need("title"), source.need("description")];
  if (title.length > 70) source.fail(`the title is ${title.length} characters; 70 is what a search result shows`);
  if (description.length > 170) source.fail(`the description is ${description.length} characters; keep it under 170`);
  return { title, description };
}

/** A reading time, at 220 words a minute. */
export const minutes = (body: string) => Math.max(1, Math.round(body.split(/\s+/).length / 220));

const plain = new Marked({ gfm: true });

/** The body as HTML. Markdown from this repository only, so it is trusted. */
export const toHtml = (body: string) => plain.parse(body, { async: false });

/** "Choosing `scopes`" is #choosing-scopes. */
const anchor = (text: string) =>
  text
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const anchored = new Marked({
  gfm: true,
  renderer: {
    heading({ tokens, depth, text }: Tokens.Heading) {
      const id = depth === 2 || depth === 3 ? ` id="${anchor(text)}"` : "";
      return `<h${depth}${id}>${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
  },
});

export interface Section {
  id: string;
  title: string;
}

/** The body as HTML whose headings can be linked to, and its h2s for a table of contents. */
export function toAnchoredHtml(source: Source): { html: string; sections: Section[] } {
  const headings = anchored
    .lexer(source.body)
    .filter((token): token is Tokens.Heading => token.type === "heading" && (token.depth === 2 || token.depth === 3));
  const ids = headings.map((heading) => anchor(heading.text));
  const twice = ids.find((id, at) => ids.indexOf(id) !== at);
  if (twice !== undefined) source.fail(`two headings would both be #${twice}; reword one`);
  return {
    html: anchored.parse(source.body, { async: false }),
    sections: headings.filter((heading) => heading.depth === 2).map((heading) => ({ id: anchor(heading.text), title: heading.text.replace(/[`*_]/g, "") })),
  };
}
