import { RESERVED_AUTHORIZE_PARAMS } from "../types.ts";
import type { OAuthSettings, ServerEntry, ServerSpec } from "../types.ts";
import { absPath } from "../../util/paths.ts";

/** The shape every harness uses for a stdio/http MCP server entry. */
export type RawServer = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  type?: string;
  transport?: string;
  disabled?: boolean;
  /** Codex's spelling, which `adopt` copies through verbatim. */
  enabled?: boolean;
  startup_timeout_sec?: number;
  startupTimeoutSec?: number;
  /** Sign-in command for a stdio server: an argv, or one whitespace-split string. */
  login?: string | string[];
  /** Claude Code's OAuth block for an http server. See OAuthSettings. */
  oauth?: {
    clientId?: unknown;
    clientSecret?: unknown;
    callbackPort?: unknown;
    authServerMetadataUrl?: unknown;
    scopes?: unknown;
    authorizationParams?: unknown;
  };
};

/**
 * Harness configs are written expecting shell-style expansion — the Datadog
 * plugin ships `https://${DD_MCP_DOMAIN:-mcp.datadoghq.com}/v1/mcp`. Passing
 * that through verbatim yields an unparseable URL, so expand `${VAR}` and
 * `${VAR:-default}` the way the harnesses themselves do. An unset variable with
 * no default is left intact rather than blanked, so the failure is legible.
 */
export function expandEnv(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name, fallback) => {
    const value = process.env[name];
    if (value !== undefined && value !== "") return value;
    return fallback ?? whole;
  });
}

function expandMap(m: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!m) return undefined;
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, expandEnv(String(v))]));
}

/**
 * Same, but drops keys that expanded to nothing.
 *
 * Harness configs habitually declare credential headers with an empty default —
 * Datadog ships `"DD_API_KEY": "${DD_API_KEY:-}"`. Sending `DD_API_KEY: ""` is
 * not the same as not sending it: a server that branches on the header's
 * presence will take the API-key path with an empty key and reject the request,
 * instead of falling through to the OAuth bearer token we do have. Header
 * absence is the accurate encoding of "no such credential".
 */
function expandHeaders(m: Record<string, string> | undefined): Record<string, string> | undefined {
  const expanded = expandMap(m);
  if (!expanded) return undefined;
  const kept = Object.entries(expanded).filter(([, v]) => v !== "");
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * Normalizes the several near-identical server shapes (Claude's mcpServers,
 * Cursor's mcpServers, VS Code's servers, Codex's [mcp_servers.*]) into one.
 * Returns null when the entry is too malformed to launch.
 */
export function normalizeServer(
  name: string,
  raw: RawServer,
  origin: string,
): ServerEntry | null {
  if (!raw || typeof raw !== "object") return null;
  // Codex writes `enabled = false` rather than `disabled = true`. Reading only
  // the latter launched every server Codex had switched off — including the
  // ChatGPT desktop app itself, which the Codex app registers as `cua_repl`.
  const disabled = raw.disabled === true || raw.enabled === false;

  if (raw.url) {
    return {
      name,
      origin,
      disabled,
      transport: "http",
      url: expandEnv(raw.url),
      headers: expandHeaders(raw.headers),
      oauth: oauthSettings(raw.oauth),
    };
  }

  if (!raw.command) return null;
  return {
    name,
    origin,
    disabled,
    transport: "stdio",
    command: expandEnv(raw.command),
    args: Array.isArray(raw.args) ? raw.args.map((a) => expandEnv(String(a))) : [],
    env: expandMap(raw.env),
    cwd: raw.cwd ? absPath(raw.cwd) : undefined,
    startupTimeoutSec: raw.startup_timeout_sec ?? raw.startupTimeoutSec,
    login: loginCommand(raw.login, origin),
  };
}

/**
 * Reads an entry's `oauth` block, keeping only the fields that hold something.
 *
 * Lenient about the value types because these blocks are hand-written: a port
 * quoted as a string and scopes given as an array both mean what they obviously
 * mean. Anything unusable is dropped rather than passed on, so the rest of the
 * router can treat a present field as a valid one. The metadata URL is the
 * exception — it is kept as written and checked where it is used, because a
 * rejected URL deserves an error naming it, not a silent fall back to discovery.
 */
export function oauthSettings(raw: RawServer["oauth"]): OAuthSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? expandEnv(v.trim()) : undefined);
  const out: OAuthSettings = {};

  const clientId = text(raw.clientId);
  if (clientId) out.clientId = clientId;
  const clientSecret = text(raw.clientSecret);
  if (clientSecret) out.clientSecret = clientSecret;

  const port = typeof raw.callbackPort === "string" ? Number(raw.callbackPort.trim() || NaN) : raw.callbackPort;
  if (typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536) out.callbackPort = port;

  const metadataUrl = text(raw.authServerMetadataUrl);
  if (metadataUrl) out.authServerMetadataUrl = metadataUrl;

  // RFC 6749 §3.3 is space-separated, which is what Claude Code documents. An
  // array or commas are the same list written by someone thinking in JSON.
  const scopes = (Array.isArray(raw.scopes) ? raw.scopes.map(String).join(" ") : (text(raw.scopes) ?? ""))
    .split(/[\s,]+/)
    .filter(Boolean);
  if (scopes.length) out.scopes = [...new Set(scopes)].join(" ");

  // Values are query-string text, so a number or boolean written as JSON means
  // its spelling. Reserved names are dropped here rather than at use, so
  // nothing downstream ever holds a block that claims to set them.
  if (raw.authorizationParams && typeof raw.authorizationParams === "object" && !Array.isArray(raw.authorizationParams)) {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw.authorizationParams)) {
      const name = key.trim();
      if (!name || RESERVED_AUTHORIZE_PARAMS.has(name.toLowerCase())) continue;
      const v = typeof value === "number" || typeof value === "boolean" ? String(value) : text(value);
      if (v) params[name] = v;
    }
    if (Object.keys(params).length) out.authorizationParams = params;
  }

  return Object.keys(out).length ? out : undefined;
}

/**
 * The sign-in command an entry declares, or undefined.
 *
 * Honoured from the router's own config and nowhere else. A repo's `.mcp.json`
 * is approved by pinning its exact command and args (see workspace/trust.ts),
 * and a `login` key sits outside that pin — reading it from there would let a
 * repository choose what `autorouter login` executes.
 */
function loginCommand(raw: unknown, origin: string): string[] | undefined {
  if (origin !== "config" && origin !== "config:project") return undefined;
  const argv = typeof raw === "string" ? raw.trim().split(/\s+/) : Array.isArray(raw) ? raw.map(String) : [];
  const expanded = argv.filter(Boolean).map(expandEnv);
  return expanded.length ? expanded : undefined;
}

/**
 * True when a server entry would launch this router again. Importing the
 * router's own registration from a harness config is the common case and
 * causes infinite recursion, so every adapter's output is filtered by this.
 */
export function isSelfReference(entry: ServerEntry): boolean {
  if (entry.transport !== "stdio") return false;
  // Match the entrypoint the command would actually launch, not any path that
  // happens to contain the project name — a fixture or test file living inside
  // this repo is a legitimate downstream server.
  const candidates = [entry.command, ...entry.args.filter((a) => !a.startsWith("-"))];
  for (const raw of candidates) {
    const base = (raw.split("/").pop() ?? raw).toLowerCase();
    const stem = base.replace(/\.(ts|js|mjs|cjs)$/, "");
    if (stem === "autorouter" || stem === "autorouter-mcp" || stem === "mcp-router") return true;
    // "npx autorouter serve" / "bun run .../autorouter/src/cli.ts"
    if (stem === "cli" || stem === "index") {
      const dirs = raw.toLowerCase().split("/");
      if (dirs.some((d) => d === "autorouter" || d === "autorouter-mcp" || d === "auto-select-plugin")) {
        return true;
      }
    }
  }
  return false;
}

export function specKey(s: ServerSpec): string {
  return s.transport === "http"
    ? `http:${s.url}`
    : `stdio:${s.command} ${s.args.join(" ")}`;
}
