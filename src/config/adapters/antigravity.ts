import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ServerEntry } from "../types.ts";
import { normalizeServer, type RawServer } from "./shared.ts";
import { homeDir, readJson } from "../../util/paths.ts";

/**
 * Google Antigravity (the `agy` CLI, the IDE and the app share one config).
 *
 * Its MCP servers live in one user-level file, `~/.gemini/config/mcp_config.json`,
 * under `mcpServers`. There is no per-project file: the only other source is a
 * plugin's own `mcp_config.json`, which is not read here — a plugin server's
 * `${X}` placeholders are filled from values Antigravity holds, not from the
 * environment, so the router could not start one faithfully.
 *
 * Two spellings differ from every other harness, and both are what
 * `agy mcp add` / `agy mcp disable` actually write: a remote server's address
 * is `serverUrl` (`url` is accepted too), and a switched-off server carries
 * `disabled: true`. normalizeServer() reads both.
 */
export function antigravityConfigPath(): string {
  return join(homeDir(), ".gemini", "config", "mcp_config.json");
}

/** Where the Antigravity IDE kept the same file before it moved under `config/`. */
export function antigravityLegacyConfigPath(): string {
  return join(homeDir(), ".gemini", "antigravity", "mcp_config.json");
}

/** Every file Antigravity servers are read from, current location first. */
export function antigravityConfigPaths(): string[] {
  return [antigravityConfigPath(), antigravityLegacyConfigPath()];
}

/**
 * The file `init` registers the router in: the current one, unless this machine
 * only has the older location — writing a second file beside it would leave the
 * router registered somewhere that install does not read.
 */
export function antigravityWritePath(): string {
  const current = antigravityConfigPath();
  const legacy = antigravityLegacyConfigPath();
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/** `~/.gemini/GEMINI.md`, the rules file Antigravity loads in every workspace. */
export function antigravityRulesPath(): string {
  return join(homeDir(), ".gemini", "GEMINI.md");
}

export async function loadAntigravity(): Promise<ServerEntry[]> {
  const out: ServerEntry[] = [];
  for (const path of antigravityConfigPaths()) {
    const cfg = await readJson<{ mcpServers?: Record<string, RawServer> }>(path);
    for (const [name, raw] of Object.entries(cfg?.mcpServers ?? {})) {
      const e = normalizeServer(name, raw, "antigravity");
      if (e) out.push(e);
    }
  }
  return out;
}
