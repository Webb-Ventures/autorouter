import { copyFile, readdir, realpath, stat, symlink } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { ensureDir, exists, mapLimit, readText, removePath, writeText } from "../util/fs.ts";
import {
  checkout,
  completeCheckout,
  fetchSubmodules,
  isCommit,
  remoteCommit,
  treeOf,
  type Checkout,
} from "../util/git.ts";
import { absPath, readJson } from "../util/paths.ts";
import { run, which } from "../util/proc.ts";
import {
  marketplaceListPath,
  pluginDataDir,
  pluginKey,
  pluginRoot,
  pluginsDir,
  readPluginChecks,
  readPluginStore,
  versionsDir,
  writePluginChecks,
  writePluginStore,
  type Marketplace,
  type MarketplaceSource,
  type PluginChecks,
  type PluginEntry,
  type PluginLocation,
  type PluginRecord,
  type PluginStore,
} from "./pluginStore.ts";
import { installFolder, withLock } from "./skillSources.ts";

/**
 * Adding plugin marketplaces and installing plugins from them into the
 * router's own store (workspace/pluginStore.ts).
 *
 * The formats are Claude Code's, so any marketplace made for it works here:
 * https://code.claude.com/docs/en/plugin-marketplaces. A plugin is fetched from
 * wherever its entry points and copied to a folder named after its git tree
 * hash. A new version is a new folder, which is what makes a running session
 * start the new version's servers and leaves the old one's files in place
 * until they have stopped.
 */
export type MarketplaceList = {
  name: string;
  description?: string;
  plugins: PluginEntry[];
  /** Bare source names ("formatter") are folders under this one. */
  pluginRoot: string;
  /** Old plugin name to new, or to null for one taken down. */
  renames: Record<string, string | null>;
};

export type PluginStatus =
  | "installed"
  | "updated"
  /** Already at the latest. */
  | "current"
  /** Check mode: there is a newer version. */
  | "behind"
  /** No longer in its marketplace; the copy here stays. */
  | "gone"
  | "failed";

export type PluginReport = {
  key: string;
  status: PluginStatus;
  /** Why it failed, or where a plugin that is gone went. */
  detail?: string;
  /** Things that work differently than the user may expect. */
  notes: string[];
  /** Set when it was installed because another plugin depends on it. */
  requiredBy?: string;
};

export type MarketplaceReport = { name: string; error?: string; plugins: PluginReport[] };

const MANIFEST = ".claude-plugin/marketplace.json";

/** Both kinds of name become folder names, so nothing that could leave the folder passes. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const validName = (name: unknown): name is string =>
  typeof name === "string" && NAME.test(name) && !name.includes("..");

// ── marketplace sources ────────────────────────────────────────────────────

/** A URL as shown to the user: no scheme, no `.git`, and never a token written into it. */
function urlLabel(url: string): string {
  return url.replace(/^[a-z]+:\/\/(?:[^/@]*@)?/, "").replace(/\.git$/, "");
}

const githubUrl = (repo: string) => `https://github.com/${repo}.git`;

/**
 * Reads what `plugin marketplace add` was given, as `claude plugin marketplace
 * add` does: `owner/repo` (with `@ref` or `#ref`), a git URL, a folder or a
 * marketplace.json, or the URL of one.
 */
export async function parseMarketplaceSource(input: string, cwd = process.cwd()): Promise<MarketplaceSource> {
  const text = input.trim();
  const local = async (): Promise<MarketplaceSource | null> => {
    const path = absPath(text, cwd);
    return (await exists(path)) ? { kind: "local", path: await realpath(path) } : null;
  };
  if (/^(~|\.{1,2})?\//.test(text) || /^(~|\.{1,2})$/.test(text)) {
    const found = await local();
    if (!found) throw new Error(`${absPath(text, cwd)} does not exist.`);
    return found;
  }

  const hash = text.lastIndexOf("#");
  const base = hash > 0 ? text.slice(0, hash) : text;
  const ref = hash > 0 ? text.slice(hash + 1) || null : null;
  const git = (url: string, at: string | null = ref): MarketplaceSource => ({ kind: "git", url, label: urlLabel(url), ref: at });

  const github = /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/tree\/(.+?))?\/?$/.exec(base);
  if (github) return { kind: "git", url: githubUrl(github[1]!), label: github[1]!, ref: ref ?? github[2] ?? null };
  if (/^(ssh|git|file):\/\//.test(base) || /^[\w.-]+@[\w.-]+:/.test(base)) return git(base);
  if (/^https?:\/\//.test(base)) {
    return /\.git$|\/_git\//.test(base) || /^https?:\/\/(?:[^/@]*@)?gitlab\.com\//.test(base)
      ? git(base)
      : { kind: "url", url: text };
  }

  const short = /^(?:github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:@(.+))?$/.exec(base);
  if (short) return { kind: "git", url: githubUrl(short[1]!), label: short[1]!, ref: ref ?? short[2] ?? null };
  const found = await local();
  if (found) return found;
  throw new Error(`"${input}" is not a marketplace: give owner/repo, a git URL, a folder, or the URL of a marketplace.json.`);
}

export function sourceLabel(source: MarketplaceSource): string {
  if (source.kind === "local") return source.path;
  if (source.kind === "url") return urlLabel(source.url);
  return `${source.label}${source.ref ? `#${source.ref}` : ""}`;
}

const sameSource = (a: MarketplaceSource, b: MarketplaceSource) =>
  a.kind === "git" && b.kind === "git"
    ? a.url === b.url && a.ref === b.ref
    : a.kind === "local" && b.kind === "local"
      ? a.path === b.path
      : a.kind === "url" && b.kind === "url" && a.url === b.url;

/** The folder a local marketplace's relative sources start from, and its list. */
async function localMarketplace(path: string): Promise<{ root: string; file: string }> {
  if (!(await stat(path)).isDirectory()) {
    const dir = dirname(path);
    return { root: basename(dir) === ".claude-plugin" ? dirname(dir) : dir, file: path };
  }
  return { root: path, file: join(path, MANIFEST) };
}

function parseList(text: string, from: string): MarketplaceList {
  let data: Record<string, any>;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${from} is not valid JSON.`);
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.plugins)) {
    throw new Error(`${from} is not a plugin marketplace: it has no "plugins" list.`);
  }
  if (!validName(data.name)) {
    throw new Error(`${from} has no usable "name": letters, digits, ".", "_" and "-" only.`);
  }
  const description = data.description ?? data.metadata?.description;
  return {
    name: data.name,
    ...(typeof description === "string" ? { description } : {}),
    plugins: data.plugins.filter((p: unknown) => validName((p as PluginEntry | null)?.name)),
    pluginRoot: typeof data.metadata?.pluginRoot === "string" ? data.metadata.pluginRoot : "",
    renames: data.renames && typeof data.renames === "object" ? data.renames : {},
  };
}

/** The list of a marketplace as last fetched; a local one is read where it is. */
export async function readMarketplace(marketplace: Marketplace): Promise<MarketplaceList> {
  const { source, name } = marketplace;
  const file = source.kind === "local" ? (await localMarketplace(source.path)).file : marketplaceListPath(name);
  const text = await readText(file);
  if (text === null) {
    throw new Error(
      source.kind === "local"
        ? `${file} is gone.`
        : `the list of ${name} is missing; run: autorouter plugin marketplace update ${name}`,
    );
  }
  return parseList(text, file);
}

// ── one operation's fetches ────────────────────────────────────────────────

/** Remote lookups and checkouts shared by everything one command touches. */
class Fetches {
  private remotes = new Map<string, Promise<string>>();
  private checkouts = new Map<string, Promise<Checkout>>();

  remote(url: string, ref: string | null): Promise<string> {
    return memo(this.remotes, `${url}#${ref ?? ""}`, () => remoteCommit(url, ref));
  }

  checkout(url: string, ref: string | null, path: string): Promise<Checkout> {
    return memo(this.checkouts, `${url}#${ref ?? ""}#${path}`, () => checkout(url, ref, path || undefined));
  }

  async close(): Promise<void> {
    for (const pending of this.checkouts.values()) await pending.then((co) => removePath(co.dir)).catch(() => {});
  }
}

function memo<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let value = map.get(key);
  if (!value) map.set(key, (value = make()));
  return value;
}

type Context = { store: PluginStore; checks: PluginChecks; fetches: Fetches };

/**
 * Runs `fn` as the store's only writer and saves what it changed, also when it
 * throws half way: what is on disk by then is what the record has to say.
 */
async function withStore<T>(wait: boolean, fn: (ctx: Context) => Promise<T>): Promise<T | null> {
  return await withLock(pluginsDir(), wait, async () => {
    const ctx: Context = { store: await readPluginStore(), checks: await readPluginChecks(), fetches: new Fetches() };
    try {
      return await fn(ctx);
    } finally {
      await ctx.fetches.close();
      await writePluginStore(ctx.store);
      await writePluginChecks(ctx.checks);
    }
  });
}

/** Gets the marketplace's current list. `known` is the commit already here. */
async function fetchList(
  source: MarketplaceSource,
  fetches: Fetches,
  known?: string,
): Promise<{ text: string; commit?: string } | null> {
  if (source.kind === "local") {
    const { file } = await localMarketplace(source.path);
    const text = await readText(file);
    if (text === null) throw new Error(`${source.path} is not a plugin marketplace: there is no ${MANIFEST} in it.`);
    return { text };
  }
  if (source.kind === "url") {
    const response = await fetch(source.url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${urlLabel(source.url)} answered ${response.status}`);
    return { text: await response.text() };
  }
  const commit = await fetches.remote(source.url, source.ref);
  if (commit === known) return null;
  const co = await fetches.checkout(source.url, source.ref, ".claude-plugin");
  const text = await readText(join(co.dir, MANIFEST));
  if (text === null) throw new Error(`${source.label} is not a plugin marketplace: there is no ${MANIFEST} in it.`);
  return { text, commit: co.commit };
}

/** Brings a registered marketplace's list up to date and returns it. */
async function refresh(marketplace: Marketplace, ctx: Context): Promise<MarketplaceList> {
  const { name, source } = marketplace;
  const file = marketplaceListPath(name);
  const have = await exists(file);
  const known = have ? ctx.checks.marketplaces[name]?.commit : undefined;
  const fetched = await fetchList(source, ctx.fetches, known);
  if (fetched && source.kind !== "local") {
    // Read before it replaces the good copy.
    parseList(fetched.text, sourceLabel(source));
    await ensureDir(dirname(file));
    await writeText(file, fetched.text);
  }
  ctx.checks.marketplaces[name] = {
    checkedAt: new Date().toISOString(),
    ...(fetched?.commit ?? known ? { commit: fetched?.commit ?? known } : {}),
  };
  return await readMarketplace(marketplace);
}

// ── marketplaces ───────────────────────────────────────────────────────────

export async function addMarketplace(
  source: MarketplaceSource,
  opts: { autoUpdate?: boolean } = {},
): Promise<{ marketplace: Marketplace; list: MarketplaceList; added: boolean }> {
  return (await withStore(true, (ctx) => register(source, opts, ctx)))!;
}

async function register(
  source: MarketplaceSource,
  opts: { autoUpdate?: boolean },
  ctx: Context,
): Promise<{ marketplace: Marketplace; list: MarketplaceList; added: boolean }> {
  const known = ctx.store.marketplaces.find((m) => sameSource(m.source, source));
  if (known) {
    if (opts.autoUpdate !== undefined) known.autoUpdate = opts.autoUpdate;
    return { marketplace: known, list: await refresh(known, ctx), added: false };
  }
  const fetched = (await fetchList(source, ctx.fetches))!;
  const list = parseList(fetched.text, sourceLabel(source));
  const clash = ctx.store.marketplaces.find((m) => m.name === list.name);
  if (clash) {
    throw new Error(
      `A marketplace named ${list.name} is already added, from ${sourceLabel(clash.source)}. ` +
        `Remove it first: autorouter plugin marketplace remove ${list.name}`,
    );
  }
  const marketplace: Marketplace = {
    name: list.name,
    source,
    autoUpdate: opts.autoUpdate ?? true,
    addedAt: new Date().toISOString(),
  };
  ctx.store.marketplaces.push(marketplace);
  if (source.kind !== "local") {
    await ensureDir(dirname(marketplaceListPath(list.name)));
    await writeText(marketplaceListPath(list.name), fetched.text);
  }
  ctx.checks.marketplaces[list.name] = {
    checkedAt: marketplace.addedAt,
    ...(fetched.commit ? { commit: fetched.commit } : {}),
  };
  return { marketplace, list, added: true };
}

/** Removes a marketplace and, as Claude Code does, every plugin installed from it. */
export async function removeMarketplace(name: string): Promise<{ plugins: string[] }> {
  return (await withStore(true, async (ctx) => {
    if (!ctx.store.marketplaces.some((m) => m.name === name)) throw unknownMarketplace(name, ctx.store);
    const plugins = ctx.store.plugins.filter((p) => p.marketplace === name);
    for (const plugin of plugins) await uninstall(plugin, ctx, false);
    ctx.store.marketplaces = ctx.store.marketplaces.filter((m) => m.name !== name);
    delete ctx.checks.marketplaces[name];
    await removePath(marketplaceListPath(name));
    await removePath(join(pluginsDir(), "installed", name));
    return { plugins: plugins.map((p) => p.name) };
  }))!;
}

/** Fetches the lists again, and nothing else. */
export async function refreshMarketplaces(names: string[] = []): Promise<{ name: string; plugins?: number; error?: string }[]> {
  return (await withStore(true, async (ctx) => {
    const chosen = names.length
      ? names.map((name) => {
          const found = ctx.store.marketplaces.find((m) => m.name === name);
          if (!found) throw unknownMarketplace(name, ctx.store);
          return found;
        })
      : ctx.store.marketplaces;
    return await mapLimit(chosen, 4, async (m) => {
      try {
        return { name: m.name, plugins: (await refresh(m, ctx)).plugins.length };
      } catch (err) {
        return { name: m.name, error: message(err) };
      }
    });
  }))!;
}

const OFFICIAL = { name: "claude-plugins-official", repo: "anthropics/claude-plugins-official" };

function unknownMarketplace(name: string, store: PluginStore): Error {
  const added = store.marketplaces.map((m) => m.name);
  return new Error(
    `No marketplace named ${name} is added${added.length ? ` (added: ${added.join(", ")})` : ""}. ` +
      `Add it: autorouter plugin marketplace add ${name === OFFICIAL.name ? OFFICIAL.repo : "<owner/repo>"}`,
  );
}

// ── plugins ────────────────────────────────────────────────────────────────

/** "./plugins/x/" as a path from the root, "" for the root itself; null when it leaves it. */
function inside(path: string): string | null {
  const parts = path.split("/").filter((p) => p && p !== ".");
  return path.startsWith("/") || path.includes("\\") || parts.includes("..") ? null : parts.join("/");
}

/** Where an entry's files are, or an error saying why the router cannot fetch them. */
async function locate(entry: PluginEntry, marketplace: Marketplace, list: MarketplaceList): Promise<PluginLocation> {
  const from = marketplace.source;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);

  if (typeof entry.source === "string") {
    const bare = !/^\.{1,2}(\/|$)/.test(entry.source);
    const path = inside(bare && list.pluginRoot ? `${list.pluginRoot}/${entry.source}` : entry.source);
    if (path === null) throw new Error(`its source ${entry.source} is outside the marketplace`);
    if (from.kind === "url") {
      throw new Error(
        `its source is a folder beside the marketplace, which was added as a single file; add the marketplace's repository instead`,
      );
    }
    if (from.kind === "local") return { kind: "local", path: join((await localMarketplace(from.path)).root, path) };
    return { kind: "git", url: from.url, ref: from.ref, sha: null, path };
  }

  const source = (entry.source ?? {}) as Record<string, unknown>;
  const kind = text(source.source);
  const where = text(kind === "github" ? source.repo : source.url);
  if ((kind === "github" || kind === "url" || kind === "git-subdir") && where) {
    const path = inside(text(source.path) ?? "");
    if (path === null) throw new Error(`its path ${source.path} is outside the repository`);
    // A url starting with "-" would reach git as an option.
    if (where.startsWith("-") || text(source.ref)?.startsWith("-")) throw new Error("its source is not a repository");
    const sha = text(source.sha);
    return {
      kind: "git",
      url: /^[\w.-]+\/[\w.-]+$/.test(where) ? githubUrl(where.replace(/\.git$/, "")) : where,
      ref: text(source.ref) ?? (isCommit(sha) ? null : sha),
      sha: isCommit(sha) ? sha : null,
      path,
    };
  }
  throw new Error(
    kind
      ? `it comes from ${/^[aeiou]/.test(kind) ? "an" : "a"} "${kind}" source, which the router cannot fetch; ` +
          "install it in Claude Code, whose plugins the router also reads"
      : "its marketplace entry names no source",
  );
}

/** The folder of a fetched plugin, checked to really be in the checkout. */
async function pluginFolder(co: Checkout, path: string): Promise<string> {
  const dir = join(co.dir, path);
  const real = await realpath(dir).catch(() => null);
  const root = await realpath(co.dir);
  if (!real || !(await stat(real)).isDirectory() || (real !== root && !real.startsWith(root + sep))) {
    throw new Error(`${path} is not a folder in the repository`);
  }
  return real;
}

/** Whether a link under `dir` leads nowhere: to a file a partial checkout left out, usually. */
async function hasBrokenLink(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink() ? !(await exists(path)) : entry.isDirectory() && (await hasBrokenLink(path))) return true;
  }
  return false;
}

/**
 * Copies a plugin out of its checkout. A link to somewhere inside the plugin
 * stays a link (`node_modules/.bin` depends on that); one to a file elsewhere in
 * the repository, which marketplaces use to share files, becomes a copy; one
 * leading out of the repository is dropped.
 */
async function copyPlugin(from: string, to: string, repo: string): Promise<void> {
  const plugin = await realpath(from);
  const within = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);
  const walk = async (dir: string, dest: string, parents: string[]) => {
    await ensureDir(dest);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const src = join(dir, entry.name);
      const out = join(dest, entry.name);
      const real = await realpath(src).catch(() => null);
      if (!real || !within(real, repo)) continue;
      if (entry.isSymbolicLink() && within(dir, plugin) && within(real, plugin)) {
        await symlink(relative(dir, real) || ".", out);
        continue;
      }
      const info = await stat(real);
      // A link to a folder being copied already would never end.
      if (info.isDirectory() && !parents.includes(real)) await walk(real, out, [...parents, real]);
      else if (info.isFile()) await copyFile(real, out);
    }
  };
  await walk(plugin, to, [plugin]);
}

/**
 * Installs the plugin's Node packages, as Claude Code does for one that ships a
 * lockfile. Package scripts stay off. A failure is a note, not an error: the
 * plugin's skills work without them, and the server check will say the rest.
 */
async function installPackages(dir: string): Promise<string | null> {
  const has = (file: string) => exists(join(dir, file));
  if (!(await has("package.json")) || (await has("node_modules"))) return null;
  const [command, ...args] =
    (await has("package-lock.json")) || (await has("npm-shrinkwrap.json"))
      ? ["npm", "ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"]
      : (await has("bun.lock")) || (await has("bun.lockb"))
        ? ["bun", "install", "--frozen-lockfile", "--ignore-scripts", "--production"]
        : [];
  if (!command) return null;
  if (!which(command)) return `its packages were not installed: ${command} is not on this machine`;
  try {
    const result = await run(command, args, { cwd: dir, timeoutMs: 300_000 });
    if (result.code === 0) return null;
    const why = (result.stderr || result.stdout).trim().split("\n").filter(Boolean).slice(0, 2).join(" ");
    return `its packages were not installed: ${why || `${command} exited with ${result.code}`}`;
  } catch (err) {
    return `its packages were not installed: ${message(err)}`;
  }
}

/** Keeps the version in use and the one before it, which open sessions may still be running. */
async function prune(record: PluginRecord, previous: string | null): Promise<void> {
  const dir = versionsDir(record);
  for (const name of await readdir(dir).catch(() => [])) {
    if (name !== record.version && name !== previous && name !== ".staging") await removePath(join(dir, name));
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Makes one plugin match its marketplace entry, fetching only when the commit
 * it follows moved. `record` is null for one not installed yet.
 */
async function sync(
  record: PluginRecord | null,
  entry: PluginEntry,
  marketplace: Marketplace,
  list: MarketplaceList,
  ctx: Context,
  opts: { force?: boolean; check?: boolean } = {},
): Promise<{ record: PluginRecord; report: PluginReport }> {
  const key = `${entry.name}@${marketplace.name}`;
  const location = await locate(entry, marketplace, list);
  const now = new Date().toISOString();
  const next: PluginRecord = {
    name: entry.name,
    marketplace: marketplace.name,
    location,
    version: null,
    entry,
    listedSkillsOnly:
      typeof entry.source === "string" && inside(entry.source) === "" && !list.pluginRoot && entry.skills != null,
    options: record?.options ?? {},
    installedAt: record?.installedAt ?? now,
    updatedAt: record?.updatedAt ?? now,
  };
  const report: PluginReport = { key, status: "current", notes: [] };
  const describes = (r: PluginRecord) => [r.location, r.version, r.entry, r.listedSkillsOnly];
  /** Decides between installed, updated and current by what would be recorded. */
  const settle = () => {
    if (!record) report.status = "installed";
    else if (!sameJson(describes(record), describes(next))) report.status = "updated";
    if (report.status === "updated") next.updatedAt = now;
    return { record: next, report };
  };

  if (location.kind === "local") {
    if (!(await stat(location.path).catch(() => null))?.isDirectory()) throw new Error(`${location.path} is not a folder`);
    return settle();
  }

  const latest = location.sha ?? (await ctx.fetches.remote(location.url, location.ref));
  const present = record?.version ? await exists(pluginRoot(record)) : false;
  const moved = !record || !sameJson(record.location, location) || ctx.checks.plugins[key]?.commit !== latest;
  if (record && present && !moved && !opts.force) {
    next.version = record.version;
    return settle();
  }

  const co = await ctx.fetches.checkout(location.url, location.sha ?? location.ref, location.path);
  next.version = (await treeOf(co.dir, location.path)).slice(0, 12);
  const dest = pluginRoot(next);
  if (opts.check) {
    if (record && (!present || record.version !== next.version)) report.status = "behind";
    return { record: record ?? next, report };
  }
  if (opts.force || !(await exists(dest))) {
    await fetchSubmodules(co.dir, location.path).catch((err) =>
      report.notes.push(`its submodules were not fetched: ${message(err)}`),
    );
    const folder = await pluginFolder(co, location.path);
    await installFolder(folder, dest, async (from, to) => {
      if (location.path && (await hasBrokenLink(from))) await completeCheckout(co.dir);
      await copyPlugin(from, to, await realpath(co.dir));
      const problem = await installPackages(to);
      if (problem) report.notes.push(problem);
    });
  }
  ctx.checks.plugins[key] = { commit: co.commit };
  await prune(next, record?.version ?? null);
  return settle();
}

function put(store: PluginStore, record: PluginRecord): void {
  const at = store.plugins.findIndex((p) => pluginKey(p) === pluginKey(record));
  if (at < 0) store.plugins.push(record);
  else store.plugins[at] = record;
}

export function findEntry(list: MarketplaceList, name: string): PluginEntry | null {
  return list.plugins.find((p) => p.name === name) ?? null;
}

/** "plugin", or "plugin@marketplace". */
function parseSpec(spec: string): { name: string; marketplace: string | null } {
  const at = spec.indexOf("@");
  return at > 0 ? { name: spec.slice(0, at), marketplace: spec.slice(at + 1) || null } : { name: spec, marketplace: null };
}

/** The marketplace entry a name on the command line means. */
async function resolveSpec(
  spec: string,
  ctx: Context,
  only: string | null,
): Promise<{ entry: PluginEntry; marketplace: Marketplace; list: MarketplaceList }> {
  const { name, marketplace: named } = parseSpec(spec);
  const from = named ?? only;
  const { marketplaces } = ctx.store;
  const chosen = from ? marketplaces.filter((m) => m.name === from) : marketplaces;
  if (!chosen.length) {
    if (from) throw unknownMarketplace(from, ctx.store);
    throw new Error(`No marketplace is added yet. Add one: autorouter plugin marketplace add ${OFFICIAL.repo}`);
  }
  const lists: { marketplace: Marketplace; list: MarketplaceList }[] = [];
  const problems: string[] = [];
  for (const marketplace of chosen) {
    // Fetched afresh: a plugin published since the last look is installable.
    // Offline, or with the repository down, the copy here still serves.
    try {
      lists.push({ marketplace, list: await refresh(marketplace, ctx).catch(() => readMarketplace(marketplace)) });
    } catch (err) {
      problems.push(`${marketplace.name}: ${message(err)}`);
    }
  }
  const hits = lists.flatMap(({ marketplace, list }) => {
    const entry = findEntry(list, name) ?? findEntry(list, list.renames[name] ?? "");
    return entry ? [{ entry, marketplace, list }] : [];
  });
  if (hits.length > 1) {
    throw new Error(`${name} is in several marketplaces; pick one: ${hits.map((h) => `${name}@${h.marketplace.name}`).join(", ")}`);
  }
  if (hits[0]) return hits[0];
  const near = lists
    .flatMap(({ marketplace, list }) => list.plugins.map((p) => `${p.name}@${marketplace.name}`))
    .filter((key) => key.toLowerCase().includes(name.toLowerCase()))
    .slice(0, 5);
  throw new Error(
    [
      `there is no plugin named ${name} in ${chosen.map((m) => m.name).join(", ")}`,
      near.length ? `did you mean ${near.join(", ")}?` : null,
      ...problems,
    ]
      .filter(Boolean)
      .join("; "),
  );
}

/** The plugins a plugin says it needs, from its entry and its own manifest. */
async function dependenciesOf(record: PluginRecord): Promise<{ name: string; marketplace: string | null }[]> {
  const own = await readJson<Record<string, unknown>>(join(pluginRoot(record), ".claude-plugin", "plugin.json"));
  return [record.entry.dependencies, own?.dependencies].flatMap((list) =>
    (Array.isArray(list) ? list : []).flatMap((d) => {
      if (typeof d === "string") return [parseSpec(d)];
      return typeof d?.name === "string" ? [{ name: d.name, marketplace: d.marketplace ?? null }] : [];
    }),
  );
}

/**
 * Installs plugins by name (`plugin` or `plugin@marketplace`), with the ones
 * they depend on from the same marketplace. One already installed is brought up
 * to date. `from` is added as a marketplace first and searched alone.
 */
export async function installPlugins(
  specs: string[],
  opts: { from?: MarketplaceSource; options?: Record<string, string>; force?: boolean; autoUpdate?: boolean } = {},
): Promise<PluginReport[]> {
  return (await withStore(true, async (ctx) => {
    const only = opts.from ? (await register(opts.from, { autoUpdate: opts.autoUpdate }, ctx)).marketplace.name : null;
    const reports: PluginReport[] = [];
    const queue = specs.map((spec) => ({ spec, requiredBy: undefined as string | undefined }));
    const seen = new Set<string>();
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { spec, requiredBy } = next;
      try {
        const { entry, marketplace, list } = await resolveSpec(spec, ctx, only);
        const key = `${entry.name}@${marketplace.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const other = ctx.store.plugins.find((p) => p.name === entry.name && p.marketplace !== marketplace.name);
        if (other) {
          throw new Error(
            `a plugin named ${entry.name} is already installed from ${other.marketplace}, and both would use the same names; ` +
              `remove that one first: autorouter plugin remove ${pluginKey(other)}`,
          );
        }
        const have = ctx.store.plugins.find((p) => pluginKey(p) === key) ?? null;
        const { record, report } = await sync(have, entry, marketplace, list, ctx, { force: opts.force });
        // Options belong to the plugins named, not to what they depend on.
        if (!requiredBy && opts.options) record.options = { ...record.options, ...opts.options };
        await ensureDir(pluginDataDir(record));
        put(ctx.store, record);
        reports.push({ ...report, ...(requiredBy ? { requiredBy } : {}) });
        for (const needs of await dependenciesOf(record)) {
          if (!needs.marketplace || needs.marketplace === marketplace.name) {
            queue.push({ spec: `${needs.name}@${marketplace.name}`, requiredBy: entry.name });
          } else if (!ctx.store.plugins.some((p) => p.name === needs.name && p.marketplace === needs.marketplace)) {
            report.notes.push(
              `it depends on ${needs.name} from another marketplace; install it: autorouter plugin install ${needs.name}@${needs.marketplace}`,
            );
          }
        }
      } catch (err) {
        reports.push({ key: spec, status: "failed", detail: message(err), notes: [], ...(requiredBy ? { requiredBy } : {}) });
      }
    }
    return reports;
  }))!;
}

/** The installed plugins a name on the command line means. */
function installed(spec: string, store: PluginStore): PluginRecord[] {
  const { name, marketplace } = parseSpec(spec);
  return store.plugins.filter((p) => p.name === name && (!marketplace || p.marketplace === marketplace));
}

/**
 * Refreshes the marketplaces and brings their installed plugins up to date.
 *
 * `dueMs` is the background check: only marketplaces with auto-update on, last
 * looked at that long ago, and it gives up at once (null) when another process
 * holds the store. `check` reports what is behind and changes nothing.
 */
export async function updatePlugins(
  opts: { names?: string[]; check?: boolean; force?: boolean; dueMs?: number } = {},
): Promise<MarketplaceReport[] | null> {
  const due = (store: PluginStore, checks: PluginChecks) => {
    const now = Date.now();
    return store.marketplaces.filter((m) => {
      if (opts.dueMs === undefined) return true;
      const at = checks.marketplaces[m.name]?.checkedAt;
      return m.autoUpdate && (!at || now - Date.parse(at) >= opts.dueMs);
    });
  };
  // Asked first without the lock, which is a file every session would create.
  if (!due(await readPluginStore(), await readPluginChecks()).length) return [];

  return await withStore(opts.dueMs === undefined, async (ctx) => {
    const wanted = opts.names?.length
      ? new Set(
          opts.names.flatMap((name) => {
            const found = installed(name, ctx.store);
            if (!found.length) throw new Error(`No plugin named ${name} is installed. See: autorouter plugin list`);
            return found.map(pluginKey);
          }),
        )
      : null;
    const reports: MarketplaceReport[] = [];
    for (const marketplace of due(ctx.store, ctx.checks)) {
      const plugins = ctx.store.plugins.filter(
        (p) => p.marketplace === marketplace.name && (!wanted || wanted.has(pluginKey(p))),
      );
      if (wanted && !plugins.length) continue;
      let list: MarketplaceList;
      try {
        list = await refresh(marketplace, ctx);
      } catch (err) {
        // Counted as a look, or every session would ask a dead host each minute.
        ctx.checks.marketplaces[marketplace.name] = {
          ...ctx.checks.marketplaces[marketplace.name],
          checkedAt: new Date().toISOString(),
        };
        reports.push({ name: marketplace.name, error: message(err), plugins: [] });
        continue;
      }
      const results = await mapLimit(plugins, 4, async (plugin): Promise<PluginReport> => {
        const key = pluginKey(plugin);
        const entry = findEntry(list, plugin.name);
        if (!entry) {
          const to = list.renames[plugin.name];
          return {
            key,
            status: "gone",
            notes: [],
            ...(to ? { detail: `it is now called ${to}: autorouter plugin install ${to}@${marketplace.name}` } : {}),
          };
        }
        try {
          const { record, report } = await sync(plugin, entry, marketplace, list, ctx, opts);
          if (opts.check) return report.status === "updated" ? { ...report, status: "behind" } : report;
          put(ctx.store, record);
          return report;
        } catch (err) {
          return { key, status: "failed", detail: message(err), notes: [] };
        }
      });
      reports.push({ name: marketplace.name, plugins: results });
    }
    return reports;
  });
}

async function uninstall(record: PluginRecord, ctx: Context, keepData: boolean): Promise<void> {
  const key = pluginKey(record);
  ctx.store.plugins = ctx.store.plugins.filter((p) => pluginKey(p) !== key);
  delete ctx.checks.plugins[key];
  await removePath(versionsDir(record));
  if (!keepData) await removePath(pluginDataDir(record));
}

/** Removes installed plugins and, unless told to keep it, the data they saved. */
export async function removePlugins(
  specs: string[],
  opts: { keepData?: boolean } = {},
): Promise<{ removed: string[]; missing: string[] }> {
  return (await withStore(true, async (ctx) => {
    const removed: string[] = [];
    const missing: string[] = [];
    for (const spec of specs) {
      const found = installed(spec, ctx.store);
      if (!found.length) missing.push(spec);
      for (const record of found) {
        await uninstall(record, ctx, Boolean(opts.keepData));
        removed.push(pluginKey(record));
      }
    }
    return { removed, missing };
  }))!;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
