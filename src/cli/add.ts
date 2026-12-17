import { resolveConfig } from "../config/resolve.ts";
import { removeServer, upsertServers } from "../config/write.ts";
import { normalizeServer, isSelfReference, launcherOf, type RawServer } from "../config/adapters/shared.ts";
import { isManaged, stopManaged } from "../util/managed.ts";
import { connect, enumerateServer } from "../catalog/providers/mcp.ts";
import { authHint } from "../config/oauth.ts";
import { Router } from "../router.ts";
import type { Capability } from "../catalog/types.ts";
import type { ServerEntry } from "../config/types.ts";

export type AddSpec = {
  name?: string;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  /** Working directory for the command. */
  cwd?: string;
  /** With url + command: how long the server may take to start answering. */
  readyTimeoutSec?: number;
  /** A pasted vendor snippet: either a bare entry or an `mcpServers` wrapper. */
  json?: string;
};

export type AddResult = {
  ok: boolean;
  name: string;
  /** Human-readable target, for confirmation prompts and output. */
  target: string;
  path?: string;
  capabilities?: number;
  message: string;
};

export type AddOptions = {
  /**
   * Told about each step that can take long enough to look like a hang.
   *
   * A callback rather than a print, because `runAdd` also backs the
   * `add_server` tool, where stdout is the MCP channel and must stay clean.
   */
  onProgress?: (line: string) => void;
};

/**
 * Parses whatever the user had to hand into one named server entry.
 *
 * The `--json` path exists because that is the form vendors actually publish:
 * every "add this to your MCP client" doc is an `mcpServers` block, and
 * retyping it as flags is where the transcription errors come from. Both the
 * wrapper and a bare entry are accepted, since people paste either.
 */
export function parseAddSpec(spec: AddSpec): { name: string; raw: RawServer } {
  if (spec.json) {
    let parsed: any;
    try {
      parsed = JSON.parse(spec.json);
    } catch (err) {
      throw new Error(`--json is not valid JSON: ${err instanceof Error ? err.message : err}`);
    }
    const servers = parsed?.mcpServers ?? parsed?.servers;
    if (servers && typeof servers === "object") {
      const entries = Object.entries(servers as Record<string, RawServer>);
      if (entries.length !== 1 && !spec.name) {
        throw new Error(
          `--json holds ${entries.length} servers; name the one you want: autorouter add <name> --json '…'`,
        );
      }
      const picked = spec.name
        ? entries.find(([n]) => n === spec.name)
        : entries[0];
      if (!picked) throw new Error(`--json has no server named "${spec.name}".`);
      return { name: spec.name ?? picked[0], raw: checkStart(picked[1]) };
    }
    if (!spec.name) throw new Error("A name is required: autorouter add <name> --json '…'");
    return { name: spec.name, raw: checkStart(parsed as RawServer) };
  }

  if (!spec.name) throw new Error("A name is required: autorouter add <name> --url … | --command …");
  if (!spec.url && !spec.command) {
    throw new Error(`Nothing to register: pass --url, --command, or -- <command> <args…>`);
  }
  const env = spec.env && Object.keys(spec.env).length ? spec.env : undefined;
  if (!spec.url && spec.headers && Object.keys(spec.headers).length) {
    throw new Error("--header is sent to an http server, and a command alone is a stdio one. Use --env for its settings, or add --url.");
  }
  const launch = spec.command
    ? {
        command: spec.command,
        args: spec.args ?? [],
        ...(env ? { env } : {}),
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
      }
    : null;

  // Both a URL and a command: a local http server the router starts itself.
  // Before `start` existed the command was silently dropped here.
  if (spec.url && launch) {
    return {
      name: spec.name,
      raw: {
        url: spec.url,
        ...(spec.headers ? { headers: spec.headers } : {}),
        start: { ...launch, ...(spec.readyTimeoutSec ? { readyTimeoutSec: spec.readyTimeoutSec } : {}) },
      },
    };
  }
  if (spec.url && (env || spec.cwd)) {
    throw new Error(
      "--env and --cwd configure a command, and --url alone runs none. " +
        "To have the router start the server: autorouter add <name> --url URL --env K=V -- <command> <args…>",
    );
  }
  return {
    name: spec.name,
    raw: spec.url ? { url: spec.url, headers: spec.headers } : launch!,
  };
}

/** A `start` block that names no command would be dropped later without a word. */
export function checkStart(raw: RawServer): RawServer {
  if (raw?.start === undefined) return raw;
  if (!raw.url) throw new Error(`"start" belongs on an http entry: it needs a "url" for the router to connect to.`);
  if (typeof raw.start?.command !== "string" || !raw.start.command) {
    throw new Error(`"start" needs a "command": {"url": "…", "start": {"command": "…", "args": […]}}`);
  }
  return raw;
}

/** What the entry will actually launch or reach, for a confirmation prompt. */
export function describeSpec(raw: RawServer): string {
  const line = (r: { command?: string; args?: string[] }) => `${r.command} ${(r.args ?? []).join(" ")}`.trim();
  if (raw.url) return raw.start ? `${raw.url} (started with: ${line(raw.start)})` : raw.url;
  return line(raw);
}

/**
 * Registers a server directly with the router.
 *
 * The write happens before the connection check on purpose. The most common
 * reason a new server fails to enumerate is that it has no OAuth grant yet, and
 * `autorouter login <name>` needs the entry to exist before it can authorize it
 * — refusing to save an unreachable server would make the recovery step
 * impossible to reach.
 */
export async function runAdd(
  spec: AddSpec,
  cwd = process.cwd(),
  opts: AddOptions = {},
): Promise<AddResult> {
  const { name, raw } = parseAddSpec(spec);
  const target = describeSpec(raw);

  const entry = normalizeServer(name, raw, "config");
  if (!entry) {
    return { ok: false, name, target, message: `Could not read a server out of that: ${target || "(empty)"}` };
  }
  if (isSelfReference(launcherOf(entry) ?? entry)) {
    return {
      ok: false,
      name,
      target,
      message: `"${target}" launches autorouter itself. Registering the router with the router would recurse forever.`,
    };
  }

  const resolved = await resolveConfig(cwd);
  const path = await upsertServers({ [name]: raw }, {
    configPath: resolved.configPath,
    overwrite: true,
  });

  return await checkAndIndex({ name, entry, target, path, cwd, opts, verb: "add" });
}

/**
 * Starts or reaches a server whose entry was just saved, lists what it offers
 * and rebuilds the catalog around it. Shared by `add` and `set`: either way the
 * entry on disk is new, and whether it answers is the first thing to find out.
 */
export async function checkAndIndex(job: {
  name: string;
  entry: ServerEntry;
  target: string;
  path: string;
  cwd: string;
  opts: AddOptions;
  verb: "add" | "set";
}): Promise<AddResult> {
  const { name, entry, target, path, cwd, opts, verb } = job;
  // Everything from here on waits on the server. `npx -y some-big-package` can
  // spend minutes downloading on its first run, and saying nothing meanwhile
  // reads as a hang right after the config file visibly changed.
  opts.onProgress?.(`Saved ${name} to ${path}.`);
  opts.onProgress?.(
    entry.transport === "stdio" || isManaged(entry)
      ? `Starting ${name} to list what it offers. A first run can be slow while the command downloads…`
      : `Connecting to ${name} to list what it offers…`,
  );

  let client;
  let enumerated: Capability[] = [];
  let failure: string | undefined;
  try {
    client = await connect(entry);
    enumerated = await enumerateServer(entry, client);
  } catch (err) {
    failure = authHint(name, err, entry.transport === "http" ? entry.oauth : undefined);
  } finally {
    try {
      await client?.close();
    } catch {}
  }

  if (failure) {
    return {
      ok: false,
      name,
      target,
      path,
      message:
        verb === "add"
          ? `Registered ${name} in ${path}, but it did not answer: ${failure}`
          : `Saved the change to ${name} in ${path}, but it did not answer: ${failure}`,
    };
  }

  // Rebuild now rather than waiting out the TTL, so the very next search sees
  // it. A running serve process picks the same change up from the config file's
  // fingerprint.
  // What was just enumerated stands in for connecting to it a second time;
  // buildCatalog only uses it if the resolved entry is this exact server.
  opts.onProgress?.("Rebuilding the catalog…");
  const router = await Router.create({ cwd, force: true, reuse: { entry, capabilities: enumerated } });
  await router.close();
  const capabilities = enumerated.length;

  return {
    ok: true,
    name,
    target,
    path,
    capabilities,
    message:
      verb === "add"
        ? `Added ${name} → ${target}\n  ${capabilities} capabilities, registered in ${path}`
        : `Updated ${name} → ${target}\n  ${capabilities} capabilities, saved in ${path}`,
  };
}

export async function runRemove(name: string, cwd = process.cwd()): Promise<string> {
  const resolved = await resolveConfig(cwd);
  const { removed, path } = await removeServer(name, resolved.configPath);
  if (!removed) return `No server named "${name}" in ${path}.`;

  // A server the router started has no other owner; left running it would hold
  // its port with nothing in any config to explain why.
  const entry = resolved.servers.find((s) => s.name === name);
  if (isManaged(entry) && (await stopManaged(entry.url))) {
    return `Removed ${name} from ${path} and stopped the server it started.`;
  }

  // A server the router imports from a harness is not the router's to delete.
  // Saying so here is cheaper than the user discovering it on the next search.
  const stillImported = (await resolveConfig(cwd)).servers.some((s) => s.name === name);
  return stillImported
    ? `Removed ${name} from ${path}, but a harness still registers it — it will keep appearing. ` +
        `Add "${name}/*" to "exclude" to hide it entirely.`
    : `Removed ${name} from ${path}.`;
}
