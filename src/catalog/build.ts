import { basename, join, resolve } from "node:path";
import { readdir, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { ResolvedConfig } from "../config/resolve.ts";
import type { ServerEntry } from "../config/types.ts";
import type { Catalog, Capability } from "./types.ts";
import { CATALOG_VERSION, matchesPattern } from "./types.ts";
import { collectSkills } from "./providers/skills.ts";
import { collectPluginAssets } from "./providers/plugins.ts";
import { connect, enumerateServer } from "./providers/mcp.ts";
import { enumerateShared } from "./launches.ts";
import { cacheDir, claudeInstall, claudeSettingsPath, stripJsonComments, type ClaudeInstall } from "../util/paths.ts";
import { ensureDir, readText, writeText } from "../util/fs.ts";
import { authHint, authPath } from "../config/oauth.ts";
import { routerConfigPath } from "../config/write.ts";
import { listInstalledPlugins } from "../config/adapters/plugins.ts";
import { listRouterPlugins } from "../config/adapters/routerPlugins.ts";
import { mainCheckout } from "../workspace/trust.ts";

/**
 * One catalog per working directory and Claude Code install. Two installs open
 * in the same repo see different skills, plugins and servers; sharing a file
 * would have each router rebuild over the other's catalog on every start.
 */
export function catalogPath(cwd: string, install: ClaudeInstall = claudeInstall()): string {
  // The slug and suffix are only for a human reading the cache dir. They are
  // lossy ("/a/foo-bar" and "/a/foo/bar" slug the same, as do long paths
  // sharing a tail), so the hash is what keeps two projects, or two installs,
  // out of one file.
  const slugOf = (p: string, max: number) => p.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(-max);
  const suffix = install.isDefault ? "" : `@${slugOf(install.dir, 40)}`;
  const hash = createHash("sha256")
    .update(install.isDefault ? cwd : `${cwd}\0${install.dir}`)
    .digest("hex")
    .slice(0, 10);
  return join(cacheDir(), `catalog-${slugOf(cwd, 60)}${suffix}-${hash}.json`);
}

type Reused = { entry: ServerEntry; capabilities: Capability[] };

export type BuildOptions = {
  /**
   * A server the caller enumerated moments ago, whose capabilities stand in
   * for connecting to it again. `autorouter add` has just started the new
   * server to check it answers; launching it a second time for the rebuild
   * doubled the slowest part of the command (an `npx -y` first run). Used only
   * when the resolved entry is that same server under that same name, since
   * capability ids embed the name and dedupe may have renamed or folded it.
   */
  reuse?: Reused | Reused[];
  /**
   * The build this one replaces, when the rebuild was set off by a changed
   * file rather than by age or by someone asking for it.
   *
   * A server whose entry and grant are as they were keeps the capabilities it
   * had, and is not connected to. Every running router rebuilds when a config
   * changes, within seconds of the edit now that they watch for it, and most
   * such edits add or change one server: reconnecting to all the others, in
   * every session at once, was the whole cost of picking it up. What an
   * unchanged server lists is refreshed by age and by an explicit reindex, as
   * it was before.
   */
  previous?: { catalog: Catalog; servers: ServerEntry[] };
  /**
   * Every server is asked again: a forced refresh or a reindex. Without it a
   * server another build in this process listed moments ago, or one backing
   * off after failing, is not launched (catalog/launches.ts).
   */
  force?: boolean;
};

/**
 * A file every catalog lists as a source, rewritten when someone asks for a
 * reindex. That request has to reach routers in other processes, serving other
 * directories, whose own sources did not move: a server that was down when it
 * was indexed, or one whose tool list changed, leaves no file behind.
 */
export function reindexStampPath(): string {
  return join(cacheDir(), "reindex");
}

/** True when a reindex was asked for since `catalog` was built. */
export async function reindexRequested(catalog: Catalog): Promise<boolean> {
  const stamp = reindexStampPath();
  const recorded = catalog.sources[stamp] ?? "missing";
  // Measured the way the catalog recorded it (`<stat>#<digest>`). Comparing a
  // bare stat with that never matched once a stamp existed, so every rebuild a
  // file change set off counted as a reindex and reconnected to every server.
  return !sameSource(recorded, await fileFingerprint(stamp, recorded));
}

/** Marks every catalog stale, in this process and in every running router. */
export async function requestReindex(): Promise<void> {
  await ensureDir(cacheDir());
  // The length varies with the pid and the fingerprint is mtime plus size, so
  // two requests inside one mtime tick still differ more often than not.
  await writeText(reindexStampPath(), `${Date.now()} ${process.pid} ${Math.random().toString(36).slice(2)}\n`);
}

/**
 * When each server was last updated in place: `autorouter update <name>`
 * fetched a newer release of it, or restarted it.
 *
 * Nothing about the entry changes when that happens, so neither the config's
 * fingerprint nor the entry itself can tell a running router that what the
 * server lists may have moved, or that the process it holds open is the old
 * one. Every catalog lists this file as a source for that reason. A reindex
 * request would carry the news too, but it makes every session ask every
 * server again for the sake of one.
 */
export function restartsPath(): string {
  return join(cacheDir(), "restarts.json");
}

export async function readRestarts(): Promise<Record<string, number>> {
  try {
    const parsed = JSON.parse((await readText(restartsPath())) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Records that `names` were just updated; entries older than a week are forgotten. */
export async function markRestarted(names: string[]): Promise<void> {
  if (!names.length) return;
  const now = Date.now();
  const kept = Object.entries(await readRestarts()).filter(
    ([, at]) => typeof at === "number" && now - at < 7 * 24 * 60 * 60 * 1000,
  );
  await ensureDir(cacheDir());
  await writeText(
    restartsPath(),
    `${JSON.stringify({ ...Object.fromEntries(kept), ...Object.fromEntries(names.map((n) => [n, now])) })}\n`,
  );
}

export async function buildCatalog(resolved: ResolvedConfig, opts: BuildOptions = {}): Promise<Catalog> {
  const { config, servers, cwd, configPath } = resolved;
  const capabilities: Capability[] = [];
  const errors: Record<string, string> = {};
  // The router's own config, plus every harness config it imports from — a
  // server appearing in one of those is the most common way this catalog goes
  // out of date.
  // With no config yet, watch where one would be created: `autorouter add`
  // writes it there, and a running router has to notice.
  const sourceFiles: string[] = [
    configPath ?? routerConfigPath(null),
    reindexStampPath(),
    restartsPath(),
    ...resolved.sources,
  ];
  const kept = await unchangedServers(servers, opts.previous);
  const restarted = await readRestarts();
  // What another build listed before a reindex was asked for is not an answer
  // to it, nor is a failure from before it a reason to wait.
  const reindexAt = (await stat(reindexStampPath()).catch(() => null))?.mtimeMs ?? 0;

  // A grant is a real input to the catalog: an unauthorized server contributes
  // zero capabilities, so obtaining a token changes the result as surely as
  // editing the config does. Tracking that is what makes `autorouter login`
  // visible to a running serve process — the alternative is waiting out the
  // 6-hour TTL while the model is told the tool does not exist.
  sourceFiles.push(
    ...servers.filter((s) => s.transport === "http").map((s) => `${AUTH}${authPath(s.name)}`),
  );

  // Same switch for plugin skills and plugin assets: leaving "plugins" out of
  // `import` means none of a harness plugin's contents are indexed, commands
  // and agents included. The installed list is read once here for both of them,
  // per build, so a long-lived process never holds on to a stale copy.
  //
  // Plugins the router installed itself are always in, ahead of the harness's,
  // and stand in for its copy of the same plugin.
  const ownPlugins = await listRouterPlugins();
  const imported = config.import.includes("plugins") ? await listInstalledPlugins(resolved.install) : [];
  const plugins = [...ownPlugins, ...imported.filter((p) => !ownPlugins.some((o) => o.key === p.key))];

  // Skills, plugin assets and servers share nothing, so they are gathered
  // concurrently; the slowest (server connects) no longer waits behind the file
  // walks. Results are still appended in the old order below — skills, plugin
  // assets, then servers in config order — because search breaks score ties by
  // position.
  const [skills, pluginAssets, results] = await Promise.all([
    collectSkills(config.skillPaths, cwd, { install: resolved.install, plugins }),
    collectPluginAssets(resolved.install, plugins),
    // Servers are enumerated concurrently; one bad server must not block the rest.
    Promise.all(
      servers.map(async (entry) => {
        const reused = reusable(entry, opts.reuse) ?? kept.get(entry.name);
        if (reused) return { entry, caps: reused };
        try {
          // Shared with every other build in this process, and backed off
          // when it keeps failing: see catalog/launches.ts.
          const caps = await enumerateShared(
            entry,
            async () => {
              let client;
              try {
                client = await connect(entry);
                return await enumerateServer(entry, client);
              } finally {
                try {
                  await client?.close();
                } catch {}
              }
            },
            { force: opts.force, since: Math.max(restarted[entry.name] ?? 0, reindexAt) },
          );
          return { entry, caps };
        } catch (err) {
          return { entry, error: authHint(entry.name, err, entry.transport === "http" ? entry.oauth : undefined) };
        }
      }),
    ),
  ]);
  capabilities.push(...skills.capabilities);
  sourceFiles.push(...skills.sources);
  capabilities.push(...pluginAssets.capabilities);
  sourceFiles.push(...pluginAssets.sources);
  for (const r of results) {
    if ("error" in r && r.error) errors[r.entry.name] = r.error;
    else if ("caps" in r && r.caps) capabilities.push(...r.caps);
  }

  const filtered = capabilities.filter(
    (c) => !config.exclude.some((p) => matchesPattern(c.id, p)),
  );

  return {
    version: CATALOG_VERSION,
    builtAt: Date.now(),
    cwd,
    sources: await fingerprint(sourceFiles, cwd, resolved.install),
    capabilities: filtered,
    errors,
  };
}

/**
 * What decides what gets launched or fetched. Origin records which configs
 * listed the server and a sign-in command is never used to enumerate.
 */
function launchKey(e: ServerEntry): string {
  return JSON.stringify({ ...e, origin: undefined, login: undefined });
}

/** The reused capabilities, when `entry` is exactly the server they came from. */
function reusable(entry: ServerEntry, reuse: BuildOptions["reuse"]): Capability[] | null {
  for (const r of reuse ? [reuse].flat() : []) {
    if (entry.name === r.entry.name && launchKey(entry) === launchKey(r.entry)) return r.capabilities;
  }
  return null;
}

/**
 * The servers a rebuild need not connect to, with the capabilities they had.
 *
 * One qualifies when the previous build reached it, its entry would launch or
 * fetch exactly the same thing, and its grant is in the state that build saw.
 * A server that failed last time is always tried again: that failure is often
 * the reason for the edit.
 */
async function unchangedServers(
  servers: ServerEntry[],
  previous: BuildOptions["previous"],
): Promise<Map<string, Capability[]>> {
  const kept = new Map<string, Capability[]>();
  if (!previous) return kept;
  const before = new Map(previous.servers.map((s) => [s.name, s]));
  const caps = new Map<string, Capability[]>();
  for (const cap of previous.catalog.capabilities) {
    // Skills and plugin assets carry no server, or a plugin's name; what a
    // server entry enumerated is keyed by the entry's name, under these ids.
    if (!cap.server || !["mcp", "prompt", "resource"].some((k) => cap.id.startsWith(`${k}:${cap.server}/`))) continue;
    const list = caps.get(cap.server);
    if (list) list.push(cap);
    else caps.set(cap.server, [cap]);
  }
  const restarted = await readRestarts();
  await Promise.all(
    servers.map(async (entry) => {
      const was = before.get(entry.name);
      if (!was || launchKey(was) !== launchKey(entry)) return;
      if (entry.name in previous.catalog.errors) return;
      // Updated in place since that build: same entry, possibly a new release.
      if ((restarted[entry.name] ?? 0) > previous.catalog.builtAt) return;
      if (entry.transport === "http") {
        const path = authPath(entry.name);
        const now = (await hasAccessToken(path)) ? "granted" : "none";
        if (previous.catalog.sources[`${AUTH}${path}`] !== now) return;
      }
      kept.set(entry.name, caps.get(entry.name) ?? []);
    }),
  );
  return kept;
}

/**
 * Marks a source whose fingerprint is its authorization state rather than its
 * bytes. Two things rule out an mtime on a grant file: the SDK writes discovery
 * and client-registration into it during a *failed* connect, so the file exists
 * well before anyone logs in; and it rewrites the whole file on every silent
 * token refresh, which would re-enumerate every server about once an hour for a
 * change the catalog cannot see.
 */
const AUTH = "auth:";

/**
 * Fingerprints every source. `previous` is the catalog's own record, which lets
 * a content-fingerprinted file whose stat has not moved skip being re-read.
 */
async function fingerprint(
  files: string[],
  cwd: string,
  install: ClaudeInstall,
  previous: Record<string, string> = {},
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    [...new Set(files)].map(async (key) => {
      if (key.startsWith(AUTH)) {
        out[key] = (await hasAccessToken(key.slice(AUTH.length))) ? "granted" : "none";
        return;
      }
      const select = catalogInputs(key, install);
      if (select) {
        out[key] = await contentFingerprint(key, select, cwd, previous[key]);
        return;
      }
      out[key] = await fileFingerprint(key, previous[key]);
    }),
  );
  return out;
}

/**
 * Harness files that are mostly *not* about MCP servers, and the parts of them
 * the catalog actually reads.
 *
 * Claude Code rewrites its state file (~/.claude.json) every few minutes — startup counters,
 * tips, per-project history — and an mtime fingerprint turned each of those
 * writes into a full rebuild that reconnected to every server, with the next
 * search blocked behind it. These two files are fingerprinted by the inputs
 * the importers and the .mcp.json trust check read from them (config/adapters/
 * claude.ts, workspace/trust.ts), so only a change to those invalidates the
 * catalog. Everything else keeps the plain stat fingerprint: its contents are
 * catalog input as a whole.
 *
 * Both paths belong to one Claude Code install, so they are matched against
 * the install the catalog was built for. Checked against a different install
 * the file falls back to its stat, which reads as a change: a rebuild too many,
 * never one too few.
 */
function catalogInputs(
  path: string,
  install: ClaudeInstall,
): ((doc: any, cwd: string) => Promise<unknown>) | undefined {
  if (path === install.claudeJson) return claudeJsonInputs;
  if (path === claudeSettingsPath(install)) return settingsInputs;
  return undefined;
}

/** What loadClaude, mcpjsonApproval and adopt read from the install's .claude.json for `cwd`. */
async function claudeJsonInputs(doc: any, cwd: string): Promise<unknown> {
  const projects = doc?.projects;
  // loadClaude looks the project up by cwd as given, trust.ts by its resolved
  // form and by the main checkout of a linked worktree.
  const keys = [...new Set([cwd, resolve(cwd), await mainCheckout(cwd)])].sort();
  return {
    mcpServers: doc?.mcpServers,
    projects: keys.map((k) => {
      const p = projects?.[k];
      return [
        k,
        p && {
          mcpServers: p.mcpServers,
          hasTrustDialogAccepted: p.hasTrustDialogAccepted,
          enabledMcpjsonServers: p.enabledMcpjsonServers,
          enableAllProjectMcpServers: p.enableAllProjectMcpServers,
        },
      ];
    }),
  };
}

/** The .mcp.json approvals trust.ts reads from the install's settings.json. */
async function settingsInputs(doc: any): Promise<unknown> {
  return {
    enabledMcpjsonServers: doc?.enabledMcpjsonServers,
    enableAllProjectMcpServers: doc?.enableAllProjectMcpServers,
  };
}

/** The last digest computed per file and cwd, so a changed stat is hashed once, not per check. */
const digests = new Map<string, { stat: string; value: string }>();

/**
 * `<mtime>:<size>#<digest of the catalog inputs>`.
 *
 * The stat is kept so an untouched file is never read: an unchanged stat
 * returns the recorded value as is. When it has moved, only the digest is
 * compared (see sameSource). A file that cannot be parsed gets the bare stat,
 * which never equals a digest — so breaking the file, and later fixing it,
 * both read as changes, as they would have before.
 */
async function contentFingerprint(
  path: string,
  select: (doc: any, cwd: string) => Promise<unknown>,
  cwd: string,
  previous: string | undefined,
): Promise<string> {
  let st: string;
  try {
    const s = await stat(path);
    st = `${s.mtimeMs}:${s.size}`;
  } catch {
    return "missing";
  }
  if (previous?.startsWith(`${st}#`)) return previous;
  const memoKey = `${path}\0${cwd}`;
  const memo = digests.get(memoKey);
  if (memo?.stat === st) return memo.value;

  let value = st;
  const text = await readText(path);
  const doc = text === null ? undefined : parseLenient(text);
  if (doc !== undefined) {
    const digest = createHash("sha256")
      .update(canonical(await select(doc, cwd)))
      .digest("hex")
      .slice(0, 16);
    value = `${st}#${digest}`;
  }
  digests.set(memoKey, { stat: st, value });
  return value;
}

/**
 * `<mtime>:<size>#<digest of the bytes>` for a file, the bare stat for a
 * directory (its entries are what changed, and they have their own sources).
 *
 * Tools that sync dotfiles rewrite config files they own on a timer with the
 * same bytes — the fleet daemon does it to the router's config.json and Codex's
 * config.toml about once a minute. With a bare stat, each of those writes
 * rebuilt every running router's catalog and reconnected every server that
 * failed last time, which for a server started through npx leaked a process
 * per rebuild per session. As in contentFingerprint, an unchanged stat is never
 * read, and a moved one compares by digest (see sameSource).
 */
async function fileFingerprint(path: string, previous: string | undefined): Promise<string> {
  let s;
  try {
    s = await stat(path);
  } catch {
    return "missing";
  }
  const st = `${s.mtimeMs}:${s.size}`;
  if (!s.isFile()) return st;
  if (previous?.startsWith(`${st}#`)) return previous;
  const memo = digests.get(path);
  if (memo?.stat === st) return memo.value;
  const text = await readText(path);
  // Unreadable: the bare stat, which never equals a digest, so it reads as a change.
  const value =
    text === null ? st : `${st}#${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
  digests.set(path, { stat: st, value });
  return value;
}

/** readJson's reading of a file (empty is null), but undefined for unparseable. */
function parseLenient(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(stripJsonComments(text));
    } catch {
      return undefined;
    }
  }
}

/** JSON with sorted keys, so a rewrite that only reorders keys is not a change. */
function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
        : v,
    ) ?? "null"
  );
}

/** Whether a recorded fingerprint still holds; content fingerprints compare by digest alone. */
function sameSource(recorded: string, current: string | undefined): boolean {
  if (current === undefined) return false;
  if (recorded === current) return true;
  const a = recorded.indexOf("#");
  const b = current.indexOf("#");
  return a !== -1 && b !== -1 && recorded.slice(a) === current.slice(b);
}

async function hasAccessToken(path: string): Promise<boolean> {
  const text = await readText(path);
  if (!text) return false;
  try {
    return Boolean((JSON.parse(text) as { tokens?: { access_token?: string } }).tokens?.access_token);
  } catch {
    return false;
  }
}

export async function loadCatalog(cwd: string, install?: ClaudeInstall): Promise<Catalog | null> {
  const text = await readText(catalogPath(cwd, install));
  if (!text) return null;
  try {
    const catalog = JSON.parse(text) as Catalog;
    return catalog.version === CATALOG_VERSION && catalog.cwd === cwd ? catalog : null;
  } catch {
    return null;
  }
}

export async function saveCatalog(catalog: Catalog): Promise<void> {
  await ensureDir(cacheDir());
  const path = catalogPath(catalog.cwd);
  await writeText(path, JSON.stringify(catalog));
  await pruneCatalogs(path);
}

/** A catalog untouched this long belongs to a directory nobody works in any more. */
const CATALOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Deletes per-directory catalogs that have not been written in a month.
 *
 * One file accrues per directory the router ever ran in, and nothing removed
 * them — the catalogPath rename alone orphaned every file written before it.
 * A deleted catalog costs only a rebuild, which a month-old one (well past
 * the TTL) needed anyway. Best effort: only `catalog-*.json` is touched, never
 * `keep`, and a failure is ignored, since another router may be pruning too.
 */
export async function pruneCatalogs(
  keep: string,
  now = Date.now(),
  maxAgeMs = CATALOG_MAX_AGE_MS,
): Promise<string[]> {
  const removed: string[] = [];
  try {
    const dir = cacheDir();
    for (const name of await readdir(dir)) {
      if (!/^catalog-.*\.json$/.test(name) || name === basename(keep)) continue;
      const file = join(dir, name);
      try {
        const st = await stat(file);
        if (!st.isFile() || now - st.mtimeMs < maxAgeMs) continue;
        await rm(file, { force: true });
        removed.push(file);
      } catch {
        // Raced with another router's prune; nothing to do.
      }
    }
  } catch {
    // No cache dir yet, or one we cannot list.
  }
  return removed;
}

/**
 * A catalog is stale when it has aged past the TTL or any indexed source file
 * changed. Server tool lists can change without any local file changing, which
 * is what the TTL covers.
 */
export async function isStale(
  catalog: Catalog,
  ttlSec: number,
  /** The install the catalog was built for (default: the active one). */
  install: ClaudeInstall = claudeInstall(),
): Promise<boolean> {
  if (agedOut(catalog, ttlSec)) return true;
  return await sourcesChanged(catalog, install);
}

/** Past the TTL: what the servers list may have changed with no file to show it. */
export function agedOut(catalog: Catalog, ttlSec: number): boolean {
  return Date.now() - catalog.builtAt > ttlSec * 1000;
}

/**
 * True when a source file, a grant or the reindex stamp differs from what the
 * catalog was built from. The half of staleness that is cheap enough to ask
 * every few seconds, and the only half a background watcher should act on:
 * rebuilding on age alone would reconnect an idle session to every server
 * every TTL for nobody.
 */
export async function sourcesChanged(
  catalog: Catalog,
  install: ClaudeInstall = claudeInstall(),
): Promise<boolean> {
  return (await changedSources(catalog, install)) !== null;
}

/**
 * Null when nothing changed, otherwise a value that identifies the state the
 * sources are in now. A watcher whose rebuild failed keeps it, to tell "still
 * the edit I could not use" from "edited again" without rebuilding to find out.
 */
export async function changedSources(
  catalog: Catalog,
  install: ClaudeInstall = claudeInstall(),
): Promise<string | null> {
  // A catalog from before the stamp existed is measured against "no stamp",
  // so the first reindex request reaches it too.
  const recorded: Record<string, string> = {
    [reindexStampPath()]: "missing",
    [restartsPath()]: "missing",
    ...catalog.sources,
  };
  const current = await fingerprint(Object.keys(recorded), catalog.cwd, install, catalog.sources);
  const moved = Object.entries(recorded)
    .filter(([file, fp]) => !sameSource(fp, current[file]))
    .map(([file]) => `${file}=${current[file]}`);
  return moved.length ? moved.sort().join("\n") : null;
}

/**
 * Returns a usable catalog, rebuilding in the background when merely stale.
 *
 * `rebuilding` is that background build (already saving itself to disk). A
 * caller that will want the fresh catalog adopts it instead of building again:
 * `serve` used to run this build, ignore its result, and then rebuild a second
 * time on the first search because the catalog it held was still the stale one.
 * One-shot commands drop it, as before — it finishes if the process lives long
 * enough and leaves a fresh catalog for the next run.
 */
export async function getCatalog(
  resolved: ResolvedConfig,
  opts: { force?: boolean } & BuildOptions = {},
): Promise<{ catalog: Catalog; rebuilding: Promise<Catalog> | null }> {
  if (!opts.force) {
    const cached = await loadCatalog(resolved.cwd);
    if (cached && !(await isStale(cached, resolved.config.cacheTtlSec, resolved.install))) {
      return { catalog: cached, rebuilding: null };
    }
    if (cached) {
      // Serve the stale catalog now, refresh for next time.
      const rebuilding = buildCatalog(resolved).then(async (fresh) => {
        await saveCatalog(fresh);
        return fresh;
      });
      // Nobody may ever await it; its failure must not surface as unhandled.
      rebuilding.catch(() => {});
      return { catalog: cached, rebuilding };
    }
  }
  const fresh = await buildCatalog(resolved, { reuse: opts.reuse, force: opts.force });
  await saveCatalog(fresh);
  return { catalog: fresh, rebuilding: null };
}
