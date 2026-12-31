/**
 * The `oauth` block of an http server entry, in the shape Claude Code reads
 * from `.mcp.json` and `~/.claude.json`.
 *
 * `clientSecret` is the one field Claude Code does not keep here — it puts the
 * secret in the system keychain, which is a store the router must not read. A
 * secret written in the config (ideally as `${VAR}`) is honoured instead.
 */
export type OAuthSettings = {
  /** A pre-registered OAuth client, for servers without dynamic registration. */
  clientId?: string;
  clientSecret?: string;
  /** Loopback port for the redirect, matching a pre-registered redirect URI. */
  callbackPort?: number;
  /** Authorization server metadata to use instead of the discovery chain. */
  authServerMetadataUrl?: string;
  /** Space-separated scopes to request, overriding whatever is advertised. */
  scopes?: string;
  /**
   * Extra query parameters for the authorize request, e.g. Google's
   * `access_type=offline`. Not something Claude Code reads; the parameters the
   * flow itself owns (see RESERVED_AUTHORIZE_PARAMS) are never taken from here.
   */
  authorizationParams?: Record<string, string>;
};

/**
 * Authorize-request parameters that belong to the flow. Letting a config set
 * them would let it redirect the code elsewhere, drop PKCE or the state check,
 * or widen the grant past what `login` reported asking for.
 */
export const RESERVED_AUTHORIZE_PARAMS: ReadonlySet<string> = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "resource",
]);

/**
 * A local process that serves an http entry's URL.
 *
 * Some servers only make sense as one long-lived HTTP process — Workspace MCP
 * holds its OAuth callback and token cache on a fixed port — yet every harness
 * runs its own router. With this block the first router that needs the server
 * launches it, detached, and every other one finds the port answering and
 * reuses it (see util/managed.ts).
 */
export type ManagedStart = {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** How long the port may take to start answering. Default 60. */
  readyTimeoutSec?: number;
  /**
   * Hash of the block as written, before `${VAR}` expansion. Routers started
   * from different environments expand the same config differently, and a key
   * taken after expansion would have them restarting each other's server.
   */
  key: string;
};

/** How a downstream MCP server is launched or reached. */
export type ServerSpec =
  | {
      transport: "stdio";
      command: string;
      args: string[];
      env?: Record<string, string>;
      cwd?: string;
      startupTimeoutSec?: number;
      /**
       * The command that signs this server in, e.g. ["railway", "login"]. A
       * local server holds its own credentials, so `autorouter login` runs this
       * rather than an OAuth flow. Read from the router's own config only.
       */
      login?: string[];
    }
  | {
      transport: "http";
      url: string;
      headers?: Record<string, string>;
      oauth?: OAuthSettings;
      /** Present when the router starts the server itself. Router config only. */
      start?: ManagedStart;
    };

export type ServerEntry = ServerSpec & {
  /** Stable id used in capability ids, e.g. "supabase". */
  name: string;
  /** Which adapter contributed it: "claude" | "codex" | "cursor" | "antigravity" | ... */
  origin: string;
  disabled?: boolean;
};

export type RawServerConfig = Omit<Partial<ServerSpec>, "start"> & {
  command?: string;
  args?: string[];
  url?: string;
  disabled?: boolean;
  enabled?: boolean;
  env?: Record<string, string>;
  /** With `url`: the command that serves it. Started once, shared by every client. */
  start?: {
    command: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    readyTimeoutSec?: number;
  };
};

export type SelectorConfig = {
  /**
   * "auto"    - MCP sampling if the host supports it, else the harness's own
   *             CLI in headless mode, else a directly configured provider,
   *             else no rerank.
   * "sampling"- only ask the host via sampling/createMessage.
   * "cli"     - only shell out to the harness CLI (`claude -p`, `codex exec`).
   * "api"     - only call the configured provider directly.
   * "off"     - never rerank; return raw index results.
   */
  mode?: "auto" | "sampling" | "cli" | "api" | "off";
  provider?: "anthropic" | "openai" | "openai-compatible" | "ollama" | "cli";
  model?: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  /**
   * Executable for the "cli" provider. Defaults to whichever harness the router
   * detected — the point is to reuse the login the user already has, so an
   * explicit value is only needed when the binary is not on PATH under its
   * usual name.
   */
  cliCommand?: string;
  /** How many index hits are handed to the selector. */
  candidates?: number;
  /** How many the selector may return. */
  maxResults?: number;
  timeoutMs?: number;
};

export type EmbeddingsConfig = {
  provider?: "voyage" | "openai" | "openai-compatible" | "ollama" | "none";
  model?: string;
  apiKeyEnv?: string;
  baseUrl?: string;
};

export type RouterConfig = {
  /** Harness configs to import servers from. */
  import: string[];
  /** Extra servers declared directly. */
  servers: Record<string, RawServerConfig>;
  /**
   * Servers that belong to one project, keyed by its absolute path.
   *
   * Adoption moves a project's private servers (Claude Code's
   * projects[<path>].mcpServers) here rather than into `servers`, so a server
   * registered for one repo is not suddenly reachable from every other.
   */
  projects?: Record<string, { servers?: Record<string, RawServerConfig> }>;
  /**
   * Folders searched for SKILL.md files. `~/…` and absolute ones are user
   * skills; a relative one is looked for in the working directory and each
   * parent up to the git root. The defaults cover Claude Code (`.claude`),
   * Codex (`.codex`), Antigravity (`~/.gemini/config`) and the folder several
   * agents share (`.agents`). Setting this replaces the defaults.
   */
  skillPaths: string[];
  /** Capability id globs that are never surfaced. */
  exclude: string[];
  /** Capability id globs that stay first-class in the host (never routed). */
  alwaysExpose: string[];
  /** Capability id globs requiring an explicit confirm:true on call. */
  confirm: string[];
  /**
   * Which instruction capabilities are republished as slash commands.
   *
   * "all"      - every skill, command and agent.
   * "commands" - plugin commands and agents only.
   * "none"     - just the search entry point.
   *
   * The prompt list is permanent context: the host fetches it once and carries
   * it for the session. Publishing every skill is what makes that expensive —
   * a single plugin shipping 141 skills costs ~11.5k tokens on every turn, for
   * slash commands the harness mostly still offers natively. Skills stay
   * searchable at any setting; only the /mcp__autorouter__<name> alias goes.
   */
  promptMode: "all" | "commands" | "none";
  /**
   * When a matched tool is promoted into the host's own tool list.
   *
   * "eager" - on every search hit, up to the budget.
   * "lazy"  - only after the tool has actually been called once.
   * "off"   - never; everything runs through call_capability.
   *
   * A promoted tool is permanent context for the rest of the session, so
   * promoting on search spends it on tools the model merely looked at. Lazy
   * spends it only on proven use, and the search result carries an inline
   * schema either way.
   */
  activation: "eager" | "lazy" | "off";
  /**
   * Move servers out of a harness config and behind the router automatically.
   *
   * Without this, installing a server is two steps — `claude mcp add foo` then
   * `autorouter adopt` — and forgetting the second leaves every one of that
   * server's schemas in your context, which is the cost the router exists to
   * remove. With it, the harness stays a working front door. Servers only:
   * skills and plugins are never touched unprompted.
   */
  autoAdopt: boolean;
  /**
   * Pick up the skills and `.mcp.json` servers of whichever repo the session is
   * in, and hide them from Claude Code through that repo's private
   * `.claude/settings.local.json`. Never edits a committed file, and only takes
   * `.mcp.json` servers Claude Code would itself run (see workspace/trust.ts).
   */
  autoAdoptProject: boolean;
  /**
   * Hours between checks for new commits to the repositories the router's own
   * skills came from (`autorouter skill add owner/repo`, or adopted from
   * `npx skills`) and its own plugins (`autorouter plugin install`). A running
   * `serve` checks in the background and brings what changed up to date. 0 turns
   * the check off; `autorouter skill update` and `plugin update` still work.
   */
  skillUpdateHours: number;
  /** Expose the add_server tool, letting the model register a server mid-session. */
  allowAddServer: boolean;
  selector: SelectorConfig;
  embeddings: EmbeddingsConfig;
  /** Fusion weight for the lexical score; embedding weight is 1 - this. */
  lexicalWeight: number;
  /** Seconds before the on-disk catalog is considered stale. */
  cacheTtlSec: number;
  /**
   * How often a running `serve` looks for a changed config, grant or reindex
   * request, in seconds. On a change it rebuilds and tells the host its tool
   * list moved, so a server added from a terminal or by another session shows
   * up without anyone searching first. 0 turns the watch off; changes are then
   * noticed on the next search or tool listing, as before.
   */
  watchSec: number;
  /**
   * Tool and resource results over this many tokens are not inlined.
   *
   * An inlined result is context for the rest of the session — re-read on
   * every later turn until compaction. Past this size the router saves it and
   * returns a short card (path, shape, sample rows) the model queries instead.
   */
  spillOverTokens: number;
  /** Per-capability thresholds keyed by id glob, e.g. {"mcp:linear/*": 8000}. 0 never spills. */
  spillOverrides: Record<string, number>;
  /** Where saved results go. Empty means <cache>/results. Never inside the working tree. */
  resultsDir: string;
  /**
   * How an oversized result is handed back.
   *
   * "file" - saved to resultsDir; the model greps/reads the file.
   * "page" - held in memory; fetched with call_capability({ id: "result:<handle>" }).
   * "auto" - file when the client is known to have file tools, else page.
   * "off"  - always inline, whatever the size.
   */
  resultsMode: "auto" | "file" | "page" | "off";
};

export const DEFAULT_CONFIG: RouterConfig = {
  import: ["claude", "codex", "cursor", "vscode", "antigravity", "plugins", "cmux"],
  servers: {},
  skillPaths: [
    "~/.claude/skills",
    ".claude/skills",
    "~/.config/skills",
    "~/.gemini/config/skills",
    "~/.agents/skills",
    ".agents/skills",
    "~/.codex/skills",
    ".codex/skills",
  ],
  exclude: [],
  alwaysExpose: [],
  confirm: [],
  promptMode: "commands",
  activation: "lazy",
  autoAdopt: true,
  autoAdoptProject: true,
  skillUpdateHours: 6,
  allowAddServer: false,
  selector: {
    mode: "auto",
    candidates: 30,
    maxResults: 8,
    timeoutMs: 20000,
  },
  embeddings: { provider: "none" },
  lexicalWeight: 0.5,
  cacheTtlSec: 60 * 60 * 6,
  watchSec: 5,
  spillOverTokens: 3000,
  spillOverrides: {},
  resultsDir: "",
  resultsMode: "auto",
};
