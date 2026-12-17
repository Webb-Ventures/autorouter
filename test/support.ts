// How the tests launch TypeScript as a child process, the way a harness launches the
// router: Node, with tsx's loader. Every path is absolute, because some tests spawn
// from another folder.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(
  join(dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist", "loader.mjs"),
).href;
/** How to run a script the way a harness would: Node, through tsx when it is TypeScript. */
export const node = (file: string, ...args: string[]) => ({
  command: process.execPath,
  args: file.endsWith(".ts") ? ["--import", tsx, file, ...args] : [file, ...args],
});

export const FIXTURE = join(here, "fixtures", "fake-mcp-server.ts");
/** A downstream MCP server over HTTP, for the managed-server tests. */
export const HTTP_FIXTURE = join(here, "fixtures", "fake-http-server.ts");
/** The CLI, from source. */
export const CLI = join(here, "..", "src", "cli.ts");

/** A config entry that runs the fake MCP server. */
export const fake = (...args: string[]) => node(FIXTURE, ...args);

/**
 * `autorouter serve`, from source. Set AUTOROUTER_TEST_CLI to a built file
 * (dist/cli.js) to put the published bundle through the same tests.
 */
export const SERVE = node(
  process.env.AUTOROUTER_TEST_CLI ? resolve(process.env.AUTOROUTER_TEST_CLI) : join(here, "..", "src", "cli.ts"),
  "serve",
);
