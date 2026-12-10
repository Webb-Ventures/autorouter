import { POSTS } from "@/lib/blog";
import { DOCS } from "@/lib/docs";
import { SITE } from "@/lib/site";

// /llms.txt: what the site is and where its pages are, for a model reading it without a
// browser. Written once at build time, so every doc and post is listed without a second
// list to keep.
export const dynamic = "force-static";

export function GET() {
  const body = `# autorouter

> autorouter is an open-source MCP server that keeps a handful of tools in context and puts every other MCP server, skill and plugin behind one search. It works with Claude Code, Codex, Cursor, VS Code and Antigravity.

Every MCP server registered with a coding agent loads its whole tool list into the prompt on every turn. autorouter replaces those lists with four tools: the model searches for a capability in plain language (\`find_capabilities\`), reads its real schema (\`describe_capability\`), and calls it (\`call_capability\`). In the README's example report this takes tool definitions from about 87,524 tokens to about 752.

Install: \`npm install -g autorouter-mcp\`, then \`autorouter init --target claude\` and \`autorouter adopt --target claude\`. \`--target\` takes \`claude\`, \`codex\`, \`cursor\`, \`vscode\` or \`antigravity\`.

## Docs

${DOCS.map((doc) => `- [${doc.title}](${SITE.url}/docs/${doc.slug}): ${doc.description}`).join("\n")}

## Blog

${POSTS.map((post) => `- [${post.title}](${SITE.url}/blog/${post.slug}): ${post.description}`).join("\n")}

## Links

- [Source code and README](${SITE.repo}): MIT licensed
- [npm package](${SITE.npm})
- [Changelog](${SITE.repo}/blob/main/CHANGELOG.md)
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
