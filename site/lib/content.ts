// The page's words that more than one place reads: the FAQ is rendered on the page and
// also published as structured data, and the quick start's clients feed its tabs.
// Text in `backticks` is rendered as code. Every claim here comes from the README.

import * as logos from "./logos";
import { TOKENS, formatTokens } from "./meter";

// Sections of the home page are written from the root, so the same links work from the
// docs and the blog.
export const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/#features", label: "Features" },
  { href: "/#safety", label: "Safety" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
  { href: "/docs", label: "Docs" },
  { href: "/blog", label: "Blog" },
] as const;

export const CLIENTS = [
  { id: "claude", label: "Claude Code", logo: logos.claude },
  { id: "codex", label: "Codex", logo: logos.openai },
  { id: "cursor", label: "Cursor", logo: logos.cursor },
  { id: "vscode", label: "VS Code", logo: logos.vscode },
  { id: "antigravity", label: "Antigravity", logo: logos.google },
] as const;

export const FAQ = [
  {
    q: "What is autorouter?",
    a: "autorouter is an open-source MCP server that sits between your coding agent and everything it can call. It keeps four tools in the prompt and puts every other MCP server, skill and plugin behind a search, so a tool's definition is loaded only when a task needs it.",
  },
  {
    q: "Which clients does it work with?",
    a: "`autorouter init` sets it up for Claude Code, Codex, Cursor, VS Code and Antigravity. Tool promotion works in Claude Code 2.1.232 or later, GitHub Copilot and opencode. Other MCP clients, such as Gemini CLI and Claude Desktop, use the same search, describe and call tools, and the schema arrives with the search result.",
  },
  {
    q: "Do I need an API key?",
    a: "No. Search runs on a local BM25 index with no dependencies. Results are reranked by the cheapest model in the harness you are already signed in to, through its own command line, so there is no second bill. An API key or an embeddings provider is optional.",
  },
  {
    q: "Will it change my existing setup, and can I undo it?",
    a: "`autorouter adopt` moves your servers out of the harness config and into the router's. Every change is backed up verbatim first, and `autorouter restore --target claude` puts it back byte for byte. Add `--dry-run` to preview the change without writing anything.",
  },
  {
    q: "What happens to my skills and slash commands?",
    a: "They keep working. On Claude Code, adopted skills stay invocable by name and with `/name`; only their descriptions leave the prompt. Plugin commands and agents are republished as slash commands through the router.",
  },
  {
    q: "What does the permission prompt show?",
    a: "A promoted tool shows its real name, and the host checks arguments against its real schema. Before a tool is promoted, calls go through `call_capability`, and every result is prefixed with the server and tool that ran. List a tool under `confirm` to require a second, explicit call, or under `exclude` to keep it out of search entirely.",
  },
  {
    q: "How do I add a server later?",
    a: "Run `autorouter add linear --url https://mcp.linear.app/mcp`, or keep using your harness: `claude mcp add` still works, and a running router moves the new entry behind search for you.",
  },
  {
    q: "Does it run on my machine?",
    a: "Yes. autorouter is a local process that your client starts, with no account and no hosted service. OAuth tokens are stored on your machine under `~/.autorouter/oauth`, readable only by you.",
  },
  {
    q: "How do I update it?",
    a: "`autorouter update` upgrades in place with the package manager that installed it. Restart your client afterwards so it starts the new build.",
  },
] as const;

/** FAQ text without the code marks, for structured data. */
export const plain = (text: string) => text.replace(/`/g, "");

/**
 * The caveats behind the page's claims. A claim carries a superscript (components/NoteRef)
 * that points at its note in the footer, by position here: the first note is note 1.
 */
export const NOTES = [
  `Measured by \`autorouter doctor\` on one example setup: about ${formatTokens(TOKENS.all)} tokens of tool definitions with every server exposed directly, against about ${formatTokens(TOKENS.routed)} for the router's own tools. Your figures depend on the servers, skills and plugins you have; run \`autorouter doctor\` to see them.`,
  "The four are `find_capabilities`, `describe_capability`, `call_capability` and `activate_capabilities`. A fifth, `add_server`, is off unless you turn it on. Where the client supports promotion, tools you have used join the list as well, within a budget of 3,000 tokens.",
  "Results are reranked by the coding agent you are already signed in to, through its own command line. Embeddings are optional, and need a Voyage or OpenAI key if you turn them on.",
  "Promotion needs a client that picks up changes to its tool list: Claude Code 2.1.232 or later, GitHub Copilot and opencode. On other clients a tool stays one `call_capability` away.",
] as const;
