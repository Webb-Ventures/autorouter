export type CapabilityKind = "tool" | "skill" | "prompt" | "resource" | "command" | "agent";

export type Capability = {
  /** Globally unique, stable: "mcp:supabase/execute_sql", "skill:dataviz". */
  id: string;
  kind: CapabilityKind;
  /** Bare name within its namespace. */
  name: string;
  /** Owning MCP server or plugin, when there is one. */
  server?: string;
  /**
   * For skills: whose it is. Project skills are hidden per repo (in that repo's
   * settings.local.json), never in user settings, where the bare-name override
   * would hide a same-named skill in every project.
   */
  origin?: "user" | "project" | "plugin";
  title?: string;
  description: string;
  keywords: string[];
  inputSchema?: unknown;
  /** For skills/commands: file whose body is the instruction payload. */
  bodyPath?: string;
  /**
   * A command's `argument-hint` frontmatter, shown beside its slash command so
   * the user knows what to type after it.
   */
  argumentHint?: string;
  /** URI for resource capabilities. */
  uri?: string;
  /** Rough token cost if this were exposed natively; powers `doctor`. */
  approxTokens: number;
};

export type Catalog = {
  version: number;
  builtAt: number;
  cwd: string;
  /** mtime+size fingerprint of every source file, for invalidation. */
  sources: Record<string, string>;
  capabilities: Capability[];
  /** Servers that failed to enumerate, with the reason. */
  errors: Record<string, string>;
};

/**
 * Bump this whenever a bug could have persisted a *wrong* catalog.
 *
 * A cached catalog records the fingerprints of its own inputs, so one built
 * from a stale server list is indistinguishable from a correct one: it is not
 * stale, and every later process loads it and has no reason to rebuild. That is
 * not self-healing — it survives restarts and outlives the process that caused
 * it. Bumping the version is the only lever that reaches an already-written
 * cache, because `loadCatalog` discards a mismatched one outright.
 *
 * 5: `refresh()` used to rebuild from the config resolved at startup, so any
 *    server registered while a `serve` process was running was written out of
 *    the catalog and then cached as current.
 * 6: skills gained `origin`, and unapproved `.mcp.json` servers used to be
 *    indexed (and launched) from any repo the router started in.
 * 7: the skill folders grew: the router's own (`~/.autorouter`), `~/.agents`,
 *    `~/.codex` and a repo's `.codex/skills`. A catalog cached before that does
 *    not watch them, so a skill added to one stayed unseen until the TTL ran out.
 * 8: the router has plugins of its own (`~/.autorouter/plugins`), which a catalog
 *    cached before that does not watch.
 */
export const CATALOG_VERSION = 8;

/** ~4 chars/token is close enough for a budget estimate. */
export function estimateTokens(...parts: Array<string | unknown>): number {
  let chars = 0;
  for (const part of parts) {
    if (part == null) continue;
    chars += typeof part === "string" ? part.length : JSON.stringify(part).length;
  }
  return Math.ceil(chars / 4);
}

/** Matches "server.*", "mcp:server/*", or a bare tool name against an id. */
export function matchesPattern(id: string, pattern: string): boolean {
  const normalized = pattern.includes(":") ? pattern : `*:${pattern.replace(/\./g, "/")}`;
  const rx = new RegExp(
    "^" + normalized.split("*").map(escapeRegex).join(".*") + "$",
    "i",
  );
  return rx.test(id);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
