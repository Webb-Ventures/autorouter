import { resolve } from "node:path";
import { resolveConfig } from "../config/resolve.ts";
import { findServer, replaceServer, routerConfigPath } from "../config/write.ts";
import { normalizeServer, isSelfReference, launcherOf, type RawServer } from "../config/adapters/shared.ts";
import { isManaged, stopManaged } from "../util/managed.ts";
import { mainCheckout } from "../workspace/trust.ts";
import { checkAndIndex, checkStart, describeSpec, type AddOptions, type AddResult } from "./add.ts";

/**
 * A change to one server that is already registered. Only what is given moves:
 * everything else in the entry (its `oauth` block, a sign-in command, the
 * other env keys) stays as written.
 */
export type SetSpec = {
  name?: string;
  url?: string;
  /** Replaces the command line: the server's own, or the `start` block's for a local http server. */
  command?: string;
  args?: string[];
  /** Merged over the existing keys; null removes one. */
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  cwd?: string;
  readyTimeoutSec?: number;
  /** A JSON merge patch over the entry as written: `{"oauth":{"clientId":"…"}}`, null removes a key. */
  json?: string;
};

export type SetResult = AddResult & {
  /** The fields that differ, by name only: their values can be secrets. */
  changed?: string[];
};

/** RFC 7396: objects merge key by key, null removes, anything else replaces. */
function mergePatch(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out: Record<string, unknown> =
    target && typeof target === "object" && !Array.isArray(target) ? { ...(target as object) } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

function mergeKeys(
  current: Record<string, string> | undefined,
  change: Record<string, string | null>,
): Record<string, string> | undefined {
  const out = { ...current };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete out[key];
    else out[key] = String(value);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Drops keys left undefined, so the file does not grow `"env": null` where a block was emptied. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/**
 * Applies a change to an entry as written in the config.
 *
 * Which block a flag lands in follows the entry, the way `add` reads the same
 * flags: on a stdio server `--env` is the server's environment, on a local http
 * server it is the `start` block's, and on a remote one there is no command
 * for it to configure.
 */
export function applyEdit(name: string, current: RawServer, spec: SetSpec): RawServer {
  let next: RawServer = structuredClone(current);

  if (spec.json !== undefined) {
    let patch: unknown;
    try {
      patch = JSON.parse(spec.json);
    } catch (err) {
      throw new Error(`--json is not valid JSON: ${err instanceof Error ? err.message : err}`);
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error(`--json takes an object holding the fields to change, like '{"url":"…"}'.`);
    }
    // People paste the wrapper they would give `add`; the patch is the entry inside it.
    const wrapped = (patch as any).mcpServers ?? (patch as any).servers;
    if (wrapped && typeof wrapped === "object") {
      if (!(name in wrapped)) throw new Error(`--json has no server named "${name}".`);
      patch = wrapped[name];
    }
    next = mergePatch(next, patch) as RawServer;
  }

  const http = Boolean(next.url);
  if (spec.url !== undefined) {
    if (!http) {
      throw new Error(
        `${name} is a stdio server (it runs: ${describeSpec(next)}), so it has no URL to change. ` +
          `To make it an http server, register it again: autorouter add ${name} --url ${spec.url}`,
      );
    }
    next.url = spec.url;
  }

  if (spec.command !== undefined) {
    const line = { command: spec.command, args: spec.args ?? [] };
    if (http) next.start = { ...next.start, ...line };
    else Object.assign(next, line);
  }

  // The block a command's settings live in. Read after the command was applied,
  // so `set x --env K=V -- cmd` can give a remote entry its start block in one go.
  const launch = http ? next.start : next;
  if (spec.env || spec.cwd !== undefined || spec.readyTimeoutSec !== undefined) {
    if (!launch) {
      throw new Error(
        `--env, --cwd and --ready-timeout configure a command, and ${name} runs none: it is reached at ${next.url}. ` +
          `To have the router start it: autorouter set ${name} --env K=V -- <command> <args…>`,
      );
    }
    if (spec.env) launch.env = mergeKeys(launch.env, spec.env);
    if (spec.cwd !== undefined) launch.cwd = spec.cwd || undefined;
    if (spec.readyTimeoutSec !== undefined) {
      if (!http) throw new Error(`--ready-timeout is for a local http server the router starts; ${name} is a stdio server.`);
      next.start = { ...next.start, readyTimeoutSec: spec.readyTimeoutSec };
    }
  }

  if (spec.headers) {
    if (!http) throw new Error(`--header is for an http server; ${name} is a stdio server. Use --env for its settings.`);
    next.headers = mergeKeys(next.headers, spec.headers);
  }

  if (next.start) next.start = compact(next.start);
  return checkStart(compact(next));
}

/** The dotted names of what differs between two entries, one level into objects. */
export function changedFields(before: RawServer, after: RawServer): string[] {
  const out: string[] = [];
  const walk = (a: any, b: any, prefix: string, depth: number) => {
    for (const key of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
      const [x, y] = [a?.[key], b?.[key]];
      if (JSON.stringify(x) === JSON.stringify(y)) continue;
      const nested = (v: unknown) => v === undefined || (typeof v === "object" && v !== null && !Array.isArray(v));
      if (depth < 2 && nested(x) && nested(y)) walk(x, y, `${prefix}${key}.`, depth + 1);
      else out.push(`${prefix}${key}`);
    }
  };
  walk(before, after, "", 0);
  return out.sort();
}

function hasChange(spec: SetSpec): boolean {
  return (
    spec.url !== undefined ||
    spec.command !== undefined ||
    spec.cwd !== undefined ||
    spec.readyTimeoutSec !== undefined ||
    spec.json !== undefined ||
    Object.keys(spec.env ?? {}).length > 0 ||
    Object.keys(spec.headers ?? {}).length > 0
  );
}

/**
 * Works out an edit without writing it: the entry it would produce and where.
 *
 * Separate from runSet because the `add_server` tool shows the result to the
 * user and waits for a yes before anything is saved.
 */
export async function planSet(spec: SetSpec, cwd = process.cwd()) {
  const name = spec.name;
  if (!name) throw new Error("A name is required: autorouter set <name> --url … | --env K=V | -- <command> <args…>");
  if (!hasChange(spec)) {
    throw new Error(
      `Nothing to change on ${name}: pass --url, --env K=V, --unset-env K, --header K=V, --unset-header K, ` +
        `--cwd, --ready-timeout, --json '{…}', or -- <command> <args…>`,
    );
  }

  const resolved = await resolveConfig(cwd);
  // The same two blocks resolveConfig reads a project's servers from.
  const roots = [...new Set([resolve(resolved.cwd), await mainCheckout(resolved.cwd)])];
  const found = await findServer(name, resolved.configPath, roots);
  if (!found) {
    const known = resolved.servers.find((s) => s.name === name);
    throw new Error(
      known
        ? `${name} comes from ${known.origin}, not from the router's own config (${routerConfigPath(resolved.configPath)}), ` +
            `so there is no entry here to change. Change it where it is defined, or bring it under the router first ` +
            `(autorouter adopt) and then run this again.`
        : `No server named "${name}". Register it with: autorouter add ${name} --url … | -- <command> <args…>`,
    );
  }

  const raw = applyEdit(name, found.raw as RawServer, spec);
  const origin = found.project ? "config:project" : "config";
  const entry = normalizeServer(name, raw, origin);
  const target = describeSpec(raw);
  if (!entry) throw new Error(`That leaves ${name} with neither a "url" nor a "command", so there is nothing to run or reach.`);
  if (isSelfReference(launcherOf(entry) ?? entry)) {
    throw new Error(`"${target}" launches autorouter itself. Registering the router with the router would recurse forever.`);
  }
  return {
    name,
    raw,
    entry,
    target,
    found,
    before: normalizeServer(name, found.raw as RawServer, origin),
    changed: changedFields(found.raw as RawServer, raw),
    cwd: resolved.cwd,
  };
}

/**
 * Changes a server that is already registered, then checks it still answers.
 *
 * `add` under the same name replaces the whole entry, which is the wrong tool
 * for moving a URL or rotating one key: everything not retyped (the `oauth`
 * block, the other env keys) is lost. Running routers see the config change
 * and reconnect to this one server, the same as for a new one.
 */
export async function runSet(spec: SetSpec, cwd = process.cwd(), opts: AddOptions = {}): Promise<SetResult> {
  const plan = await planSet(spec, cwd);
  const { name, raw, entry, target, found, before, changed } = plan;
  if (!changed.length) {
    return { ok: true, name, target, path: found.path, changed, message: `${name} is already set that way; nothing was changed.` };
  }

  await replaceServer(name, raw, found);

  // A server the router started is tied to the address it was started for.
  // Moved, or no longer the router's to run, it would keep its port for good.
  const was = before ?? undefined;
  if (isManaged(was) && (!isManaged(entry) || entry.url !== was.url)) await stopManaged(was.url);

  const result = await checkAndIndex({ name, entry, target, path: found.path, cwd: plan.cwd, opts, verb: "set" });
  return {
    ...result,
    changed,
    message: `${result.message}\n  changed: ${changed.join(", ")}`,
  };
}
