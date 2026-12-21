// What the page says about itself, in one place: metadata, structured data, the
// sitemap and the social image all read from here.

import { CANONICAL_HOST } from "../worker/config";

export const SITE = {
  name: "autorouter",
  url: `https://${CANONICAL_HOST}`,
  title: "autorouter: an MCP router for Claude Code, Codex, Cursor and VS Code",
  headline: "Connect every MCP server. Load only the tools your agent uses.",
  description:
    "autorouter is an open-source MCP server that keeps a few tools in context and puts every other server, skill and plugin behind one search. For Claude Code, Codex, Cursor, VS Code and Antigravity.",
  install: "npm install -g autorouter-mcp",
  repo: "https://github.com/Webb-Ventures/autorouter",
  npm: "https://www.npmjs.com/package/autorouter-mcp",
  publisher: { name: "Webb Ventures", url: "https://github.com/Webb-Ventures" },
  // A Stripe Payment Link on which the donor chooses the amount. Emptied, the site has no
  // Donate link anywhere; test/build.test.ts checks whichever state was built.
  // .github/FUNDING.yml carries the same address for the repository's Sponsor button.
  donate: { url: "https://donate.stripe.com/14A8wO4Z32oMfG5f7I5J601" as string },
  // The palette, for what cannot read globals.css: the social image, the manifest and the
  // browser's theme colour. Keep it in step with :root there.
  colors: { paper: "#f4f4f1", ink: "#111214", muted: "#5a5d66", rule: "#dcdcd6", accent: "#ef5a1c", night: "#131417" },
} as const;

/** The social image, for a page that sets its own Open Graph data (which replaces the layout's). */
export const OG_IMAGE = { url: "/og.png", width: 1200, height: 630, alt: `${SITE.name}: ${SITE.headline}` };
