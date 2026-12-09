import { basename, join } from "node:path";
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolveConfig } from "../config/resolve.ts";
import type { ServerEntry } from "../config/types.ts";
import { launcherOf } from "../config/adapters/shared.ts";
import { ensureManaged, isManaged, stopManaged } from "../util/managed.ts";
import { connect, enumerateServer } from "../catalog/providers/mcp.ts";
import { buildCatalog, isStale, loadCatalog, markRestarted, saveCatalog } from "../catalog/build.ts";
import type { Capability } from "../catalog/types.ts";
import { authHint } from "../config/oauth.ts";

/**
 * How a server's command gets hold of its package, as far as that decides what
 * "fetch a newer one" means.
 *
 * - uvx keeps using the release it resolved first; `--refresh` on one launch
 *   makes it look again, and later plain launches resolve to what that found.
 * - npx asks the registry on every launch when given a bare name or a tag, so
 *   there is nothing to do; a version or range is served from its cache.
 * - bunx reuses an install for a day; removing its directory ends that early.
 * - Anything else is a command whose packaging the router cannot see into.
 */
export type FetchPlan =
  | { tool: "uvx"; args: string[] }
  | { tool: "npx"; pkg: string; pinned: boolean }
  | { tool: "bunx"; pkg: string; pinned: boolean; cache: string | null }
  | { tool: null; program: string };

/** `name@version` split at the version's "@", leaving a scope's leading one alone. */
function splitSpec(spec: string): { name: string; version?: string } {
  const at = spec.lastIndexOf("@");
  return at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : { name: spec };
}

/** The package an npx or bunx command line runs: `-p`/`--package` if given, else the first word that is not a flag. */
function packageArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-p" || arg === "--package") return args[i + 1];
    if (arg.startsWith("--package=")) return arg.slice("--package=".length);
    if (arg === "--") return args[i + 1];
    if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

export function fetchPlan(command: string, args: string[], env: { tmp?: string; uid?: number } = {}): FetchPlan {
  const program = basename(command).replace(/\.(cmd|exe)$/i, "");

  if (program === "uvx" || (program === "uv" && args[0] === "tool" && args[1] === "run")) {
    const at = program === "uvx" ? 0 : 2;
    return {
      tool: "uvx",
      args: args.includes("--refresh") ? args : [...args.slice(0, at), "--refresh", ...args.slice(at)],
    };
  }

  const npx = program === "npx" || (program === "npm" && (args[0] === "exec" || args[0] === "x"));
  const bunx = program === "bunx" || (program === "bun" && args[0] === "x");
  if (npx || bunx) {
    const pkg = packageArg(program === "npx" || program === "bunx" ? args : args.slice(1));
    if (!pkg) return { tool: null, program };
    const { name, version } = splitSpec(pkg);
    // A dist-tag ("latest", "next") moves; a version or a range holds still.
    const tag = version === undefined || /^[a-z][\w.-]*$/i.test(version);
    if (npx) return { tool: "npx", pkg, pinned: !tag };
    const uid = env.uid ?? process.getuid?.();
    return {
      tool: "bunx",
      pkg,
      // Only an exact version can never move; bunx re-resolves `pkg@3` like a tag.
      pinned: !!version && /^\d+\.\d+\.\d+/.test(version),
      cache: uid === undefined ? null : join(env.tmp ?? process.env.BUN_TMPDIR ?? tmpdir(), `bunx-${uid}-${name}@${version ?? "latest"}`),
    };
  }
  return { tool: null, program };
}

type Probe = { version?: string; capabilities: Capability[] } | { error: string };

/** Generous on purpose: the launch that fetches a new release is also the one that downloads it. */
const UPDATE_TIMEOUT_MS = 180_000;

async function probe(entry: ServerEntry): Promise<Probe> {
  let client;
  try {
    client = await connect(entry, UPDATE_TIMEOUT_MS);
    const capabilities = await enumerateServer(entry, client);
    return { version: client.getServerVersion()?.version, capabilities };
  } catch (err) {
    return { error: authHint(entry.name, err, entry.transport === "http" ? entry.oauth : undefined) };
  } finally {
    try {
      await client?.close();
    } catch {}
  }
}

export type ServerUpdate = {
  name: string;
  ok: boolean;
  before?: string;
  after?: string;
  message: string;
  /** What the server listed afterwards, for the catalog. */
  listed?: { entry: ServerEntry; capabilities: Capability[] };
};

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Brings one server up to date: fetches a newer release where the launcher has
 * a way to ask for one, restarts it if the router runs it, and lists what it
 * offers now.
 */
export async function updateServer(
  entry: ServerEntry,
  opts: { onProgress?: (line: string) => void; plan?: (command: string, args: string[]) => FetchPlan } = {},
): Promise<ServerUpdate> {
  const { name } = entry;
  const launcher = entry.transport === "stdio" ? entry : launcherOf(entry);

  if (!launcher || launcher.transport !== "stdio") {
    const now = await probe(entry);
    if ("error" in now) return { name, ok: false, message: `${name}: did not answer: ${now.error}` };
    return {
      name,
      ok: true,
      after: now.version,
      listed: { entry, capabilities: now.capabilities },
      message:
        `${name}: a remote server, so nothing is installed here to update. ` +
        `It reports ${versionText(now.version)} and ${count(now.capabilities)}.`,
    };
  }

  const plan = (opts.plan ?? fetchPlan)(launcher.command, launcher.args);
  const managed = isManaged(entry) ? entry : null;
  const pinned = (plan.tool === "npx" || plan.tool === "bunx") && plan.pinned ? plan.pkg : null;
  const fetches = plan.tool === "uvx" || (plan.tool === "bunx" && !pinned && !!plan.cache && (await exists(plan.cache)));

  // The release in use now, where finding out is not itself the update: an npx
  // launch fetches the newest on its own, so asking first would only report it.
  let before: string | undefined;
  if (fetches || managed) {
    opts.onProgress?.(`${name}: checking the release in use…`);
    const was = await probe(entry);
    if (!("error" in was)) before = was.version;
  }

  if (managed) await stopManaged(managed.url);
  let now: Probe;
  if (plan.tool === "uvx") {
    opts.onProgress?.(`${name}: asking uvx for the newest release…`);
    if (managed) {
      // Same key as the entry's own start block, so the router that next looks
      // sees the server it expects and leaves it running.
      try {
        await ensureManaged({ ...managed, start: { ...managed.start, args: plan.args } });
        now = await probe(entry);
      } catch (err) {
        now = { error: err instanceof Error ? err.message : String(err) };
      }
    } else {
      now = await probe({ ...launcher, args: plan.args });
    }
  } else {
    if (plan.tool === "bunx" && fetches && plan.cache) {
      opts.onProgress?.(`${name}: clearing bunx's copy of ${plan.pkg}…`);
      await rm(plan.cache, { recursive: true, force: true });
    }
    opts.onProgress?.(`${name}: ${managed ? "restarting" : "starting"} it to list what it offers…`);
    now = await probe(entry);
  }

  if ("error" in now) {
    return { name, ok: false, before, message: `${name}: did not come back: ${now.error}` };
  }

  const after = now.version;
  const moved = before !== undefined && after !== undefined && before !== after;
  let how: string;
  if (pinned) {
    how =
      `pinned to ${pinned}, so there is nothing newer to fetch. Move it with: ` +
      `autorouter set ${name} -- ${[launcher.command, ...launcher.args].join(" ").replace(pinned, `${splitSpec(pinned).name}@<version>`)}`;
  } else if (moved) {
    how = `updated, ${before} → ${after}`;
  } else if (plan.tool === "uvx") {
    how = `already the newest release its command allows, ${versionText(after)}`;
  } else if (plan.tool === "npx") {
    how = `npx fetches the newest release on every launch; it is ${versionText(after)}`;
  } else if (plan.tool === "bunx") {
    how = fetches
      ? `fetched again by bunx; still ${versionText(after)}`
      : `bunx had no copy to clear, so this launch fetched the newest: ${versionText(after)}`;
  } else {
    how =
      `${plan.program} is not a launcher the router can ask for a newer release (it knows uvx, npx and bunx), ` +
      `so update that program yourself. ${managed ? "Restarted" : "Started afresh"}: ${versionText(after)}`;
  }
  return {
    name,
    ok: true,
    before,
    after,
    listed: { entry, capabilities: now.capabilities },
    message: `${name}: ${how}. ${count(now.capabilities)}.`,
  };
}

function versionText(version: string | undefined): string {
  return version ? `version ${version}` : "a version it does not report";
}

function count(capabilities: Capability[]): string {
  return `${capabilities.length} ${capabilities.length === 1 ? "capability" : "capabilities"}`;
}

export type RefreshResult = { ok: boolean; updates: ServerUpdate[]; message: string };

/**
 * `autorouter update <name>…` and `autorouter update --servers`.
 *
 * Ends by telling every running router which servers moved, which is the part
 * a by-hand update misses: a session that has a stdio server open is holding
 * the old process, and would keep answering from the old release until it quit.
 */
export async function runRefresh(
  spec: { names: string[]; all?: boolean },
  cwd = process.cwd(),
  opts: {
    onProgress?: (line: string) => void;
    onResult?: (update: ServerUpdate) => void;
    plan?: (command: string, args: string[]) => FetchPlan;
  } = {},
): Promise<RefreshResult> {
  const resolved = await resolveConfig(cwd);
  const enabled = resolved.servers.filter((s) => !s.disabled);
  const unknown = spec.names.filter((n) => !resolved.servers.some((s) => s.name === n));
  if (unknown.length) {
    return {
      ok: false,
      updates: [],
      message: `No server named ${unknown.map((n) => `"${n}"`).join(", ")}. Registered: ${enabled.map((s) => s.name).join(", ") || "none"}.`,
    };
  }
  const targets = spec.all ? enabled : resolved.servers.filter((s) => spec.names.includes(s.name));
  if (!targets.length) return { ok: true, updates: [], message: "No servers are registered, so there is nothing to update." };

  // Judged before anything is touched: only a catalog that was current can
  // vouch for the servers this run leaves alone.
  const cached = await loadCatalog(resolved.cwd);
  const current = cached && !(await isStale(cached, resolved.config.cacheTtlSec, resolved.install)) ? cached : null;

  const updates: ServerUpdate[] = [];
  for (const entry of targets) {
    const update = await updateServer(entry, opts);
    updates.push(update);
    opts.onResult?.(update);
  }

  await markRestarted(targets.map((s) => s.name));
  opts.onProgress?.("Rebuilding the catalog…");
  const catalog = await buildCatalog(resolved, {
    reuse: updates.flatMap((u) => (u.listed ? [u.listed] : [])),
    previous: current ? { catalog: current, servers: resolved.servers } : undefined,
  });
  await saveCatalog(catalog);

  const failed = updates.filter((u) => !u.ok).length;
  return {
    ok: failed === 0,
    updates,
    message:
      `${updates.length - failed} of ${updates.length} ${updates.length === 1 ? "server" : "servers"} checked` +
      `${failed ? `, ${failed} did not answer` : ""}. Running sessions reconnect to them within a few seconds.`,
  };
}
