import { collectPluginAssets } from "../catalog/providers/plugins.ts";
import { collectSkills } from "../catalog/providers/skills.ts";
import { readPluginContents, describeUnroutable } from "../config/adapters/pluginContents.ts";
import { listInstalledPlugins } from "../config/adapters/plugins.ts";
import {
  listRouterPlugins,
  loadRouterPluginServers,
  missingOptions,
  userConfig,
  type RouterPlugin,
} from "../config/adapters/routerPlugins.ts";
import { specKey } from "../config/adapters/shared.ts";
import { resolveConfig } from "../config/resolve.ts";
import { claudeInstall } from "../util/paths.ts";
import {
  addMarketplace,
  installPlugins,
  parseMarketplaceSource,
  readMarketplace,
  refreshMarketplaces,
  removeMarketplace,
  removePlugins,
  sourceLabel,
  updatePlugins,
  type PluginReport,
} from "../workspace/pluginSources.ts";
import { pluginKey, readPluginStore } from "../workspace/pluginStore.ts";
import { checkServers, outcomeLine } from "./install.ts";
import { oneLine, tilde } from "./skill.ts";

/**
 * `autorouter plugin …`: plugin marketplaces and plugins of the router's own,
 * with the subcommands `claude plugin` has. Everything it writes is under
 * `~/.autorouter/plugins`; no harness learns of any of it.
 */
type Flags = Record<string, any>;

const PLUGIN_USAGE = `Usage:
  autorouter plugin marketplace add <owner/repo[@ref]|git-url[#ref]|folder|url> [--no-update]
  autorouter plugin marketplace list [--json]
  autorouter plugin marketplace update [name...]
  autorouter plugin marketplace remove <name>
  autorouter plugin install <plugin[@marketplace]...> [--marketplace <source>]
                            [--config KEY=VALUE] [--force]
  autorouter plugin update [plugin...] [--check] [--force]
  autorouter plugin remove <plugin...> [--keep-data]
  autorouter plugin list [--available] [--json]`;

const SEEN = "No harness config changed. Running sessions pick it up within a few seconds.";

export async function cmdPlugin(
  positionals: string[],
  flags: Flags,
  repeated: Record<string, string[]> = {},
): Promise<number> {
  const [sub, ...args] = positionals;
  try {
    switch (sub) {
      case "marketplace":
      case "marketplaces":
        return await cmdMarketplace(args, flags);

      case "install":
      case "add":
      case "i":
        if (!args.length) break;
        return await cmdInstall(args, flags, repeated);

      case "update":
      case "upgrade":
        return await cmdUpdate(args, flags);

      case "remove":
      case "rm":
      case "uninstall": {
        if (!args.length) break;
        const { removed, missing } = await removePlugins(args, { keepData: Boolean(flags["keep-data"]) });
        for (const key of removed) console.log(`Removed ${key}.`);
        for (const name of missing) console.error(`No plugin named ${name} is installed. See: autorouter plugin list`);
        return missing.length ? 1 : 0;
      }

      case "list":
      case "ls":
      case undefined:
        return await cmdList(flags);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  console.error(PLUGIN_USAGE);
  return 1;
}

async function cmdMarketplace(positionals: string[], flags: Flags): Promise<number> {
  const [sub, ...args] = positionals;
  switch (sub) {
    case "add": {
      if (args.length !== 1) break;
      const { marketplace, list, added } = await addMarketplace(await parseMarketplaceSource(args[0]!), {
        autoUpdate: flags["no-update"] ? false : undefined,
      });
      const updates = marketplace.autoUpdate ? "its plugins are kept up to date" : "its plugins are not updated automatically";
      console.log(
        `${added ? "Added" : "Already have"} ${marketplace.name} from ${tilde(sourceLabel(marketplace.source))}: ` +
          `${count(list.plugins.length, "plugin")}; ${updates}.`,
      );
      console.log(`See them: autorouter plugin list --available\nInstall one: autorouter plugin install <plugin>@${marketplace.name}`);
      return 0;
    }

    case "update": {
      const results = await refreshMarketplaces(args);
      if (!results.length) console.log("No marketplace is added.");
      for (const r of results) {
        if (r.error) console.error(`${r.name}: could not update: ${r.error}`);
        else console.log(`${r.name}: ${count(r.plugins ?? 0, "plugin")}`);
      }
      return results.some((r) => r.error) ? 1 : 0;
    }

    case "remove":
    case "rm": {
      if (args.length !== 1) break;
      const { plugins } = await removeMarketplace(args[0]!);
      console.log(`Removed ${args[0]}${plugins.length ? ` and the plugins installed from it: ${plugins.join(", ")}` : ""}.`);
      return 0;
    }

    case "list":
    case "ls":
    case undefined: {
      const { marketplaces } = await readPluginStore();
      if (flags.json) {
        console.log(JSON.stringify(marketplaces, null, 2));
        return 0;
      }
      if (!marketplaces.length) {
        console.log("No marketplace is added. Add one: autorouter plugin marketplace add anthropics/claude-plugins-official");
      }
      for (const m of marketplaces) {
        console.log(`${m.name.padEnd(28)} ${tilde(sourceLabel(m.source))}${m.autoUpdate ? "" : "   (no automatic updates)"}`);
      }
      return 0;
    }
  }
  console.error(PLUGIN_USAGE);
  return 1;
}

/** `--config a=1 --config b=2` as a map. */
function configFlag(flags: Flags, repeated: Record<string, string[]>): Record<string, string> {
  if ("config" in flags && !repeated.config?.length) throw new Error("--config takes KEY=VALUE.");
  return Object.fromEntries(
    (repeated.config ?? []).map((pair) => {
      const at = pair.indexOf("=");
      if (at < 1) throw new Error(`--config takes KEY=VALUE, not "${pair}".`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

async function cmdInstall(specs: string[], flags: Flags, repeated: Record<string, string[]>): Promise<number> {
  const options = configFlag(flags, repeated);
  const reports = await installPlugins(specs, {
    from: flags.marketplace ? await parseMarketplaceSource(String(flags.marketplace)) : undefined,
    options,
    force: Boolean(flags.force),
    autoUpdate: flags["no-update"] ? false : undefined,
  });
  const installed = new Map((await listRouterPlugins()).map((p) => [p.key, p]));
  let ok = true;
  for (const report of reports) {
    const plugin = installed.get(report.key);
    if (report.status === "failed" || !plugin) {
      console.error(`Not installed: ${report.key}: ${report.detail}`);
      ok = false;
      continue;
    }
    await describeInstalled(plugin, report, report.requiredBy ? {} : options);
  }
  if (reports.some((r) => r.status !== "failed")) console.log(SEEN);
  return ok ? 0 : 1;
}

/** Component kinds of readPluginContents that the router does load from its own plugins. */
const ROUTED = new Set(["commands", "agents", "skills outside skills/"]);

/** What a plugin just installed brings, whether its servers answer, and what of it will not work. */
async function describeInstalled(plugin: RouterPlugin, report: PluginReport, options: Record<string, string>): Promise<void> {
  const verb = { installed: "Installed", updated: "Updated" }[report.status as string] ?? "Already have";
  console.log(`${verb} ${plugin.key}${report.requiredBy ? ` (${report.requiredBy} depends on it)` : ""}`);

  const [skills, assets, own] = await Promise.all([
    collectSkills([], process.cwd(), { own: false, plugins: [plugin] }),
    collectPluginAssets(undefined, [plugin]),
    loadRouterPluginServers([plugin]),
  ]);
  for (const kind of ["skill", "command", "agent"]) {
    const names = [...skills.capabilities, ...assets.capabilities].filter((c) => c.kind === kind).map((c) => c.name);
    if (names.length) console.log(`  ${count(names.length, kind)}: ${oneLine(names.join(", "), 90)}`);
  }

  const declared = userConfig(plugin);
  const unknown = Object.keys(options).filter((key) => !(key in declared));
  if (unknown.length) {
    const has = Object.keys(declared);
    console.log(`  It has no option ${unknown.join(", ")}${has.length ? `; its options are ${has.join(", ")}` : ""}.`);
  }
  const missing = missingOptions(plugin);
  if (missing.length) {
    console.log("  It needs options before it works:");
    for (const key of missing) {
      const about = declared[key]?.description ?? declared[key]?.title;
      console.log(`    ${key}${about ? `: ${oneLine(about, 90)}` : ""}`);
    }
    console.log(`  Set them: autorouter plugin install ${plugin.key} ${missing.map((k) => `--config ${k}=…`).join(" ")}`);
  }

  // The names the router uses can differ: a server it already had stays one server.
  const { servers } = await resolveConfig();
  const routed = own.flatMap((s) => {
    const same = servers.find((r) => r.name === s.name) ?? servers.find((r) => specKey(r) === specKey(s));
    return same ? [same] : [];
  });
  if (routed.length && !missing.length) {
    console.log(`  Checking ${count(routed.length, "MCP server")}…`);
    for (const outcome of await checkServers(routed)) console.log(`  ${outcomeLine(outcome)}`);
  }

  for (const note of report.notes) console.log(`  Note: ${note}.`);
  const { unroutable } = await readPluginContents(plugin, undefined, { ...plugin.manifest, ...plugin.extra });
  const lost = unroutable.filter((u) => !ROUTED.has(u.kind));
  if (lost.length) {
    console.log(`  Not used, because only Claude Code itself can run them: ${describeUnroutable(lost)}.`);
  }
  if ((await listInstalledPlugins(claudeInstall())).some((p) => p.key === plugin.key)) {
    console.log(`  Claude Code has this plugin too. The router's copy is enough: claude plugin uninstall ${plugin.key}`);
  }
}

async function cmdUpdate(names: string[], flags: Flags): Promise<number> {
  const check = Boolean(flags.check);
  const reports = (await updatePlugins({ names, check, force: Boolean(flags.force) })) ?? [];
  const plugins = reports.flatMap((r) => r.plugins);
  if (!plugins.length && !reports.some((r) => r.error)) {
    console.log("No plugin is installed. Install one: autorouter plugin install <plugin@marketplace>");
    return 0;
  }
  for (const r of reports) if (r.error) console.error(`${r.name}: could not check: ${r.error}`);
  const said: Record<PluginReport["status"], string> = {
    installed: "installed",
    updated: "updated",
    current: "up to date",
    behind: "a newer version is out",
    gone: "no longer in its marketplace (kept the copy here)",
    failed: "failed",
  };
  for (const p of plugins) {
    const line = `${p.key}: ${said[p.status]}${p.detail ? `; ${p.detail}` : ""}`;
    if (p.status === "failed") console.error(line);
    else console.log(line);
    for (const note of p.notes) console.log(`  Note: ${note}.`);
  }
  if (plugins.some((p) => p.status === "updated")) console.log(SEEN);
  return reports.some((r) => r.error) || plugins.some((p) => p.status === "failed") ? 1 : 0;
}

async function cmdList(flags: Flags): Promise<number> {
  const store = await readPluginStore();
  const have = new Set(store.plugins.map(pluginKey));

  if (flags.available) {
    const available: { key: string; description: string; installed: boolean }[] = [];
    for (const marketplace of store.marketplaces) {
      const list = await readMarketplace(marketplace).catch((err) => {
        console.error(`${marketplace.name}: ${err instanceof Error ? err.message : err}`);
        return null;
      });
      for (const entry of list?.plugins ?? []) {
        const key = `${entry.name}@${marketplace.name}`;
        const description = typeof entry.description === "string" ? entry.description : "";
        available.push({ key, description, installed: have.has(key) });
      }
    }
    if (flags.json) console.log(JSON.stringify(available, null, 2));
    else {
      for (const p of available) console.log(`${p.installed ? "*" : " "} ${p.key.padEnd(48)} ${oneLine(p.description, 80)}`);
      if (!store.marketplaces.length) {
        console.log("No marketplace is added. Add one: autorouter plugin marketplace add anthropics/claude-plugins-official");
      } else console.log("\n* installed. Install one: autorouter plugin install <plugin@marketplace>");
    }
    return 0;
  }

  const plugins = await listRouterPlugins();
  if (flags.json) {
    // Without `options`, which can hold a key.
    console.log(JSON.stringify(plugins.map(({ key, name, root, data }) => ({ key, name, root, data })), null, 2));
    return 0;
  }
  if (!plugins.length) {
    console.log("The router has no plugins of its own.");
    console.log(
      store.marketplaces.length
        ? "See what there is: autorouter plugin list --available"
        : "Start with a marketplace: autorouter plugin marketplace add anthropics/claude-plugins-official",
    );
    return 0;
  }
  for (const p of plugins) {
    const description = p.manifest.description ?? p.extra.description;
    console.log(`${p.key.padEnd(40)} ${oneLine(typeof description === "string" ? description : "", 80)}`);
  }
  return 0;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
