import { join, resolve } from "node:path";
import { DEFAULT_CONFIG, type RouterConfig, type ServerEntry } from "./types.ts";
import { homeDir, absPath, readJson, claudeInstall, claudeSettingsPath, type ClaudeInstall } from "../util/paths.ts";
import { loadClaude } from "./adapters/claude.ts";
import { loadCursor, loadVscode } from "./adapters/cursor.ts";
import { loadCodex } from "./adapters/codex.ts";
import { antigravityConfigPaths, loadAntigravity } from "./adapters/antigravity.ts";
import { installedPluginsPath, loadPluginServers } from "./adapters/plugins.ts";
import { listRouterPlugins, loadRouterPluginServers, routerPluginSources } from "./adapters/routerPlugins.ts";
import { cmuxSocketPath, loadCmux } from "./adapters/cmux.ts";
import { isSelfReference, normalizeServer, specKey } from "./adapters/shared.ts";
import { mainCheckout } from "../workspace/trust.ts";

export type ResolvedConfig = {
  config: RouterConfig;
  servers: ServerEntry[];
  configPath: string | null;
  cwd: string;
  /** The Claude Code install whose servers, plugins and skills this reflects. */
  install: ClaudeInstall;
  /**
   * Every file whose contents could change the server list, existing or not.
   *
   * The catalog fingerprints these. Without them a server registered by
   * `claude mcp add` is invisible to a running router until the 6-hour TTL
   * expires — the router's own config was fingerprinted, but the harness
   * configs it imports from were not, which is the one place a server is most
   * likely to appear. Paths are listed whether or not they exist today: a file
   * that shows up later has to register as a change, and `fingerprint` records
   * a missing file as "missing" rather than skipping it.
   */
  sources: string[];
};

/** Config files each importer reads, for change detection. */
function harnessSources(name: string, cwd: string, install: ClaudeInstall): string[] {
  const home = homeDir();
  switch (name) {
    case "claude":
      // The settings files carry .mcp.json approvals, so they gate which
      // project servers are indexed and have to invalidate the catalog too.
      return [
        install.claudeJson,
        join(cwd, ".mcp.json"),
        claudeSettingsPath(install),
        join(cwd, ".claude", "settings.json"),
        join(cwd, ".claude", "settings.local.json"),
        join(home, ".autorouter", "approvals.json"),
      ];
    case "cursor":
      return [join(home, ".cursor", "mcp.json"), join(cwd, ".cursor", "mcp.json")];
    case "vscode":
      return [join(home, ".vscode", "mcp.json"), join(cwd, ".vscode", "mcp.json")];
    case "codex":
      return [join(home, ".codex", "config.toml"), join(cwd, ".codex", "config.toml")];
    case "antigravity":
      return antigravityConfigPaths();
    case "plugins":
      return [installedPluginsPath(install)];
    case "cmux":
      // Present only while cmux runs, so starting or quitting it re-indexes.
      return [cmuxSocketPath()];
    default:
      return [];
  }
}

function configCandidates(cwd: string): string[] {
  const explicit = process.env.AUTOROUTER_CONFIG;
  return [
    ...(explicit ? [absPath(explicit, cwd)] : []),
    join(cwd, ".autorouter.json"),
    join(cwd, "autorouter.json"),
    join(homeDir(), ".config", "autorouter", "config.json"),
    join(homeDir(), ".autorouter.json"),
  ];
}

/** Drops keys whose value is undefined so they cannot shadow a default. */
function pruneUndefined<T extends object>(o: T | null | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * `install` picks the Claude Code install whose servers and plugins are read —
 * the active one ($CLAUDE_CONFIG_DIR, else ~/.claude) unless a caller adopting
 * several installs names another.
 */
export async function resolveConfig(
  cwd = process.cwd(),
  opts: { install?: ClaudeInstall } = {},
): Promise<ResolvedConfig> {
  const install = opts.install ?? claudeInstall();
  let user: Partial<RouterConfig> | null = null;
  let configPath: string | null = null;
  for (const candidate of configCandidates(cwd)) {
    const loaded = await readJson<Partial<RouterConfig>>(candidate);
    if (loaded) {
      user = loaded;
      configPath = candidate;
      break;
    }
  }

  // Spreading `user` wholesale would let a key that is merely *present* and
  // undefined blank a default — and `adopt` writes a config containing only
  // `servers`, which is exactly that case. Take a user value only when it is
  // actually set, so omitting a key means "keep the default" rather than
  // "disable it". `servers` is the one exception: it is purely additive and has
  // no meaningful default.
  const config: RouterConfig = {
    ...DEFAULT_CONFIG,
    ...pruneUndefined(user),
    selector: { ...DEFAULT_CONFIG.selector, ...pruneUndefined(user?.selector) },
    embeddings: { ...DEFAULT_CONFIG.embeddings, ...pruneUndefined(user?.embeddings) },
    servers: { ...user?.servers },
    spillOverrides: { ...user?.spillOverrides },
  };

  applyEnvOverrides(config);

  // The router's own plugins are its own config, so `import` does not gate them.
  const own = await listRouterPlugins();
  const imported: ServerEntry[] = await loadRouterPluginServers(own).catch(() => []);
  const sources: string[] = await routerPluginSources();
  const loaders: Record<string, () => Promise<ServerEntry[]>> = {
    claude: () => loadClaude(cwd, install),
    cursor: () => loadCursor(cwd),
    vscode: () => loadVscode(cwd),
    codex: () => loadCodex(cwd),
    antigravity: () => loadAntigravity(),
    plugins: () => loadPluginServers(install, new Set(own.map((p) => p.key))),
    cmux: () => loadCmux(),
  };
  // The importers read unrelated files, so they run concurrently. Their results
  // are appended in `import` order all the same: that order decides which
  // registration wins a dedupe and which name gets a "-2" suffix.
  const loads: Promise<ServerEntry[]>[] = [];
  for (const name of config.import) {
    // Own keys only: "constructor" in `import` would otherwise reach a
    // prototype method, which the old in-loop try/catch happened to absorb.
    const load = Object.prototype.hasOwnProperty.call(loaders, name) ? loaders[name] : undefined;
    if (!load) continue;
    sources.push(...harnessSources(name, cwd, install));
    // A broken harness config must not take the router down.
    loads.push(load().catch(() => []));
  }
  for (const entries of await Promise.all(loads)) imported.push(...entries);

  for (const [name, raw] of Object.entries(config.servers)) {
    const entry = normalizeServer(name, raw as any, "config");
    if (entry) imported.push(entry);
  }
  // A project's servers also serve its linked worktrees (same repository).
  const main = await mainCheckout(cwd);
  const projectServers = { ...config.projects?.[main]?.servers, ...config.projects?.[resolve(cwd)]?.servers };
  for (const [name, raw] of Object.entries(projectServers)) {
    const entry = normalizeServer(name, raw as any, "config:project");
    if (entry) imported.push(entry);
  }

  return { config, servers: dedupeServers(imported), configPath, cwd, install, sources };
}

/**
 * Env overrides let a harness pin router behaviour in its own server entry
 * (written by `autorouter init`) without a shared config file that would apply
 * to every harness at once.
 */
function applyEnvOverrides(config: RouterConfig): void {
  const env = process.env;
  if (env.AUTOROUTER_IMPORT) {
    config.import = env.AUTOROUTER_IMPORT.split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (env.AUTOROUTER_SELECTOR_MODEL) config.selector.model = env.AUTOROUTER_SELECTOR_MODEL;
  if (env.AUTOROUTER_SELECTOR_PROVIDER) {
    config.selector.provider = env.AUTOROUTER_SELECTOR_PROVIDER as RouterConfig["selector"]["provider"];
  }
  if (env.AUTOROUTER_SELECTOR_MODE) {
    config.selector.mode = env.AUTOROUTER_SELECTOR_MODE as RouterConfig["selector"]["mode"];
  }
  if (env.AUTOROUTER_SELECTOR_BASE_URL) config.selector.baseUrl = env.AUTOROUTER_SELECTOR_BASE_URL;
  if (env.AUTOROUTER_PROMPT_MODE) {
    config.promptMode = env.AUTOROUTER_PROMPT_MODE as RouterConfig["promptMode"];
  }
  if (env.AUTOROUTER_ACTIVATION) {
    config.activation = env.AUTOROUTER_ACTIVATION as RouterConfig["activation"];
  }
  if (env.AUTOROUTER_AUTO_ADOPT) config.autoAdopt = env.AUTOROUTER_AUTO_ADOPT !== "0";
  if (env.AUTOROUTER_AUTO_ADOPT_PROJECT) {
    config.autoAdoptProject = env.AUTOROUTER_AUTO_ADOPT_PROJECT !== "0";
  }
  if (env.AUTOROUTER_SKILL_UPDATE_HOURS) {
    const n = Number.parseFloat(env.AUTOROUTER_SKILL_UPDATE_HOURS);
    if (Number.isFinite(n) && n >= 0) config.skillUpdateHours = n;
  }
  if (env.AUTOROUTER_ALLOW_ADD_SERVER) config.allowAddServer = env.AUTOROUTER_ALLOW_ADD_SERVER !== "0";
  if (env.AUTOROUTER_EMBEDDINGS_PROVIDER) {
    config.embeddings.provider = env.AUTOROUTER_EMBEDDINGS_PROVIDER as RouterConfig["embeddings"]["provider"];
  }
  if (env.AUTOROUTER_EMBEDDINGS_MODEL) config.embeddings.model = env.AUTOROUTER_EMBEDDINGS_MODEL;
  if (env.AUTOROUTER_RESULTS_MODE) {
    config.resultsMode = env.AUTOROUTER_RESULTS_MODE as RouterConfig["resultsMode"];
  }
  if (env.AUTOROUTER_WATCH_SEC) {
    const n = Number.parseFloat(env.AUTOROUTER_WATCH_SEC);
    if (Number.isFinite(n) && n >= 0) config.watchSec = n;
  }
  if (env.AUTOROUTER_SPILL_OVER_TOKENS) {
    const n = Number.parseInt(env.AUTOROUTER_SPILL_OVER_TOKENS, 10);
    if (Number.isFinite(n)) config.spillOverTokens = n;
  }
}

/**
 * The same server is usually registered in several harnesses at once. Collapse
 * by launch command (not by name, since names differ across configs) and drop
 * anything that would re-launch this router.
 */
function stable(m: Record<string, string> | undefined): string {
  return JSON.stringify(Object.entries(m ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The launch command alone is not identity. The same command with a different
 * environment (or the same URL with different headers) is a different server —
 * one binary pointed at a production and a development database, say — and
 * collapsing those sent calls to whichever was registered first.
 */
function dedupeKey(entry: ServerEntry): string {
  return entry.transport === "http"
    ? `${specKey(entry)}\u0000${stable(entry.headers)}`
    : `${specKey(entry)}\u0000${stable(entry.env)}\u0000${entry.cwd ?? ""}`;
}

/**
 * Where a registration was written, without the file within it: "config" and
 * "config:project" are both the router's own config, "claude" and
 * "claude:mcp.json" both Claude Code's.
 */
function sourceOf(entry: ServerEntry): string {
  return entry.origin.split(":")[0]!;
}

export function dedupeServers(entries: ServerEntry[]): ServerEntry[] {
  // Each group is one server, and remembers every registration folded into it.
  type Group = { entry: ServerEntry; members: { source: string; name: string }[] };
  const groups: Group[] = [];
  const byKey = new Map<string, Group[]>();
  const usedNames = new Set<string>();
  for (const entry of entries) {
    if (entry.disabled || isSelfReference(entry)) continue;
    const key = dedupeKey(entry);
    // One source naming the same URL twice, under two names, means it: two
    // accounts on one service (`linear` and `linear-wv`), each with its own
    // grant, which is stored by name. Only registrations from different sources
    // are the same server listed twice. Among the groups this one may join, the
    // one that already carries its name comes first.
    const source = sourceOf(entry);
    const compatible = (byKey.get(key) ?? []).filter(
      (g) => !g.members.some((m) => m.source === source && m.name !== entry.name),
    );
    const group = compatible.find((g) => g.members.some((m) => m.name === entry.name)) ?? compatible[0];
    if (group) {
      group.members.push({ source, name: entry.name });
      const existing = group.entry;
      // Two registrations of one URL are one server, and its OAuth settings are
      // usually written in only one of them. Whichever name survives, the
      // settings must: losing them here would send login back to dynamic
      // registration for a server that was given a client precisely because it
      // has none.
      const oauth =
        existing.transport === "http" && entry.transport === "http"
          ? (existing.oauth ?? entry.oauth)
          : undefined;
      // Likewise a sign-in command. It is only ever read from the router's own
      // config, which is processed after the harnesses, so the entry carrying
      // it is the one being folded away whenever a harness lists the server too.
      const login =
        existing.transport === "stdio" && entry.transport === "stdio"
          ? (existing.login ?? entry.login)
          : undefined;
      // And a `start` block, for the same reason: a harness cannot carry one,
      // so the same URL listed there too is still the server the router runs.
      const start =
        existing.transport === "http" && entry.transport === "http"
          ? (existing.start ?? entry.start)
          : undefined;
      // Prefer the shorter, more canonical name; record both origins. Not when
      // another server already holds that name, or two entries end up sharing it.
      if (entry.name.length < existing.name.length && !usedNames.has(entry.name)) {
        usedNames.delete(existing.name);
        group.entry = {
          ...entry,
          ...(oauth ? { oauth } : {}),
          ...(login ? { login } : {}),
          ...(start ? { start } : {}),
          origin: `${existing.origin}+${entry.origin}`,
        } as ServerEntry;
        usedNames.add(entry.name);
      } else {
        if (oauth && existing.transport === "http") existing.oauth = oauth;
        if (login && existing.transport === "stdio") existing.login = login;
        if (start && existing.transport === "http") existing.start = start;
        if (!existing.origin.includes(entry.origin)) existing.origin = `${existing.origin}+${entry.origin}`;
      }
      continue;
    }
    let name = entry.name;
    let n = 2;
    while (usedNames.has(name)) name = `${entry.name}-${n++}`;
    usedNames.add(name);
    const created: Group = { entry: { ...entry, name }, members: [{ source, name: entry.name }] };
    groups.push(created);
    byKey.set(key, [...(byKey.get(key) ?? []), created]);
  }
  return groups.map((g) => g.entry);
}
