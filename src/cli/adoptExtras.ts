import { join } from "node:path";
import { exists, readText, writeText } from "../util/fs.ts";
import { claudeInstall, claudeSettingsPath, stripJsonComments, type ClaudeInstall } from "../util/paths.ts";
import { listInstalledPlugins } from "../config/adapters/plugins.ts";
import { collectSkills, isOtherHarnessSkill } from "../catalog/providers/skills.ts";
import { readPluginContents, describeUnroutable } from "../config/adapters/pluginContents.ts";

/**
 * Moving MCP servers behind the router only recovers part of the context.
 * Skills and plugins load through entirely separate mechanisms — a skill's
 * name and description are injected from ~/.claude/skills/<n>/SKILL.md, and a
 * plugin contributes its own skills, commands and MCP servers just by being
 * enabled — so `adopt` leaving them alone means they stay in every prompt even
 * after every server has moved.
 *
 * Claude Code exposes exactly two levers for this, both in settings.json:
 *
 *   skillOverrides[name] = "off" | "user-invocable-only" | "name-only" | "on"
 *   enabledPlugins["plugin@marketplace"] = false
 *
 * "name-only" is the default: the description — the bulk of a skill's listing
 * cost — leaves the model's context, but the name stays listed, so Claude can
 * still invoke the skill and `/name` still works. That is precisely the
 * router's bargain — the capability stays available, it just stops being
 * pre-loaded. "user-invocable-only" also drops the name, and blocks the Skill
 * tool with it: Claude can then never load the skill, even when CLAUDE.md or
 * the user names it. "off" takes the slash command away too.
 *
 * No other harness has an equivalent. Codex, Cursor and VS Code have no skill
 * or plugin concept to disable, and Antigravity, which has both, has no setting
 * that hides one skill while keeping it invocable. So this is deliberately
 * Claude-Code-only rather than a lowest-common-denominator abstraction.
 */
export type SkillMode = "name-only" | "user-invocable-only" | "off";

export type ExtrasPlan = {
  file: string;
  /** Skill names that will be hidden from the model, with the mode used. */
  skills: { name: string; mode: SkillMode; from: string | null }[];
  /** Plugin ids ("datadog@claude-plugins-official") that will be disabled. */
  plugins: { id: string; name: string; reason: string }[];
  /** Skills already hidden, or plugins already disabled — reported, not re-applied. */
  skipped: string[];
};

type Settings = {
  skillOverrides?: Record<string, string>;
  enabledPlugins?: Record<string, unknown>;
};

/** The settings.json adopt edits: the given install's, else the active one's. */
export function settingsPath(install: ClaudeInstall = claudeInstall()): string {
  return claudeSettingsPath(install);
}

/**
 * A plugin is only safe to disable once the router can reach everything it
 * contributed. That means its MCP servers must already be adopted, and it must
 * contribute nothing the router has no equivalent for (LSP servers, hooks,
 * agents, commands, ...); otherwise disabling the plugin deletes capabilities
 * outright instead of routing them.
 */
export async function planExtras(opts: {
  cwd: string;
  skillPaths: string[];
  keepSkills: string[];
  keepPlugins: string[];
  mode: SkillMode;
  /** Server names now present in the router's own config. */
  routedServers: Set<string>;
  /** Servers the router could not connect to; their plugins must stay enabled. */
  unreachable?: Set<string>;
  /** The Claude Code install to plan for (default: the active one). */
  install?: ClaudeInstall;
}): Promise<ExtrasPlan> {
  const install = opts.install ?? claudeInstall();
  const file = settingsPath(install);
  const settings = (await readSettings(file)) ?? {};
  const plan: ExtrasPlan = { file, skills: [], plugins: [], skipped: [] };

  const keepSkills = new Set(opts.keepSkills);
  const keepPlugins = new Set(opts.keepPlugins);

  const plugins = await listInstalledPlugins(install);

  // Skills the router can see, collected up front: a plugin may only be
  // disabled for its skills when the router actually indexes them.
  // Not the router's own (`autorouter skill add`): no harness loads those, so
  // there is nothing of Claude Code's to hide.
  const { capabilities } = await collectSkills(opts.skillPaths, opts.cwd, {
    includePlugins: true,
    install,
    own: false,
  });
  const indexedSkills = new Map<string, number>();
  for (const cap of capabilities) {
    if (cap.origin === "plugin" && cap.server) indexedSkills.set(cap.server, (indexedSkills.get(cap.server) ?? 0) + 1);
  }

  // Disable whole plugins first: a disabled plugin takes its own skills with
  // it, so listing those skills separately would be noise.
  const disabledPluginNames = new Set<string>();
  /** Plugins to leave entirely alone — their skills stay loaded too. */
  const untouched = new Set<string>();
  for (const plugin of plugins) {
    if (keepPlugins.has(plugin.name) || keepPlugins.has(plugin.key)) {
      // --keep-plugin means "leave this alone", not "keep it but strip its
      // skills" — half-disabling it is the surprising reading.
      untouched.add(plugin.name);
      continue;
    }
    const contents = await readPluginContents(plugin, install);
    // LSP servers, hooks, agents, commands and the rest have no routed
    // equivalent: disabling the plugin deletes them rather than moving them.
    const lost = contents.unroutable.length ? describeUnroutable(contents.unroutable) : null;
    if (settings.enabledPlugins?.[plugin.key] === false) {
      plan.skipped.push(
        lost
          ? `plugin ${plugin.name} (already disabled, but it contributes ${lost}, which the router cannot stand in for — ` +
              `to get them back, set enabledPlugins["${plugin.key}"] to true in ${file})`
          : `plugin ${plugin.name} (already disabled)`,
      );
      disabledPluginNames.add(plugin.name);
      continue;
    }
    if (lost) {
      plan.skipped.push(`plugin ${plugin.name} (contributes ${lost}, which the router cannot stand in for)`);
      continue;
    }
    const servers = contents.servers;
    // An unreachable server is one the router cannot stand in for. Disabling
    // its plugin would take away a server that currently works — the same
    // hazard the server-move path already refuses, applied one level up.
    // Report the name the router knows the server by, not the plugin's local
    // name for it: a plugin server is namespaced "<plugin>:<server>", so a bare
    // `autorouter login mcp` would not resolve to anything.
    const broken = servers
      .map((s) =>
        opts.unreachable?.has(`${plugin.name}:${s}`)
          ? `${plugin.name}:${s}`
          : opts.unreachable?.has(s)
            ? s
            : null,
      )
      .filter((s): s is string => s !== null);
    if (broken.length) {
      plan.skipped.push(
        `plugin ${plugin.name} (the router cannot reach ${broken.join(", ")} — run: ${broken.map((s) => `autorouter login ${s}`).join("; ")})`,
      );
      untouched.add(plugin.name);
      continue;
    }
    const unrouted = servers.filter((s) => !opts.routedServers.has(s) && !opts.routedServers.has(`${plugin.name}:${s}`));
    if (unrouted.length) {
      // Disabling now would remove the server from the harness without the
      // router having a way to reach it — a strict capability loss.
      plan.skipped.push(
        `plugin ${plugin.name} (${unrouted.length > 1 ? `its servers ${unrouted.join(", ")} are` : `its server ${unrouted[0]} is`} not routed yet — adopt ${unrouted.length > 1 ? "them" : "it"} first)`,
      );
      continue;
    }
    const skills = indexedSkills.get(plugin.name) ?? 0;
    if (!servers.length && !skills) {
      // Nothing for the router to take over, so disabling saves no context.
      plan.skipped.push(`plugin ${plugin.name} (contributes no MCP servers or skills — nothing to route)`);
      untouched.add(plugin.name);
      continue;
    }
    plan.plugins.push({
      id: plugin.key,
      name: plugin.name,
      reason: servers.length
        ? `${servers.length} server(s) already routed${skills ? `, ${skills} skill(s) indexed` : ""}`
        : `skills only — the router indexes its ${skills} skill(s)`,
    });
    disabledPluginNames.add(plugin.name);
  }

  // Skills the router can see. Plugin skills are covered by the plugin toggle,
  // and skillOverrides is keyed by bare name, so only user skills belong in
  // user settings: a project skill hidden here would hide every same-named
  // skill in every repo. Project skills are hidden per repo instead
  // (workspace/project.ts).
  for (const cap of capabilities) {
    if (cap.origin === "project" || isOtherHarnessSkill(cap)) continue;
    if (cap.server && (disabledPluginNames.has(cap.server) || untouched.has(cap.server))) continue;
    if (keepSkills.has(cap.name)) continue;
    const current = settings.skillOverrides?.[cap.name];
    if (current === "off" || current === "user-invocable-only" || current === "name-only") {
      plan.skipped.push(`skill ${cap.name} (already ${current})`);
      continue;
    }
    plan.skills.push({ name: cap.name, mode: opts.mode, from: cap.server ?? null });
  }

  return plan;
}

/**
 * Throws when the settings file exists but cannot be parsed.
 *
 * readSettings() reports that as "no settings", which is right for planning
 * and wrong for writing: the file was then replaced by one holding only the
 * two keys set here, dropping its hooks and permissions.
 */
export async function assertSettingsWritable(file: string): Promise<void> {
  const text = await readText(file);
  if (!text?.trim()) return;
  try {
    JSON.parse(stripJsonComments(text));
  } catch {
    throw new Error(`${file} is not valid JSON — fix it before adopting skills or plugins.`);
  }
}

export async function applyExtras(plan: ExtrasPlan): Promise<void> {
  await assertSettingsWritable(plan.file);
  const settings = (await readSettings(plan.file)) ?? {};
  settings.skillOverrides = { ...settings.skillOverrides };
  settings.enabledPlugins = { ...settings.enabledPlugins };
  for (const s of plan.skills) settings.skillOverrides[s.name] = s.mode;
  for (const p of plan.plugins) settings.enabledPlugins[p.id] = false;
  await writeText(plan.file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** Everything applyExtras would change, captured verbatim for `restore`. */
export async function snapshotExtras(file: string): Promise<Record<string, string>> {
  const text = await readText(file);
  return text === null ? {} : { [file]: text };
}

async function readSettings(file: string): Promise<Settings | null> {
  if (!(await exists(file))) return null;
  const text = await readText(file);
  if (!text?.trim()) return null;
  try {
    return JSON.parse(stripJsonComments(text)) as Settings;
  } catch {
    return null;
  }
}

/** Every installed plugin with the MCP servers it contributes. */
export async function pluginsWithServers(install: ClaudeInstall = claudeInstall()): Promise<
  { key: string; name: string; servers: string[] }[]
> {
  const out: { key: string; name: string; servers: string[] }[] = [];
  for (const plugin of await listInstalledPlugins(install)) {
    out.push({ key: plugin.key, name: plugin.name, servers: (await readPluginContents(plugin, install)).servers });
  }
  return out;
}
