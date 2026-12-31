import { basename, isAbsolute, join } from "node:path";
import { existsSync } from "node:fs";
import { resolveConfig, type ResolvedConfig } from "../config/resolve.ts";
import type { RawServerConfig, ServerEntry } from "../config/types.ts";
import { expandEnv, isSelfReference, launcherOf, normalizeServer, type RawServer } from "../config/adapters/shared.ts";
import { connect, enumerateServer } from "../catalog/providers/mcp.ts";
import { buildCatalog, isStale, loadCatalog, saveCatalog } from "../catalog/build.ts";
import type { Capability } from "../catalog/types.ts";
import { authHint } from "../config/oauth.ts";
import { absPath } from "../util/paths.ts";
import { mapLimit } from "../util/fs.ts";
import { which } from "../util/proc.ts";

/**
 * `autorouter install`: makes every server the router's own config lists ready
 * on this machine.
 *
 * The config is often written somewhere else — copied from another machine, or
 * laid down by a tool that keeps one config for a fleet of them — so a server
 * can be listed here long before anything it runs exists here. Its first real
 * use then pays for the download (npx and uvx fetch on first launch) or fails
 * on a missing command, mid-session. This starts each one once, ahead of time,
 * and says which cannot run here and why.
 *
 * Nothing on the system is installed: a missing `uvx` or `pond` is reported,
 * not fetched. Only what the server's own command line fetches gets fetched.
 */

export type InstallStatus =
  /** Started and listed what it offers; whatever its command downloads is now cached. */
  | "installed"
  /** A remote server: nothing to install, and it answered. */
  | "ready"
  /** Answered with a 401: it needs `autorouter login`. */
  | "needs-login"
  /** Not attempted, for the reason given. */
  | "skipped"
  /** Attempted and did not answer. */
  | "failed"
  /** A dry run's verdict on one that would be tried. */
  | "planned";

export type InstallOutcome = {
  name: string;
  /** The project folder, for a server listed under `projects`. */
  project?: string;
  status: InstallStatus;
  /** Why it was skipped or failed, or what it offers. */
  detail: string;
  capabilities?: number;
};

/** One server from the config, with what is known about it before anything starts. */
export type InstallStep =
  | { name: string; project?: string; action: "skip"; reason: string }
  | { name: string; project?: string; action: "start" | "connect"; entry: ServerEntry; what: string };

/** What each launcher needs installed first, for a missing-command message that says what to do. */
const LAUNCHER_HINT: Record<string, string> = {
  uvx: "install uv (https://docs.astral.sh/uv/)",
  uv: "install uv (https://docs.astral.sh/uv/)",
  npx: "install Node.js",
  npm: "install Node.js",
  node: "install Node.js",
  bunx: "install Bun",
  bun: "install Bun",
  docker: "install Docker",
};

/** Every `${VAR}` still unexpanded, and every `secret://` reference nothing resolved, in a value. */
function unresolved(values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const m of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) out.add(`$${m[1]}`);
    if (/^secret:\/\//.test(value)) out.add(value);
  }
  return [...out];
}

function entryValues(entry: ServerEntry): (string | undefined)[] {
  if (entry.transport === "stdio") {
    return [entry.command, ...entry.args, ...Object.values(entry.env ?? {}), entry.cwd];
  }
  return [
    entry.url,
    ...Object.values(entry.headers ?? {}),
    entry.oauth?.clientId,
    entry.oauth?.clientSecret,
    ...(entry.start ? [entry.start.command, ...entry.start.args, ...Object.values(entry.start.env ?? {}), entry.start.cwd] : []),
  ];
}

/** Why a stdio command cannot start here, or null when it can be tried. */
function commandProblem(command: string, cwd: string | undefined, has: (cmd: string) => boolean): string | null {
  if (cwd && !existsSync(cwd)) return `its working folder ${cwd} is not on this machine`;
  // A relative path with a slash in it is relative to the server's folder, not to ours.
  const path = !isAbsolute(command) && command.includes("/") && cwd ? join(cwd, command) : command;
  if (has(path)) return null;
  const program = basename(command);
  const hint = LAUNCHER_HINT[program];
  return isAbsolute(path) || command.includes("/")
    ? `${path} is not on this machine`
    : `\`${program}\` is not on this machine${hint ? `; ${hint}` : ""}`;
}

/**
 * Decides, without starting anything, what `install` would do with one entry.
 * Exported for the tests; `has` stands in for a PATH lookup.
 */
export function planServer(
  name: string,
  raw: RawServerConfig | undefined,
  opts: { project?: string; has?: (cmd: string) => boolean } = {},
): InstallStep {
  const { project } = opts;
  const has = opts.has ?? ((cmd: string) => which(cmd) !== null);
  const skip = (reason: string): InstallStep => ({ name, project, action: "skip", reason });

  if (!raw || typeof raw !== "object") return skip("not a server entry");
  if (raw.enabled === false) return skip('marked "enabled": false');
  if (raw.disabled === true) return skip('marked "disabled": true');
  if (project && !existsSync(project)) return skip(`its project, ${project}, is not on this machine`);

  const entry = normalizeServer(name, raw as RawServer, project ? "config:project" : "config");
  if (!entry) return skip("has neither a command nor a url");
  return planEntry(entry, { project, has });
}

/** The same for a server already read from wherever it is listed. */
function planEntry(entry: ServerEntry, opts: { project?: string; has: (cmd: string) => boolean }): InstallStep {
  const { name } = entry;
  const { project, has } = opts;
  const skip = (reason: string): InstallStep => ({ name, project, action: "skip", reason });
  const launcher = entry.transport === "stdio" ? entry : launcherOf(entry);
  if (launcher && isSelfReference(launcher)) return skip("launches autorouter itself");

  const missing = unresolved(entryValues(entry));
  if (missing.length) {
    return skip(`needs ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not set here`);
  }

  if (launcher && launcher.transport === "stdio") {
    const problem = commandProblem(launcher.command, launcher.cwd, has);
    if (problem) return skip(problem);
    const what = [launcher.command, ...launcher.args].join(" ");
    return { name, project, action: "start", entry, what: entry.transport === "http" ? `${what} → ${entry.url}` : what };
  }
  return { name, project, action: "connect", entry, what: entry.transport === "http" ? entry.url : "" };
}

/** Every server the config lists, global ones first, then each project's. */
export function planConfig(
  config: Pick<ResolvedConfig["config"], "servers" | "projects">,
  has?: (cmd: string) => boolean,
): InstallStep[] {
  const steps: InstallStep[] = [];
  for (const [name, raw] of Object.entries(config.servers ?? {})) steps.push(planServer(name, raw, { has }));
  for (const [key, block] of Object.entries(config.projects ?? {})) {
    const project = absPath(expandEnv(key));
    for (const [name, raw] of Object.entries(block?.servers ?? {})) steps.push(planServer(name, raw, { project, has }));
  }
  return steps;
}

/** Generous: the first launch of an npx or uvx server is also the one that downloads it. */
const INSTALL_TIMEOUT_MS = 180_000;

/** How many servers start at once. Downloads overlap; a dozen at once would just contend. */
const PARALLEL = 4;

async function attempt(
  step: Extract<InstallStep, { action: "start" | "connect" }>,
  timeoutMs: number,
): Promise<{ outcome: InstallOutcome; capabilities?: Capability[] }> {
  const { name, project, entry } = step;
  let client;
  try {
    client = await connect(entry, timeoutMs);
    const capabilities = await enumerateServer(entry, client);
    const n = `${capabilities.length} ${capabilities.length === 1 ? "capability" : "capabilities"}`;
    return {
      outcome:
        step.action === "start"
          ? { name, project, status: "installed", detail: `${step.what}: ${n}`, capabilities: capabilities.length }
          : { name, project, status: "ready", detail: `remote, nothing to install: ${n}`, capabilities: capabilities.length },
      capabilities,
    };
  } catch (err) {
    const hint = authHint(name, err, entry.transport === "http" ? entry.oauth : undefined);
    const needsLogin = hint.includes("autorouter login");
    return {
      outcome: {
        name,
        project,
        status: needsLogin ? "needs-login" : "failed",
        detail: needsLogin ? `run: autorouter login ${name}` : `did not answer: ${hint}`,
      },
    };
  } finally {
    try {
      await client?.close();
    } catch {}
  }
}

/** Starts or connects to each server once and says how it went, like `install` does for the config's. */
export async function checkServers(entries: ServerEntry[], timeoutMs = INSTALL_TIMEOUT_MS): Promise<InstallOutcome[]> {
  return await mapLimit(entries, PARALLEL, async (entry) => {
    const step = planEntry(entry, { has: (cmd) => which(cmd) !== null });
    return step.action === "skip"
      ? { name: step.name, status: "skipped" as const, detail: step.reason }
      : (await attempt(step, timeoutMs)).outcome;
  });
}

export type InstallResult = {
  ok: boolean;
  configPath: string | null;
  outcomes: InstallOutcome[];
  message: string;
};

/** "3 installed, 1 needs a sign-in, 2 skipped". */
export function summarize(outcomes: InstallOutcome[]): string {
  const count = (s: InstallStatus) => outcomes.filter((o) => o.status === s).length;
  const parts = [
    [count("installed"), "installed"],
    [count("ready"), "ready (remote)"],
    [count("needs-login"), count("needs-login") === 1 ? "needs a sign-in" : "need a sign-in"],
    [count("skipped"), "skipped"],
    [count("failed"), "failed"],
  ] as const;
  return parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(", ") || "nothing to do";
}

/** One line per server, for the CLI. */
export function outcomeLine(o: InstallOutcome): string {
  const label: Record<InstallStatus, string> = {
    installed: "installed",
    ready: "ready",
    "needs-login": "sign in",
    skipped: "skipped",
    failed: "failed",
    planned: "would",
  };
  return `  ${label[o.status].padEnd(9)} ${o.name}${o.project ? ` (${o.project})` : ""}: ${o.detail}`;
}

/**
 * Starts every server the config lists, or the ones named, and rebuilds the
 * catalog around what they offered.
 *
 * Never run unasked: it launches every command in the config, which is the
 * user's call to make (`init` asks first; `install` is the explicit form).
 */
export async function runInstall(
  spec: { names?: string[]; dryRun?: boolean },
  cwd = process.cwd(),
  opts: {
    onProgress?: (line: string) => void;
    onResult?: (outcome: InstallOutcome) => void;
    has?: (cmd: string) => boolean;
    timeoutMs?: number;
  } = {},
): Promise<InstallResult> {
  const resolved = await resolveConfig(cwd);
  const { configPath } = resolved;
  let steps = planConfig(resolved.config, opts.has);

  if (!configPath) {
    return { ok: true, configPath, outcomes: [], message: "There is no autorouter config here, so there is nothing to install." };
  }
  if (spec.names?.length) {
    const unknown = spec.names.filter((n) => !steps.some((s) => s.name === n));
    if (unknown.length) {
      return {
        ok: false,
        configPath,
        outcomes: [],
        message:
          `${configPath} lists no server named ${unknown.map((n) => `"${n}"`).join(", ")}. ` +
          `It lists: ${steps.map((s) => s.name).join(", ") || "none"}.`,
      };
    }
    steps = steps.filter((s) => spec.names!.includes(s.name));
  }
  if (!steps.length) {
    return { ok: true, configPath, outcomes: [], message: `${configPath} lists no servers, so there is nothing to install.` };
  }

  const outcomes: InstallOutcome[] = new Array(steps.length);
  const listed: { entry: ServerEntry; capabilities: Capability[] }[] = [];

  if (spec.dryRun) {
    for (const [i, step] of steps.entries()) {
      outcomes[i] =
        step.action === "skip"
          ? { name: step.name, project: step.project, status: "skipped", detail: step.reason }
          : {
              name: step.name,
              project: step.project,
              status: "planned",
              detail: step.action === "start" ? `start ${step.what}` : `connect to ${step.what}`,
            };
      opts.onResult?.(outcomes[i]!);
    }
    return {
      ok: true,
      configPath,
      outcomes,
      message: `Dry run, nothing started. ${steps.filter((s) => s.action !== "skip").length} of ${steps.length} would be tried.`,
    };
  }

  const starts = steps.filter((s) => s.action === "start").length;
  opts.onProgress?.(
    `Setting up ${steps.length} ${steps.length === 1 ? "server" : "servers"} from ${configPath}.` +
      (starts ? ` A first run can be slow while a command downloads…` : ""),
  );

  // Each line is printed as its server finishes; `outcomes` keeps config order.
  await mapLimit(steps, PARALLEL, async (step, i) => {
    if (step.action === "skip") {
      outcomes[i] = { name: step.name, project: step.project, status: "skipped", detail: step.reason };
    } else {
      opts.onProgress?.(`${step.name}: ${step.action === "start" ? "starting" : "connecting"}…`);
      const { outcome, capabilities } = await attempt(step, opts.timeoutMs ?? INSTALL_TIMEOUT_MS);
      outcomes[i] = outcome;
      if (capabilities) listed.push({ entry: step.entry, capabilities });
    }
    opts.onResult?.(outcomes[i]!);
  });

  if (listed.length) {
    opts.onProgress?.("Rebuilding the catalog…");
    const cached = await loadCatalog(resolved.cwd);
    const current = cached && !(await isStale(cached, resolved.config.cacheTtlSec, resolved.install)) ? cached : null;
    // Resolved entries carry the names the router uses, which dedupe can change;
    // reuse only applies where the name and launch line both still match.
    const catalog = await buildCatalog(resolved, {
      reuse: listed.flatMap(({ entry, capabilities }) => {
        const match = resolved.servers.find((s) => s.name === entry.name);
        return match ? [{ entry: match, capabilities }] : [];
      }),
      previous: current ? { catalog: current, servers: resolved.servers } : undefined,
    });
    await saveCatalog(catalog);
  }

  const failed = outcomes.filter((o) => o.status === "failed").length;
  return {
    ok: failed === 0,
    configPath,
    outcomes,
    message: `${summarize(outcomes)}.${listed.length ? " Running sessions pick the servers up within a few seconds." : ""}`,
  };
}

/** How many servers the config lists, global and per project: what `init` offers to set up. */
export function countListed(config: Pick<ResolvedConfig["config"], "servers" | "projects">): number {
  return (
    Object.keys(config.servers ?? {}).length +
    Object.values(config.projects ?? {}).reduce((n, p) => n + Object.keys(p?.servers ?? {}).length, 0)
  );
}
