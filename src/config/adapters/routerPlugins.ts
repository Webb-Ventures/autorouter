import { stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { ServerEntry } from "../types.ts";
import { listFiles } from "../../util/fs.ts";
import { readJson } from "../../util/paths.ts";
import { pluginDataDir, pluginKey, pluginRoot, pluginStorePath, readPluginStore } from "../../workspace/pluginStore.ts";
import { rel, shapes } from "./pluginContents.ts";
import type { InstalledPlugin } from "./plugins.ts";
import { normalizeServer, type RawServer } from "./shared.ts";

/**
 * Reads the plugins installed with `autorouter plugin install`
 * (workspace/pluginStore.ts) the way Claude Code would load them.
 *
 * No harness is behind these, so whatever is missed here is simply missing:
 * unlike the importer for Claude Code's own plugins, this follows every place a
 * plugin may declare a component in, its marketplace entry included. See
 * https://code.claude.com/docs/en/plugins-reference.
 */
export type RouterPlugin = InstalledPlugin & {
  /** `${CLAUDE_PLUGIN_DATA}`. */
  data: string;
  /** What the plugin declares: plugin.json, or its marketplace entry without one. */
  manifest: Record<string, unknown>;
  /** The marketplace entry, when it adds to a plugin.json. */
  extra: Record<string, unknown>;
  listedSkillsOnly: boolean;
  options: Record<string, string>;
};

export function isRouterPlugin(plugin: InstalledPlugin): plugin is RouterPlugin {
  return "manifest" in plugin;
}

export type UserOption = {
  type?: string;
  title?: string;
  description?: string;
  default?: unknown;
  required?: boolean;
  sensitive?: boolean;
};

export const ROUTER_PLUGINS_ORIGIN = "router-plugins";

/** Never throws: a broken store must not take the router down, and the CLI reports it. */
export async function listRouterPlugins(): Promise<RouterPlugin[]> {
  const store = await readPluginStore().catch(() => null);
  return await Promise.all(
    (store?.plugins ?? []).map(async (record) => {
      const root = pluginRoot(record);
      const own = await readJson<Record<string, unknown>>(join(root, ".claude-plugin", "plugin.json"));
      const entryDefines = !own || record.entry.strict === false;
      return {
        key: pluginKey(record),
        name: record.name,
        root,
        data: pluginDataDir(record),
        manifest: entryDefines ? record.entry : own,
        extra: entryDefines ? {} : record.entry,
        listedSkillsOnly: record.listedSkillsOnly,
        options: record.options ?? {},
      };
    }),
  );
}

/**
 * Files whose change means the plugins above changed. An installed plugin's
 * folder is named after its contents, so the store covers it; one read in place
 * from a local marketplace is watched itself.
 */
export async function routerPluginSources(): Promise<string[]> {
  const out = [pluginStorePath()];
  const store = await readPluginStore().catch(() => null);
  for (const { location } of store?.plugins ?? []) {
    if (location.kind !== "local") continue;
    for (const part of [join(".claude-plugin", "plugin.json"), ".mcp.json", "skills", "commands", "agents"]) {
      out.push(join(location.path, part));
    }
  }
  return out;
}

/** The options a plugin asks for, by name. */
export function userConfig(plugin: Pick<RouterPlugin, "manifest">): Record<string, UserOption> {
  const declared = plugin.manifest.userConfig;
  return declared && typeof declared === "object" && !Array.isArray(declared)
    ? (declared as Record<string, UserOption>)
    : {};
}

/** Required options with neither a value nor a default. */
export function missingOptions(plugin: RouterPlugin): string[] {
  return Object.entries(userConfig(plugin))
    .filter(([key, option]) => option?.required && optionValue(plugin, key) === undefined)
    .map(([key]) => key);
}

function optionValue(plugin: RouterPlugin, key: string): string | undefined {
  const set = plugin.options[key];
  if (set !== undefined) return set;
  const fallback = userConfig(plugin)[key]?.default;
  if (fallback === undefined || fallback === null) return undefined;
  return typeof fallback === "object" ? JSON.stringify(fallback) : String(fallback);
}

/** Fills in the plugin's folders and options; an option with no value stays as written. */
function fill(text: string, plugin: RouterPlugin, opts: { sensitive: boolean }): string {
  const declared = userConfig(plugin);
  return text
    .replace(/\$\{CLAUDE_PLUGIN_(ROOT|DATA)\}|\$CLAUDE_PLUGIN_(ROOT|DATA)\b/g, (_, a, b) =>
      (a ?? b) === "ROOT" ? plugin.root : plugin.data,
    )
    .replace(/\$\{user_config\.([A-Za-z0-9_-]+)\}/g, (whole, key: string) =>
      !opts.sensitive && declared[key]?.sensitive ? whole : (optionValue(plugin, key) ?? whole),
    );
}

function fillDeep<T>(value: T, plugin: RouterPlugin): T {
  if (typeof value === "string") return fill(value, plugin, { sensitive: true }) as T;
  if (Array.isArray(value)) return value.map((v) => fillDeep(v, plugin)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillDeep(v, plugin)])) as T;
  }
  return value;
}

/**
 * The plugin's MCP servers: `.mcp.json`, then what the manifest declares (a
 * path, an inline map, or a list of either), a later one winning a shared name.
 */
async function rawServers(plugin: RouterPlugin): Promise<Record<string, RawServer>> {
  const out: Record<string, RawServer> = {};
  const add = (map: unknown) => {
    if (!map || typeof map !== "object" || Array.isArray(map)) return;
    const inner = (map as Record<string, unknown>).mcpServers;
    Object.assign(out, inner && typeof inner === "object" ? inner : map);
  };
  add(await readJson(join(plugin.root, ".mcp.json")));
  for (const shape of shapes(plugin.manifest.mcpServers)) {
    if (typeof shape !== "string") add(shape);
    else if (shape.endsWith(".json")) {
      const path = rel(shape);
      if (path) add(await readJson(join(plugin.root, path)));
    }
  }
  return out;
}

export async function loadRouterPluginServers(plugins?: RouterPlugin[]): Promise<ServerEntry[]> {
  const out: ServerEntry[] = [];
  for (const plugin of plugins ?? (await listRouterPlugins())) {
    for (const [name, raw] of Object.entries(await rawServers(plugin))) {
      // Before normalizeServer expands environment variables: the router's own
      // CLAUDE_PLUGIN_ROOT, when it runs as a plugin, is not this plugin's.
      const entry = normalizeServer(`${plugin.name}:${name}`, fillDeep(raw, plugin), ROUTER_PLUGINS_ORIGIN);
      if (!entry) continue;
      if (entry.transport === "stdio") {
        entry.cwd ??= plugin.root;
        entry.env = { CLAUDE_PLUGIN_ROOT: plugin.root, CLAUDE_PLUGIN_DATA: plugin.data, ...entry.env };
      }
      out.push(entry);
    }
  }
  return out;
}

const isFile = (path: string) => stat(path).then((s) => s.isFile(), () => false);
const isDir = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);

const paths = (value: unknown): string[] =>
  shapes(value).flatMap((s) => {
    const path = typeof s === "string" ? rel(s) : null;
    return path === null ? [] : [path];
  });

/** Folders to look for skills under, or the SKILL.md itself where one folder is one skill. */
export async function routerPluginSkills(plugin: RouterPlugin): Promise<string[]> {
  const declared = [...paths(plugin.manifest.skills), ...paths(plugin.extra.skills)];
  const roots = plugin.listedSkillsOnly ? [] : ["skills"];
  for (const path of declared) {
    const file = join(path, "SKILL.md");
    if (await isFile(join(plugin.root, file))) roots.push(file);
    else roots.push(path);
  }
  if (!declared.length && !(await isDir(join(plugin.root, "skills"))) && (await isFile(join(plugin.root, "SKILL.md")))) {
    roots.push("SKILL.md");
  }
  return [...new Set(roots)].map((path) => join(plugin.root, path));
}

export type PluginAsset = {
  kind: "command" | "agent";
  file: string;
  /** What the manifest says about it, ahead of the file's own frontmatter. */
  name?: string;
  description?: string;
  argumentHint?: string;
};

/** The plugin's commands and agents. A manifest's list replaces the default folder; an entry's adds to it. */
export async function routerPluginAssets(plugin: RouterPlugin): Promise<PluginAsset[]> {
  const out: PluginAsset[] = [];
  const add = (asset: PluginAsset) => {
    if (!out.some((a) => a.kind === asset.kind && a.file === asset.file)) out.push(asset);
  };
  for (const [kind, key] of [
    ["command", "commands"],
    ["agent", "agents"],
  ] as const) {
    const main = shapes(plugin.manifest[key]);
    for (const shape of [...(main.length ? main : [key]), ...shapes(plugin.extra[key])]) {
      if (typeof shape === "string") {
        const path = rel(shape);
        if (path === null) continue;
        const full = join(plugin.root, path);
        const files = (await isFile(full)) ? [full] : await listFiles(full, ".md");
        for (const file of files.sort()) add({ kind, file });
        continue;
      }
      // `commands` may map a name to its file. One with inline `content` has no
      // file to read, and is left out.
      for (const [name, spec] of Object.entries(shape)) {
        const { source, description, argumentHint } = (spec ?? {}) as Record<string, unknown>;
        const path = typeof source === "string" ? rel(source) : null;
        if (path === null) continue;
        add({
          kind,
          file: join(plugin.root, path),
          name,
          ...(typeof description === "string" ? { description } : {}),
          ...(typeof argumentHint === "string" ? { argumentHint } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Fills `${CLAUDE_PLUGIN_ROOT}` and the like into the text of a skill, command
 * or agent, when it is one of these plugins'. A sensitive option is left as
 * written: this text goes to the model.
 */
export async function fillPluginBody(file: string, body: string): Promise<string> {
  if (!/\$\{?CLAUDE_PLUGIN_|\$\{user_config\./.test(body)) return body;
  const plugin = (await listRouterPlugins()).find((p) => file.startsWith(p.root + sep));
  return plugin ? fill(body, plugin, { sensitive: false }) : body;
}
