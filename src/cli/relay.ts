import { basename, join } from "node:path";
import { copyFile } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";
import { ensureDir, readText, writeText } from "../util/fs.ts";
import { claudeInstall, discoverClaudeInstalls, homeDir } from "../util/paths.ts";
import { antigravityWritePath } from "../config/adapters/antigravity.ts";
import { normalizeServer, isSelfReference } from "../config/adapters/shared.ts";
import { RELAY_NAME } from "../util/relay.ts";

/**
 * Moves harness configs that already register the router between `serve`
 * (a whole router per session) and the relay (one shared daemon).
 *
 * `init` writes the relay for new registrations; this is for the ones written
 * before there was a relay. Only an entry that runs this router is touched,
 * and only its `command` and `args`: its env (the selector model, say), its
 * name and every other field stay as they are.
 */

export type ConfigFile = { path: string; format: "json" | "toml" };

export type Launch = { command: string; args: string[] };

export type Switched = { path: string; name: string; from: Launch; to: Launch };

/** Every harness config that can hold the router's registration, without duplicates. */
export function harnessConfigs(): ConfigFile[] {
  const home = homeDir();
  const claude = [claudeInstall(), ...discoverClaudeInstalls()].map((i) => i.claudeJson);
  const json = [
    ...claude,
    join(home, ".cursor", "mcp.json"),
    join(home, ".vscode", "mcp.json"),
    antigravityWritePath(),
  ];
  const seen = new Set<string>();
  const out: ConfigFile[] = [];
  for (const path of json) if (!seen.has(path) && seen.add(path)) out.push({ path, format: "json" });
  out.push({ path: join(home, ".codex", "config.toml"), format: "toml" });
  return out;
}

/** True when `entry` is the router started as `serve`, however it is launched. */
export function runsServe(entry: unknown): boolean {
  const launch = asLaunch(entry);
  if (!launch) return false;
  const positionals = launch.args.filter((a) => !a.startsWith("-"));
  if (positionals[positionals.length - 1] !== "serve") return false;
  const normalized = normalizeServer("x", launch, "claude");
  return normalized !== null && isSelfReference(normalized);
}

/** True when `entry` runs the relay. */
export function runsRelay(entry: unknown): boolean {
  const launch = asLaunch(entry);
  return launch !== null && basename(launch.command) === RELAY_NAME;
}

function asLaunch(entry: unknown): Launch | null {
  if (!entry || typeof entry !== "object") return null;
  const { command, args } = entry as { command?: unknown; args?: unknown };
  if (typeof command !== "string") return null;
  const list = Array.isArray(args) ? args.filter((a): a is string => typeof a === "string") : [];
  return { command, args: list };
}

/**
 * Rewrites every matching entry in `files`. `to: "relay"` switches entries that
 * run `serve` to `target`; `to: "serve"` switches relay entries back to
 * `target` (this CLI's `serve`). With `dryRun` nothing is written.
 *
 * Each file that changes is copied to ~/.autorouter/relay-backups first.
 */
export async function switchEntries(opts: {
  to: "relay" | "serve";
  target: Launch;
  dryRun?: boolean;
  files?: ConfigFile[];
}): Promise<{ switched: Switched[]; notes: string[] }> {
  const match = opts.to === "relay" ? runsServe : runsRelay;
  const switched: Switched[] = [];
  const notes: string[] = [];
  for (const file of opts.files ?? harnessConfigs()) {
    const text = await readText(file.path);
    if (text === null) continue;
    const result =
      file.format === "json"
        ? rewriteJson(file.path, text, match, opts.target)
        : rewriteToml(file.path, text, match, opts.target);
    if ("error" in result) {
      notes.push(result.error);
      continue;
    }
    if (!result.switched.length) continue;
    switched.push(...result.switched);
    if (opts.dryRun) continue;
    await backup(file.path);
    await writeText(file.path, result.text);
  }
  return { switched, notes };
}

async function backup(path: string): Promise<void> {
  const dir = join(homeDir(), ".autorouter", "relay-backups");
  await ensureDir(dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await copyFile(path, join(dir, `${stamp}-${basename(path)}`));
}

type Rewrite = { text: string; switched: Switched[] } | { error: string };

/**
 * JSON configs: the server maps an MCP config can hold. Claude Code keeps
 * project-scoped servers under `projects[<dir>].mcpServers` as well as at the
 * top level.
 */
function rewriteJson(path: string, text: string, match: (e: unknown) => boolean, target: Launch): Rewrite {
  let config: any;
  try {
    config = JSON.parse(text);
  } catch {
    // A file with comments (VS Code allows them) would lose them on a rewrite.
    return text.includes("autorouter")
      ? { error: `${path}: not plain JSON, so it was left alone; change the autorouter entry by hand.` }
      : { text, switched: [] };
  }
  if (!config || typeof config !== "object") return { text, switched: [] };
  const maps: Record<string, unknown>[] = [];
  for (const key of ["mcpServers", "servers"]) {
    if (config[key] && typeof config[key] === "object") maps.push(config[key]);
  }
  if (config.projects && typeof config.projects === "object") {
    for (const project of Object.values(config.projects as Record<string, any>)) {
      if (project?.mcpServers && typeof project.mcpServers === "object") maps.push(project.mcpServers);
    }
  }
  const switched: Switched[] = [];
  for (const servers of maps) {
    for (const [name, entry] of Object.entries(servers)) {
      if (!match(entry)) continue;
      const from = asLaunch(entry)!;
      (entry as any).command = target.command;
      (entry as any).args = [...target.args];
      switched.push({ path, name, from, to: target });
    }
  }
  if (!switched.length) return { text, switched };
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? "  ";
  return { text: `${JSON.stringify(config, null, indent)}${text.endsWith("\n") ? "\n" : ""}`, switched };
}

/**
 * Codex's config.toml, edited in place: only the `command` and `args` lines of
 * a matching `[mcp_servers.<name>]` table change, so comments and layout stay.
 * The result is parsed again and must say what was meant, or nothing is written.
 */
function rewriteToml(path: string, text: string, match: (e: unknown) => boolean, target: Launch): Rewrite {
  let config: any;
  try {
    config = parseToml(text);
  } catch {
    return text.includes("autorouter") ? { error: `${path}: could not be parsed, so it was left alone.` } : { text, switched: [] };
  }
  const servers = config?.mcp_servers;
  if (!servers || typeof servers !== "object") return { text, switched: [] };
  let next = text;
  const switched: Switched[] = [];
  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    if (!match(entry)) continue;
    const edited = editTomlTable(next, name, target);
    if (edited === null) {
      return { error: `${path}: could not find the [mcp_servers.${name}] table to edit; change it by hand.` };
    }
    next = edited;
    switched.push({ path, name, from: asLaunch(entry)!, to: target });
  }
  if (!switched.length) return { text, switched };
  let check: any;
  try {
    check = parseToml(next);
  } catch {
    return { error: `${path}: the edit would not parse, so it was left alone; change it by hand.` };
  }
  for (const s of switched) {
    const got = asLaunch(check?.mcp_servers?.[s.name]);
    if (!got || got.command !== target.command || got.args.join("\0") !== target.args.join("\0")) {
      return { error: `${path}: the edit did not come out as intended, so it was left alone; change it by hand.` };
    }
  }
  return { text: next, switched };
}

function editTomlTable(text: string, name: string, target: Launch): string | null {
  const lines = text.split("\n");
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${escaped}|"${escaped}"|'${escaped}')\\s*\\]\\s*(#.*)?$`);
  const start = lines.findIndex((l) => header.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join("\n");
  const command = /^(\s*)command\s*=.*$/m;
  const args = /^(\s*)args\s*=\s*\[[\s\S]*?\][^\n]*$/m;
  if (!command.test(body)) return null;
  const quoted = (s: string) => JSON.stringify(s);
  const argsLine = `args = [${target.args.length ? ` ${target.args.map(quoted).join(", ")} ` : ""}]`;
  let nextBody = body.replace(command, (_m, ws: string) => `${ws}command = ${quoted(target.command)}`);
  nextBody = args.test(nextBody)
    ? nextBody.replace(args, (_m, ws: string) => `${ws}${argsLine}`)
    : nextBody.replace(command, (m) => `${m}\n${argsLine}`);
  return [...lines.slice(0, start + 1), ...(nextBody ? nextBody.split("\n") : []), ...lines.slice(end)].join("\n");
}
