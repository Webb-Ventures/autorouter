import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { ServerEntry } from "../../config/types.ts";
import { backgroundAuth, clearScopeChallenge, recordScopeChallenge } from "../../config/oauth.ts";
import type { Capability } from "../types.ts";
import { estimateTokens } from "../types.ts";
import { regularAppFor } from "../../util/macApp.ts";
import { serializeRefresh } from "../../config/refresh.ts";
import { ensureManaged, isManaged } from "../../util/managed.ts";
import { descendants, reap } from "../../util/proc.ts";

const CLIENT_INFO = { name: "autorouter", version: "0.1.0" };
const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * For a server a package runner starts. `npx pkg@latest` asks the registry on
 * every launch and `bunx`/`uvx` download whenever their copy is missing or
 * stale, so the first answer can be well past 30s — firebase-tools routinely
 * was, more so with several sessions indexing at once — and the timeout then
 * sat in the catalog as the server's error until the next reindex.
 */
const PACKAGE_RUNNER_TIMEOUT_MS = 90_000;

/** Whether a command line runs a package that may be fetched on launch. */
export function runsFetchedPackage(command: string, args: string[] = []): boolean {
  const program = (command.split(/[\\/]/).pop() ?? command).replace(/\.(cmd|exe)$/i, "");
  if (program === "npx" || program === "bunx" || program === "uvx" || program === "pnpx") return true;
  if (program === "npm") return args[0] === "exec" || args[0] === "x";
  if (program === "bun") return args[0] === "x";
  if (program === "pnpm" || program === "yarn") return args[0] === "dlx";
  if (program === "uv") return args[0] === "tool" && args[1] === "run";
  return false;
}

/**
 * How long connect() waits for a server's initialize answer. A configured
 * startupTimeoutSec wins; otherwise the caller's timeout, else a default that
 * allows for a package runner's download.
 */
export function startupTimeoutMs(
  entry: ServerEntry,
  timeoutMs: number | undefined,
  interactive = false,
): number {
  const stdio = entry.transport === "stdio";
  const base =
    timeoutMs ??
    (stdio && runsFetchedPackage(entry.command, entry.args) ? PACKAGE_RUNNER_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
  const startup = stdio && entry.startupTimeoutSec ? entry.startupTimeoutSec * 1000 : 0;
  return interactive ? Math.max(base, startup) : startup || base;
}

export async function connect(
  entry: ServerEntry,
  timeoutMs?: number,
  opts: {
    /**
     * Someone is watching: a stdio server's stderr goes to the terminal, and
     * `timeoutMs` is a floor rather than something startupTimeoutSec replaces.
     * `autorouter login` uses this so a server that signs in on first run can
     * print its URL and wait for a human.
     */
    interactive?: boolean;
  } = {},
): Promise<Client> {
  // Checked here rather than at config time because every path that spawns a
  // server — serve, re-index, adopt's probe, add — funnels through connect().
  if (entry.transport === "stdio") {
    const app = await regularAppFor(entry.command, entry.cwd);
    if (app) {
      throw new Error(
        `not launching ${entry.name}: its command opens the ${app} app rather than starting an MCP server`,
      );
    }
  }

  // An http entry the router launches itself: have it answering first. Here for
  // the same reason as the check above — one place every caller goes through.
  if (isManaged(entry)) await ensureManaged(entry);

  const client = new Client(CLIENT_INFO, { capabilities: {} });
  const transport =
    entry.transport === "http" ? httpTransport(entry) : stdioTransport(entry, opts.interactive);

  const timeout = startupTimeoutMs(entry, timeoutMs, opts.interactive);

  try {
    // The SDK applies its own 60s limit to the initialize request unless told
    // otherwise, which silently capped any longer startup_timeout_sec.
    await withTimeout(client.connect(transport, { timeout }), timeout, `connect to ${entry.name}`);
  } catch (err) {
    // A timed-out stdio server is still running; closing the transport is what
    // stops it, and nothing else holds a reference to do so later.
    await transport.close().catch(() => {});
    throw err;
  }
  return client;
}

function stdioTransport(entry: Extract<ServerEntry, { transport: "stdio" }>, interactive = false) {
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    cwd: entry.cwd,
    // Inherit the parent env so PATH-dependent commands (uvx, npx) resolve,
    // which is the single most common cause of stdio servers failing to start.
    env: { ...(process.env as Record<string, string>), ...(entry.env ?? {}) },
    stderr: interactive ? "inherit" : "pipe",
  });
  // Piped so a server's logging stays out of the router's own stderr, but a
  // pipe nobody reads fills up: once it does, a chatty server blocks on its
  // next log line and stops answering. Discard as it arrives.
  transport.stderr?.on("data", () => {});
  // The SDK's close() signals only the process it spawned. Behind a package
  // runner that is a launcher: `npx pkg` is npm, which runs the package's bin
  // in a child of its own, and killing npm reparents that child to init, still
  // running. Each reconnect then left one behind (firebase-tools: ~160 MB a
  // time, with every session's router reconnecting it). So the whole tree is
  // noted while the root still links it, and whatever outlives close() stopped.
  const close = transport.close.bind(transport);
  transport.close = async () => {
    const root = transport.pid;
    const tree = root ? await descendants(root) : [];
    await close();
    await reap(tree);
  };
  return transport;
}

function httpTransport(entry: Extract<ServerEntry, { transport: "http" }>) {
  const url = new URL(entry.url);
  // Several of the heaviest servers (Datadog, Supabase, Linear) carry no
  // credentials in their config at all — the header values expand to empty and
  // the real grant is an OAuth token the harness holds privately. The router
  // holds its own grant instead, which also makes it work under Codex and
  // Cursor, where there is no harness token to fall back on.
  const init = {
    ...(entry.headers ? { requestInit: { headers: entry.headers } } : {}),
    authProvider: backgroundAuth(entry.name, undefined, entry.oauth),
    fetch: serializeRefresh(entry.name, scopeAwareFetch(entry.name)),
  };
  return /\/sse\/?$/.test(url.pathname)
    ? new SSEClientTransport(url, init)
    : new StreamableHTTPClientTransport(url, init);
}

/**
 * Passes every response through untouched, noting the ones that carry an
 * `insufficient_scope` challenge.
 *
 * The transport swallows a 403 whole — it retries internally and throws a
 * message naming neither the scope nor the tool. This is the only point where
 * the challenge is still intact, so the header is recorded here and read back
 * by authHint() once the error surfaces.
 */
function scopeAwareFetch(server: string): FetchLike {
  return async (url, init) => {
    const res = await fetch(url, init);
    if (res.status === 403) recordScopeChallenge(server, res.headers.get("www-authenticate"));
    else if (res.ok) clearScopeChallenge(server);
    return res;
  };
}

export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Enumerates everything a server offers. Each list endpoint is paginated via
 * nextCursor — Claude Code itself only ever requests the first page, which is
 * why gateways with >30 tools appear truncated there. The router follows the
 * whole chain so its catalog is complete.
 */
export async function enumerateServer(
  entry: ServerEntry,
  client: Client,
): Promise<Capability[]> {
  const out: Capability[] = [];
  const caps = client.getServerCapabilities() ?? {};

  if (caps.tools) {
    for (const tool of await pageThrough((cursor) => client.listTools({ cursor }), "tools", true)) {
      const t = tool as any;
      out.push({
        id: `mcp:${entry.name}/${t.name}`,
        kind: "tool",
        name: t.name,
        server: entry.name,
        title: t.title ?? t.annotations?.title,
        description: t.description ?? "",
        keywords: [entry.name, ...splitIdentifier(t.name), ...schemaKeywords(t.inputSchema)],
        inputSchema: t.inputSchema,
        approxTokens: estimateTokens(t.name, t.description, t.inputSchema),
      });
    }
  }

  if (caps.prompts) {
    for (const prompt of await pageThrough((cursor) => client.listPrompts({ cursor }), "prompts")) {
      const p = prompt as any;
      out.push({
        id: `prompt:${entry.name}/${p.name}`,
        kind: "prompt",
        name: p.name,
        server: entry.name,
        title: p.title,
        description: p.description ?? "",
        keywords: [entry.name, ...splitIdentifier(p.name)],
        inputSchema: p.arguments ? { arguments: p.arguments } : undefined,
        approxTokens: estimateTokens(p.name, p.description),
      });
    }
  }

  if (caps.resources) {
    for (const res of await pageThrough((cursor) => client.listResources({ cursor }), "resources")) {
      const r = res as any;
      out.push({
        id: `resource:${entry.name}/${r.name ?? r.uri}`,
        kind: "resource",
        name: r.name ?? r.uri,
        server: entry.name,
        description: r.description ?? `Resource ${r.uri}`,
        keywords: [entry.name, ...splitIdentifier(r.name ?? "")],
        uri: r.uri,
        approxTokens: estimateTokens(r.name, r.description, r.uri),
      });
    }
  }

  return out;
}

async function pageThrough<K extends "tools" | "prompts" | "resources">(
  fetchPage: (cursor?: string) => Promise<any>,
  key: K,
  /** Fail rather than return nothing when the first page cannot be fetched. */
  required = false,
): Promise<any[]> {
  const items: any[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  for (let i = 0; i < 50; i++) {
    let page: any;
    try {
      page = await fetchPage(cursor);
    } catch (err) {
      // -32601: the server declared the capability but does not implement the
      // list. Anything else on the first page of tools is a real failure (a
      // timeout, a 403), and swallowing it cached the server as having no
      // tools, with no error to show for it, until the TTL ran out.
      if (required && !items.length && (err as { code?: number })?.code !== -32601) throw err;
      break;
    }
    items.push(...(page?.[key] ?? []));
    cursor = page?.nextCursor;
    if (!cursor || seenCursors.has(cursor)) break;
    seenCursors.add(cursor);
  }
  return items;
}

/** "execute_sql" -> ["execute","sql"]; "listDeployments" -> ["list","deployments"] */
export function splitIdentifier(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}

/** Property names carry real signal ("dashboard_id" implies dashboards). */
function schemaKeywords(schema: any): string[] {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return [];
  return Object.keys(props).flatMap(splitIdentifier).slice(0, 40);
}
