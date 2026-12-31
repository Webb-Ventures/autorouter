import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureDir, exists, readText, writeText } from "../util/fs.ts";
import { homeDir } from "../util/paths.ts";

/**
 * The router's own plugins: ones installed with `autorouter plugin install`
 * from a plugin marketplace, without Claude Code knowing of either.
 *
 *   ~/.autorouter/plugins/
 *     plugins.json                              what is registered and installed
 *     checks.json                               the commits last seen, and when
 *     marketplaces/<marketplace>.json           each marketplace's list, as fetched
 *     installed/<marketplace>/<plugin>/<tree>/  a plugin's files, one folder per version
 *     data/<plugin>-<marketplace>/              its ${CLAUDE_PLUGIN_DATA}
 *
 * plugins.json is an input to the catalog, so a running router rebuilds when it
 * changes. checks.json is kept apart from it for that reason: an update check
 * that finds nothing must not set off a rebuild in every session.
 *
 * This file is the record alone, which the config loader reads on every start.
 * Fetching and installing is workspace/pluginSources.ts.
 */
export type MarketplaceSource =
  | { kind: "git"; url: string; label: string; ref: string | null }
  /** A folder with `.claude-plugin/marketplace.json`, or that file. Read in place. */
  | { kind: "local"; path: string }
  /** A marketplace.json served on its own. */
  | { kind: "url"; url: string };

export type Marketplace = {
  name: string;
  source: MarketplaceSource;
  /** Whether the background check updates the plugins that came from it. */
  autoUpdate: boolean;
  addedAt: string;
};

/** A marketplace entry, which has the fields of a plugin.json and a few more. */
export type PluginEntry = Record<string, unknown> & { name: string };

export type PluginLocation =
  | {
      kind: "git";
      url: string;
      /** Branch or tag followed; null is the default branch. */
      ref: string | null;
      /** A commit the marketplace pinned, which wins over `ref`. */
      sha: string | null;
      /** The plugin's folder in the repository; "" is its root. */
      path: string;
    }
  | { kind: "local"; path: string };

export type PluginRecord = {
  name: string;
  marketplace: string;
  location: PluginLocation;
  /** The folder under installed/ its files are in; null for a local one, read in place. */
  version: string | null;
  /** Its marketplace entry, which adds to plugin.json or stands in for a missing one. */
  entry: PluginEntry;
  /**
   * True when the plugin is the marketplace's own root and lists its skills:
   * `skills/` there holds every plugin's, so only the listed ones are this one's.
   */
  listedSkillsOnly: boolean;
  /** Values for the plugin's `userConfig`. */
  options: Record<string, string>;
  installedAt: string;
  updatedAt: string;
};

export type PluginStore = { version: 1; marketplaces: Marketplace[]; plugins: PluginRecord[] };

export type PluginChecks = {
  marketplaces: Record<string, { checkedAt?: string; commit?: string }>;
  /** By plugin key: the commit its files were last found current at. */
  plugins: Record<string, { commit?: string }>;
};

export function pluginsDir(): string {
  return join(homeDir(), ".autorouter", "plugins");
}

export function pluginStorePath(): string {
  return join(pluginsDir(), "plugins.json");
}

function checksPath(): string {
  return join(pluginsDir(), "checks.json");
}

/** Where the fetched copy of a marketplace's list is kept. */
export function marketplaceListPath(name: string): string {
  return join(pluginsDir(), "marketplaces", `${name}.json`);
}

/** "linear@claude-plugins-official", the same key Claude Code gives a plugin. */
export function pluginKey(plugin: Pick<PluginRecord, "name" | "marketplace">): string {
  return `${plugin.name}@${plugin.marketplace}`;
}

/** The folder holding every installed version of one plugin. */
export function versionsDir(plugin: Pick<PluginRecord, "name" | "marketplace">): string {
  return join(pluginsDir(), "installed", plugin.marketplace, plugin.name);
}

export function pluginRoot(plugin: PluginRecord): string {
  return plugin.location.kind === "local" ? plugin.location.path : join(versionsDir(plugin), plugin.version ?? "");
}

export function pluginDataDir(plugin: Pick<PluginRecord, "name" | "marketplace">): string {
  return join(pluginsDir(), "data", `${plugin.name}-${plugin.marketplace}`);
}

/**
 * Throws on a file that is there but does not parse: a caller about to write
 * it back would otherwise replace every plugin with none.
 */
export async function readPluginStore(): Promise<PluginStore> {
  const text = await readText(pluginStorePath());
  if (!text?.trim()) return { version: 1, marketplaces: [], plugins: [] };
  let data: Partial<PluginStore>;
  try {
    data = JSON.parse(text) as Partial<PluginStore>;
  } catch {
    throw new Error(`${pluginStorePath()} is not valid JSON; fix or remove it.`);
  }
  return {
    version: 1,
    marketplaces: Array.isArray(data.marketplaces) ? data.marketplaces : [],
    plugins: Array.isArray(data.plugins) ? data.plugins : [],
  };
}

export async function writePluginStore(store: PluginStore): Promise<void> {
  const text = `${JSON.stringify(store, null, 2)}\n`;
  const path = pluginStorePath();
  // Unchanged is left alone: rewriting it would rebuild every running catalog.
  if (text === (await readText(path))) return;
  await ensureDir(pluginsDir());
  // Plugin options can hold an API key, so the file is the user's alone.
  if (!(await exists(path))) await writeFile(path, "", { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
  await writeText(path, text);
}

export async function readPluginChecks(): Promise<PluginChecks> {
  try {
    const data = JSON.parse((await readText(checksPath())) ?? "{}") as Partial<PluginChecks>;
    return { marketplaces: data.marketplaces ?? {}, plugins: data.plugins ?? {} };
  } catch {
    return { marketplaces: {}, plugins: {} };
  }
}

export async function writePluginChecks(checks: PluginChecks): Promise<void> {
  await ensureDir(pluginsDir());
  await writeText(checksPath(), `${JSON.stringify(checks, null, 2)}\n`);
}
