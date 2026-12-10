// What the page says about itself, in one place: metadata, structured data, the
// sitemap and the social image all read from here.

import { CANONICAL_HOST } from "../worker/config";

export const SITE = {
  name: "autorouter",
  url: `https://${CANONICAL_HOST}`,
  title: "autorouter: an MCP router for Claude Code, Codex, Cursor and VS Code",
  headline: "One tool instead of every tool.",
  description:
    "autorouter is an open-source MCP server that keeps a few tools in context and puts every other server, skill and plugin behind one search. For Claude Code, Codex, Cursor, VS Code and Antigravity.",
  install: "npm install -g autorouter-mcp",
  repo: "https://github.com/Webb-Ventures/autorouter",
  npm: "https://www.npmjs.com/package/autorouter-mcp",
  publisher: { name: "Webb Ventures", url: "https://github.com/Webb-Ventures" },
  // A Stripe Payment Link on which the donor chooses the amount. While it is empty the
  // site has no Donate link anywhere; test/build.test.ts checks whichever state was built.
  donate: { url: "" as string },
  colors: { paper: "#17121f", stage: "#1f1730", ink: "#efe9f7", violet: "#9a7bff", peach: "#ffb48a", rule: "#3a2f4c", muted: "#a79bb8" },
} as const;

/** The social image, for a page that sets its own Open Graph data (which replaces the layout's). */
export const OG_IMAGE = { url: "/og.png", width: 1200, height: 630, alt: `${SITE.name}: ${SITE.headline}` };
