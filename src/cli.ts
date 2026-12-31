#!/usr/bin/env node
import { Router, CapabilityError } from "./router.ts";
import { serve } from "./server/index.ts";
import { runDaemon } from "./daemon/index.ts";
import { join } from "node:path";
import { cliLaunch, installRelay, refreshRelay, relayDir, relayPlatform, RELAY_NAME } from "./util/relay.ts";
import { switchEntries, type Switched } from "./cli/relay.ts";
import { runInit, HARNESS_CHOICES, isHarness, type Harness } from "./cli/init.ts";
import { runDoctor } from "./cli/doctor.ts";
import { runAudit } from "./cli/audit.ts";
import { runAdopt, runRestore } from "./cli/adopt.ts";
import type { SkillMode } from "./cli/adoptExtras.ts";
import { runAdd, runRemove } from "./cli/add.ts";
import { runLogin, summarizeScopes } from "./cli/login.ts";
import { detectInstall, entryPath, runUpdate } from "./cli/update.ts";
import { runSet } from "./cli/set.ts";
import { runRefresh } from "./cli/refresh.ts";
import { countListed, outcomeLine, runInstall } from "./cli/install.ts";
import { clearAuth, hasAuth, readAuth } from "./config/oauth.ts";
import { resolveConfig, type ResolvedConfig } from "./config/resolve.ts";
import type { ServerEntry } from "./config/types.ts";
import { renderCapability, renderRouteResult, oneLine } from "./server/render.ts";
import type { CapabilityKind } from "./catalog/types.ts";
import { loadCatalog, requestReindex } from "./catalog/build.ts";
import { tuneConnectionRacing } from "./util/net.ts";
import { absPath, claudeInstall, discoverClaudeInstalls, installLabel, type ClaudeInstall } from "./util/paths.ts";
import { existsSync } from "node:fs";
import { ask } from "./util/ask.ts";
import { runStreaming, which } from "./util/proc.ts";
import { ensureManaged, isManaged, managedLogPath, stopManaged, type ManagedEntry } from "./util/managed.ts";
import { workspaceRoot } from "./workspace/root.ts";
import { cmdAdoptProject, cmdApprove, cmdRepair, cmdRestoreProject, projectFlag } from "./cli/project.ts";
import { cmdPlugin } from "./cli/plugin.ts";
import { cmdSkill } from "./cli/skill.ts";

const VERSION = "0.3.18";

const USAGE = `autorouter — one search tool instead of every tool

  autorouter serve                     Run as an MCP server over stdio (default)
  autorouter search <query>            Find capabilities for a request
  autorouter describe <id>             Show a capability's schema or instructions
  autorouter call <id> [--args JSON]   Invoke a capability
  autorouter list [--kind K]           List everything in the catalog
  autorouter reindex                   Rebuild the catalog now
  autorouter doctor                    Show what is reachable and what it saves
  autorouter audit                     The real context bill from Claude Code
                                       transcripts: what fills the window, and
                                       the compaction window that costs least.
                                       --days N, --project DIR, --json
  autorouter update                    Upgrade via the package manager that
                                       installed this copy. --check to look
                                       without installing.
  autorouter update <server...>        Update servers instead: fetch the newest
                                       release where the launcher allows (uvx,
                                       npx, bunx), restart the ones the router
                                       runs, and have every session reconnect.
                                       --servers for all of them
  autorouter login [server]            Authorize an OAuth server (opens a browser,
                                       or prints a code on a headless box);
                                       with no argument, lists what needs one
  autorouter login <server> -- <cmd>   Sign a local (stdio) server in with its
                                       own command (-- railway login), then
                                       check it starts. Without -- <cmd>, uses
                                       the server's "login" config key, or just
                                       starts it in the foreground so a
                                       first-run browser sign-in can finish
  autorouter logout <server>           Forget a stored grant
  autorouter add <name> --url URL      Register a server with the router directly
  autorouter add <name> -- <cmd> ...   Same, for a stdio server
  autorouter add --json '<snippet>'    Same, from a pasted mcpServers block
  autorouter add <name> --url URL -- <cmd> ...
                                       A local http server the router starts
                                       itself: launched once, on first use, and
                                       shared by every session. --env K=V
                                       (repeatable), --cwd DIR, --ready-timeout S
  autorouter set <name> [changes]      Change a registered server and keep the
                                       rest of its entry: --url, --env K=V,
                                       --unset-env K, --header K=V,
                                       --unset-header K, --cwd, --ready-timeout,
                                       -- <cmd> ... for a new command line, or
                                       --json '{"oauth":{"clientId":"…"}}' to
                                       merge any field (null removes it)
  autorouter start <name>              Start a server the router runs now,
                                       rather than on its first use
  autorouter stop <name>               Stop a server the router started; the
                                       next use starts it again
  autorouter remove <name>             Unregister one
  autorouter skill add <path...>       Give the router a skill of its own: a
                                       folder holding a SKILL.md, a folder of
                                       those, or one Markdown file. Every
                                       project and harness can search it, and it
                                       is kept in ~/.autorouter, so no repo and
                                       no harness config changes. --project
                                       keeps it to this project; --link points
                                       at the original rather than copying it;
                                       --force replaces one of the same name
  autorouter skill add <owner/repo...> The same from a git repository:
                                       owner/repo[/folder], owner/repo@skill, a
                                       GitHub link or any git URL (#ref for a
                                       branch, tag or commit). --skill a,b for
                                       some of its skills, --ref R, --no-update.
                                       Kept up to date in the background
                                       (skillUpdateHours, default 6)
  autorouter skill update [name...]    Check those repositories now (--check
                                       only reports; --force replaces local edits)
  autorouter skill adopt [name...]     Move what \`npx skills\` installed globally
                                       behind the router: out of every agent's
                                       skill folder, kept up to date from its
                                       repository. --dry-run, --restore to undo
  autorouter skill list                The router's own skills: shared, and
                                       this project's
  autorouter skill remove <name...>    Take one out (--project for a project's)
  autorouter skill dir                 Print the folder they are kept in
                                       (--project for this project's). A skill
                                       folder put there by hand works the same
  autorouter plugin marketplace add <source>
                                       Add a Claude Code plugin marketplace to
                                       the router: owner/repo (@ref), a git URL
                                       (#ref), a folder, or the URL of a
                                       marketplace.json. Also: list, update,
                                       remove <name>
  autorouter plugin install <plugin[@marketplace]...>
                                       Install a plugin from one into the router
                                       alone, so there is nothing to adopt: its
                                       MCP servers, skills, commands and agents.
                                       Starts its servers once and says which
                                       need a sign-in. --marketplace <source>
                                       adds that first; --config KEY=VALUE sets
                                       an option the plugin asks for
  autorouter plugin update [plugin...] Bring them up to date now (--check only
                                       reports). Otherwise done in the
                                       background, as for skills
  autorouter plugin list               Installed ones; --available for all the
                                       marketplaces offer
  autorouter plugin remove <plugin...> Take one out, with the data it saved
                                       (--keep-data to keep that)
  autorouter install [server...]       Set up every server the router's config
                                       already lists (one copied from another
                                       machine, say): start each once so its
                                       command downloads what it needs, and
                                       report what was installed, what needs a
                                       sign-in and what was skipped and why (a
                                       command not on this machine, a server
                                       marked "enabled": false, an unset
                                       variable). --dry-run to only report
  autorouter init --target <harness>   Register with claude|codex|cursor|vscode|
                                       antigravity. When the config already
                                       lists servers, offers to install them
                                       (--install to do so without asking).
                                       On Linux and macOS the harness runs the
                                       relay, which shares one daemon between
                                       sessions; --no-relay runs \`serve\` per
                                       session instead
  autorouter relay [--dry-run]         Switch harness entries registered before
                                       the relay (they run \`serve\`) to it, in
                                       every harness config. Only command and
                                       args change. --off switches them back
  autorouter adopt --target <harness>  Move that harness's other MCP servers —
                                       and, on Claude Code, its skills and
                                       plugins — behind the router. This is what
                                       removes them from context. --dry-run to
                                       preview.
  autorouter restore --target <harness> Undo the most recent adopt
                                       (Claude Code: per install, see
                                       --config-dir / --all-claude-dirs)
  autorouter adopt --project [dir]     Route this repo's .mcp.json servers and
                                       skills, hiding them from Claude Code via
                                       its settings.local.json. serve does this
                                       automatically for the repo it runs in.
  autorouter restore --project [dir]   Take back exactly what that added
  autorouter approve [server...]       Let the router launch these .mcp.json
                                       stdio servers (default: all unapproved)
  autorouter repair [--apply]          Put back repo servers that older adopt
                                       versions moved into the global config

Options
  --raw          search: skip the selector model, show index ranking
  --url URL      add: an http server
  --command C    add: a stdio server (or put the command after a bare --)
  --json SNIPPET add: a pasted {"mcpServers": {...}} block or a bare entry
                 set: the fields to change, merged into the entry
  --env K=V      add, set: environment for the command; repeat for more. Write
                 K='\${K}' to read it from the environment at launch instead
                 of storing the value
  --header K=V   add, set: an http header sent to the server; repeat for more
  --unset-env K, --unset-header K
                 set: remove one; repeat for more
  --cwd DIR      add: working directory for the command
  --ready-timeout S  add: seconds a started http server may take to answer
                 (default 60)
  --kind K       restrict to tool|skill|prompt|resource|command|agent
  --server S     restrict to one provider
  --limit N      max results
  --json         machine-readable output
  --days N       audit: only transcripts modified in the last N days (default 14)
  --yes          init/adopt: do not prompt (init then installs nothing unless
                 --install is given too)
  --install      init: also run \`autorouter install\` for the servers the
                 config lists, without asking
  --no-relay     init: register \`serve\`, one router per session, not the relay
  --off          relay: switch relay entries back to \`serve\`
  --project [D]  adopt/restore/approve: act on repo D (default: current dir)
                 audit: only sessions started in D
                 skill: the skills of project D only, not the shared ones
  --link         skill add: link to the original, so edits to it are seen
  --skill S      skill add <repo>: only these skills from it (comma-separated)
  --ref R        skill add <repo>: branch or tag to follow; a commit pins it
  --no-update    skill add <repo>, plugin marketplace add: leave it out of the
                 background update check
  --marketplace S  plugin install: add this marketplace first and install from it
  --config K=V   plugin install: set an option of the plugin; repeat for more
  --restore      skill adopt: put back what the last adoption took from npx skills
  --apply        repair: make the changes (default is a dry run)
  --dry-run      adopt: show what would move, change nothing
                 update: print the upgrade command without running it
  --check        update: report the available version, install nothing
                 skill update: report which repositories have new commits
                 plugin update: report which plugins have a newer version
  --force        adopt: proceed even if a server is unreachable
                 skill add: replace a skill of the same name
  --keep S       adopt: leave server S registered in the harness (comma-separated)
  --keep-skill S adopt: leave skill S loaded (comma-separated)
  --keep-plugin P adopt: leave plugin P enabled (comma-separated)
  --servers-only adopt: move MCP servers only; leave skills and plugins loaded
  --skill-mode M adopt: name-only (default; Claude and /name can still invoke it)
                 | user-invocable-only (Claude cannot invoke it) | off
  --config-dir D adopt/restore --target claude: act on the Claude Code install
                 in D (repeatable or comma-separated). Default: the active one,
                 $CLAUDE_CONFIG_DIR or ~/.claude
  --all-claude-dirs adopt/restore --target claude: every ~/.claude* dir with a
                 settings.json or .claude.json. Each gets its own backup.
  --port N       login: loopback callback port (default 33418; keep it stable)
  --client-id ID login: use a pre-registered OAuth client (servers without RFC 7591)
  --client-secret S  login: its secret, if it is a confidential client
                 Both, with the callback port and scopes, can live in the
                 server entry instead: "oauth": { "clientId", "clientSecret",
                 "callbackPort", "authServerMetadataUrl", "scopes",
                 "authorizationParams" }
  --read-only    login: request only the scopes that cannot mutate anything
  --all-scopes   login: request everything the server advertises, dropping
                 any narrowing the previous grant carried
  --scopes S     login: request exactly these scopes (comma or space separated)
  --list-scopes  login: show what the server offers, authorize nothing
  --no-reindex   login: skip the reindex that otherwise follows a new grant
  --device       login: RFC 8628 — print a code to enter on another device and
                 poll for the result. No browser or open port needed here.
  --manual       login: print the authorization URL, then read the redirect you
                 paste back. Works where the provider has no device endpoint.

\`add\` registers behind the router, so a new server never enters your context.
Servers added to a harness the normal way (\`claude mcp add\`) are moved behind
it automatically; set "autoAdopt": false to keep that manual. A repo's own
.mcp.json servers and .claude/skills are routed for that repo only, without
editing anything committed; set "autoAdoptProject": false to keep that manual.

Servers like Datadog and Supabase hold no credentials in their config — the
working token is an OAuth grant the harness keeps privately. The router obtains
its own grant instead of borrowing one, so \`autorouter login <server>\` is a
one-time step before those can be adopted. Local (stdio) servers keep their own
credentials; \`login\` runs their sign-in command in your terminal instead.

Claude paths follow CLAUDE_CONFIG_DIR as Claude Code does: settings.json,
skills, plugins and transcripts come from that dir, and so does .claude.json
(the default install keeps it at ~/.claude.json instead).
`;

async function main(argv: string[]): Promise<number> {
  // Every command below can reach a downstream HTTP server, so this belongs
  // ahead of the dispatch rather than inside serve().
  tuneConnectionRacing();

  const { command, positionals, flags, rest, repeated } = parseArgs(argv);

  switch (command) {
    case undefined:
    case "serve":
      // CLAUDE_PROJECT_DIR beats the spawn cwd; roots/list, once the host
      // answers it, beats both (see serve()).
      await serve({ cwd: workspaceRoot() });
      return 0;

    case "daemon": {
      // Started by the relay, which names the socket; see src/daemon.
      if (typeof flags.socket !== "string" || !flags.socket) {
        console.error("autorouter daemon is started by the relay: --socket <path> is required");
        return 1;
      }
      // A package upgrade brings a new relay build; sessions pick it up from here.
      await refreshRelay(VERSION).catch(() => {});
      const idleSec = flags["idle-sec"] !== undefined ? Number(flags["idle-sec"]) : undefined;
      return await runDaemon({ socket: flags.socket, idleSec });
    }

    case "relay":
      return await cmdRelay(flags);

    case "search":
      return await cmdSearch(positionals.join(" "), flags);

    case "describe":
      return await cmdDescribe(positionals[0], flags);

    case "call":
      return await cmdCall(positionals[0], flags);

    case "list":
      return await cmdList(flags);

    case "reindex":
      await cmdReindex();
      return 0;

    case "doctor":
      console.log(await runDoctor(process.cwd()));
      return 0;

    case "audit": {
      const days = flags.days === "all" ? undefined : (num(flags.days) ?? 14);
      const project = typeof flags.project === "string" && flags.project ? absPath(flags.project) : undefined;
      console.log(await runAudit({ days, project, json: Boolean(flags.json) }));
      return 0;
    }

    case "update":
    case "upgrade": {
      if (positionals.length || flags.servers) return await cmdRefresh(positionals, flags, rest, repeated);
      const result = await runUpdate({
        current: VERSION,
        check: Boolean(flags.check),
        dryRun: Boolean(flags["dry-run"]),
        force: Boolean(flags.force),
      });
      console.log(result.message);
      // The new build knows about entries the old one did not, so it is the
      // one asked: it offers to move `serve` registrations to the relay.
      if (result.updated) {
        await runStreaming(process.execPath, [entryPath(), "relay", "--offer"]).catch(() => null);
      }
      return result.ok ? 0 : 1;
    }

    case "init":
      return await cmdInit(flags);

    case "install":
      return await cmdInstall(positionals, Boolean(flags["dry-run"]));

    case "login":
      return await cmdLogin(positionals[0], flags, rest);

    case "logout":
      return await cmdLogout(positionals[0]);

    case "add":
      return await cmdAdd(positionals[0], flags, rest, repeated);

    case "set":
    case "edit":
      return await cmdSet(positionals[0], flags, rest, repeated);

    case "start":
      return await cmdStart(positionals[0]);

    case "stop":
      return await cmdStop(positionals[0]);

    case "remove":
    case "rm":
      return await cmdRemove(positionals[0]);

    case "skill":
    case "skills":
      return await cmdSkill(positionals, flags, repeated);

    case "plugin":
    case "plugins":
      return await cmdPlugin(positionals, flags, repeated);

    case "adopt": {
      const root = projectFlag(flags);
      if (root) return await cmdAdoptProject(root, Boolean(flags["dry-run"]));
      return await cmdAdopt(flags);
    }

    case "approve":
      return await cmdApprove(positionals, flags);

    case "repair":
      return await cmdRepair(flags);

    case "restore": {
      const root = projectFlag(flags);
      if (root) return await cmdRestoreProject(root);
      return await cmdRestore(flags);
    }

    case "version":
    case "--version":
    case "-v":
      console.log(`autorouter ${VERSION}`);
      return 0;

    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;

    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      return 1;
  }
}

/**
 * The entry `start` and `stop` act on: one the router runs itself. Null, with
 * the reason printed, for anything else.
 */
async function managedEntry(name: string | undefined, verb: "start" | "stop"): Promise<ManagedEntry | null> {
  if (!name) {
    console.error(`Usage: autorouter ${verb} <name>`);
    return null;
  }
  const entry = (await resolveConfig()).servers.find((s) => s.name === name);
  if (isManaged(entry)) return entry;
  console.error(
    entry
      ? `${name} has no "start" block, so the router does not run it. ` +
          (entry.transport === "stdio"
            ? "A stdio server is launched for each call that needs it."
            : `Give it one with: autorouter add ${name} --url ${entry.url} -- <command> <args…>`)
      : `No server named "${name}".`,
  );
  return null;
}

/**
 * Starts a managed server ahead of its first use.
 *
 * Nothing requires this: any call to the server starts it. It exists for the
 * case where that first call is the wrong moment to find out it does not boot
 * — a missing credential, a port already taken — and for bringing it back
 * after `stop`.
 */
async function cmdStart(name: string | undefined): Promise<number> {
  const entry = await managedEntry(name, "start");
  if (!entry) return 1;
  const command = [entry.start.command, ...entry.start.args].join(" ");
  try {
    const outcome = await ensureManaged(entry, {
      // stderr, so stdout carries only the result line.
      onLaunch: (restart) =>
        console.error(`${restart ? "Restarting" : "Starting"} ${entry.name}: ${command}\n  Waiting for ${entry.url}…`),
    });
    console.log(
      outcome === "running"
        ? `${entry.name} is already running at ${entry.url}.`
        : `${outcome === "restarted" ? "Restarted" : "Started"} ${entry.name} at ${entry.url}. ` +
            `Every session shares it. Log: ${managedLogPath(entry.url)}`,
    );
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function cmdStop(name: string | undefined): Promise<number> {
  const entry = await managedEntry(name, "stop");
  if (!entry) return 1;
  name = entry.name;
  const stopped = await stopManaged(entry.url);
  console.log(
    stopped
      ? `Stopped ${name}. The next call to it starts it again.`
      : `${name} is not running under the router. Anything listening at ${entry.url} was started elsewhere.`,
  );
  return 0;
}

/** `--env K=V`, as many times as given. Split on the first "=": values contain them. */
function parseEnv(pairs: string[] = [], flag = "--env"): Record<string, string> | undefined {
  if (!pairs.length) return undefined;
  const env: Record<string, string> = {};
  for (const pair of pairs) {
    const [key, value] = splitOnce(pair ?? "", "=");
    if (!key || value === undefined) throw new Error(`${flag} takes KEY=VALUE, got "${pair}".`);
    env[key] = value;
  }
  return env;
}

/** The keys to set and, as nulls, the ones to remove. */
function keyChanges(
  set: Record<string, string> | undefined,
  unset: string[] = [],
): Record<string, string | null> | undefined {
  const out: Record<string, string | null> = { ...set };
  for (const key of unset) out[key] = null;
  return Object.keys(out).length ? out : undefined;
}

/**
 * Changes a server that is already registered.
 *
 * `add` under the same name replaces the entry outright, so moving a URL that
 * way dropped the `oauth` block and every env key that was not retyped.
 */
async function cmdSet(
  name: string | undefined,
  flags: Flags,
  rest: string[],
  repeated: Record<string, string[]>,
): Promise<number> {
  const fromFlag = flags.command ? splitCommand(flags.command) : null;
  const line = fromFlag ?? (rest.length ? rest : null);
  try {
    const result = await runSet({
      name,
      url: flags.url as string | undefined,
      command: line?.[0],
      args: line?.slice(1),
      json: typeof flags.json === "string" ? flags.json : undefined,
      env: keyChanges(parseEnv(repeated.env), repeated["unset-env"]),
      headers: keyChanges(parseEnv(repeated.header, "--header"), repeated["unset-header"]),
      cwd: flags.cwd as string | undefined,
      readyTimeoutSec: num(flags["ready-timeout"]),
    }, process.cwd(), {
      // stderr, so stdout carries only the result line.
      onProgress: (line) => console.error(line),
    });
    console.log(result.message);
    if (!result.ok) console.log(`Fix it with another \`autorouter set ${result.name}\`; the change is saved.`);
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

/**
 * `update` with server names: brings those servers up to date, not the router.
 *
 * The same word on purpose. "Update my MCP servers" is what people type, and a
 * second verb for it would be one more thing to look up.
 */
async function cmdRefresh(
  names: string[],
  flags: Flags,
  rest: string[],
  repeated: Record<string, string[]>,
): Promise<number> {
  // Changing an entry is `set`; say so rather than quietly ignoring the flags.
  const edits = ["url", "env", "header", "cwd", "command"].filter((f) => f in flags || repeated[f]?.length);
  if (edits.length || rest.length) {
    console.error(
      `\`autorouter update ${names[0] ?? "<name>"}\` fetches a newer release of a server; it does not change its entry.\n` +
        `To change ${edits.length ? edits.map((f) => `--${f}`).join(", ") : "its command"}: autorouter set ${names[0] ?? "<name>"} …`,
    );
    return 1;
  }
  try {
    const result = await runRefresh({ names, all: Boolean(flags.servers) }, process.cwd(), {
      // stderr, so stdout carries one line per server and the summary.
      onProgress: (line) => console.error(line),
      onResult: (update) => console.log(update.message),
    });
    console.log(result.message);
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function cmdAdd(
  name: string | undefined,
  flags: Flags,
  rest: string[],
  repeated: Record<string, string[]>,
): Promise<number> {
  // Passed whole, "npx -y foo" was spawned as a program of that name.
  const fromFlag = flags.command ? splitCommand(flags.command) : null;
  try {
    const result = await runAdd({
      name,
      url: flags.url as string | undefined,
      // Either form of stdio entry: --command "npx -y foo" as one string, or the
      // argv after a bare --, which is what people copy out of a README.
      command: fromFlag ? fromFlag[0] : rest[0],
      args: fromFlag ? fromFlag.slice(1) : rest.slice(1),
      json: flags.json as string | undefined,
      env: parseEnv(repeated.env),
      headers: parseEnv(repeated.header, "--header"),
      cwd: flags.cwd as string | undefined,
      readyTimeoutSec: num(flags["ready-timeout"]),
    }, process.cwd(), {
      // stderr, so stdout carries only the result line.
      onProgress: (line) => console.error(line),
    });
    console.log(result.message);
    if (!result.ok && result.path) {
      console.log("Fix it and re-run, or `autorouter remove` it.");
    }
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function cmdRemove(name: string | undefined): Promise<number> {
  if (!name) {
    console.error("Usage: autorouter remove <name>");
    return 1;
  }
  console.log(await runRemove(name));
  return 0;
}

/**
 * Rebuilds the catalog and reports what came back.
 *
 * Shared with `login`, which runs it automatically: a fresh grant is only worth
 * having once the capabilities behind it are in the index, and leaving that as
 * a second command the user has to remember means the server stays invisible
 * until they do.
 */
async function cmdReindex(): Promise<void> {
  // Before the build, so the catalog written here already records the request
  // and only the other routers see it as a change.
  await requestReindex();
  const router = await Router.create({ force: true });
  console.log(`Reindexed: ${router.summary()}`);
  console.log("Running sessions pick this up within a few seconds.");
  for (const [name, err] of Object.entries(router.catalog.errors)) {
    console.error(`  unreachable: ${name}: ${oneLine(err, 100)}`);
  }
  await router.close();
}

/** What `login` with no argument says about local servers, which hold no grant to list. */
function printLocalLoginHelp(servers: ServerEntry[]): void {
  const local = servers.filter((s) => s.transport === "stdio");
  if (!local.length) return;
  console.log("\nLocal (stdio) servers sign in through their own command, not OAuth:");
  console.log("  autorouter login <server> [-- <sign-in command>]      e.g. -- railway login");
  for (const s of local) {
    if (s.transport === "stdio" && s.login?.length) console.log(`  ${s.name}: ${s.login.join(" ")}`);
  }
}

async function cmdLogin(server: string | undefined, flags: Flags, rest: string[] = []): Promise<number> {
  if (!server) {
    // Without an argument, show which http servers still need a grant rather
    // than just complaining — that list is the whole reason to run this.
    const resolved = await resolveConfig(process.cwd());
    const http = resolved.servers.filter((s) => s.transport === "http");
    if (!http.length) {
      console.log("No http servers configured, so there is no OAuth grant to obtain.");
      printLocalLoginHelp(resolved.servers);
      return 0;
    }
    const states = await Promise.all(
      http.map(async (entry) => {
        const stored = await readAuth(entry.name);
        return {
          name: entry.name,
          ok: Boolean(stored.tokens?.access_token),
          // What the grant actually covers is the part worth auditing — a
          // token that can write to your database looks identical to a
          // read-only one in a list of names.
          scope: stored.tokens?.scope ?? stored.requestedScope,
        };
      }),
    );
    console.log("Usage: autorouter login <server> [--read-only | --all-scopes | --scopes a,b]\n");
    console.log("  On a machine with no browser, add --device (or --manual).\n");
    for (const s of states) {
      const scope = s.ok && s.scope ? `  ${summarizeScopes(s.scope)}` : "";
      console.log(`  ${s.ok ? "ok  " : "-   "} ${s.name}${scope}`);
    }

    // The same upstream often appears twice — once from the harness config and
    // once via a plugin — and each registration is a separate name holding its
    // own grant. Spell out every command rather than letting the user discover
    // the second one after the first appears to have worked.
    const pending = states.filter((s) => !s.ok);
    if (pending.length > 1) {
      console.log(`\n${pending.length} need a grant; each is a separate authorization:`);
      for (const s of pending) console.log(`  autorouter login ${s.name}`);
    }
    printLocalLoginHelp(resolved.servers);
    return 1;
  }
  const port = flags.port ? Number(flags.port) : undefined;
  // --list-scopes reports rather than authorizes, so a non-zero exit would be
  // wrong even though nothing was granted.
  const result = await runLogin({
    server,
    cwd: process.cwd(),
    port: Number.isFinite(port) ? port : undefined,
    force: Boolean(flags.force),
    clientId: flags["client-id"] as string | undefined,
    clientSecret: flags["client-secret"] as string | undefined,
    scopes: flags.scopes as string | undefined,
    readOnly: Boolean(flags["read-only"]),
    allScopes: Boolean(flags["all-scopes"]),
    listScopes: Boolean(flags["list-scopes"]),
    device: Boolean(flags.device),
    manual: Boolean(flags.manual),
    loginCommand: rest.length ? rest : undefined,
  });
  console.log(result.message);
  if (!result.authorized) return result.ok ? 0 : 1;

  if (flags["no-reindex"]) {
    console.log("Skipped the reindex; run `autorouter reindex` to pick up its capabilities.");
    return 0;
  }
  try {
    await cmdReindex();
  } catch (err) {
    // The grant is stored either way, and saying otherwise would send the user
    // back to re-run a login that already worked.
    console.error(
      `\nThe grant was saved, but the reindex failed: ${oneLine(err instanceof Error ? err.message : String(err), 200)}\n` +
        `  Run \`autorouter reindex\` once that is resolved.`,
    );
  }
  return 0;
}

async function cmdLogout(server: string | undefined): Promise<number> {
  if (!server) {
    console.error("Usage: autorouter logout <server>");
    return 1;
  }
  await clearAuth(server);
  console.log(`Forgot stored credentials for ${server}.`);
  return 0;
}

async function cmdSearch(query: string, flags: Flags): Promise<number> {
  if (!query.trim()) {
    console.error("A query is required: autorouter search \"query postgres\"");
    return 1;
  }
  const router = await Router.create();
  try {
    if (flags.raw) {
      const hits = await router.rawSearch(query, {
        kind: flags.kind as CapabilityKind | undefined,
        server: flags.server,
        limit: num(flags.limit) ?? 20,
      });
      if (flags.json) {
        console.log(JSON.stringify(hits.map((h) => ({ id: h.capability.id, ...h })), null, 2));
      } else {
        for (const h of hits) {
          console.log(
            `${h.score.toFixed(3)}  ${h.capability.id.padEnd(44)} ${oneLine(h.capability.description, 90)}`,
          );
        }
      }
      return 0;
    }

    const result = await router.route(query, {
      kind: flags.kind as CapabilityKind | undefined,
      server: flags.server,
      limit: num(flags.limit),
    });
    console.log(
      flags.json
        ? JSON.stringify(result, null, 2)
        // A CLI caller has no host tool list to fall back on, so it always gets
        // the schemas it needs to actually invoke what it found.
        : renderRouteResult(query, result, { inlineSchemas: true }),
    );
    return 0;
  } finally {
    await router.close();
  }
}

async function cmdDescribe(id: string | undefined, flags: Flags): Promise<number> {
  if (!id) {
    console.error("A capability id is required.");
    return 1;
  }
  const router = await Router.create();
  try {
    const found = await router.describe(id);
    if (!found) {
      console.error(`No capability with id "${id}".`);
      return 1;
    }
    console.log(flags.json ? JSON.stringify(found, null, 2) : renderCapability(found.capability, found.body));
    return 0;
  } finally {
    await router.close();
  }
}

async function cmdCall(id: string | undefined, flags: Flags): Promise<number> {
  if (!id) {
    console.error("A capability id is required.");
    return 1;
  }
  let args: unknown = {};
  if (flags.args) {
    try {
      args = JSON.parse(flags.args);
    } catch {
      console.error("--args must be valid JSON");
      return 1;
    }
  }

  const router = await Router.create();
  try {
    const out = await router.call(id, args, { confirmed: Boolean(flags.yes) });
    if (flags.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      for (const item of out.content) {
        console.log(item.type === "text" ? item.text : `[${item.type}]`);
      }
    }
    return out.isError ? 1 : 0;
  } catch (err) {
    if (err instanceof CapabilityError) {
      console.error(err.message);
      if (err.needsConfirmation) console.error("\nRe-run with --yes to proceed.");
      return 1;
    }
    throw err;
  } finally {
    await router.close();
  }
}

async function cmdList(flags: Flags): Promise<number> {
  const router = await Router.create();
  try {
    const caps = router.index
      .all()
      .filter((c) => !flags.kind || c.kind === flags.kind)
      .filter((c) => !flags.server || c.server === flags.server)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (flags.json) {
      console.log(JSON.stringify(caps, null, 2));
    } else {
      for (const c of caps) console.log(`${c.id.padEnd(50)} ${oneLine(c.description, 80)}`);
      console.log(`\n${caps.length} capabilities · ${router.fullSurfaceTokens().toLocaleString()} tokens if all exposed`);
    }
    return 0;
  } finally {
    await router.close();
  }
}

async function cmdInit(flags: Flags): Promise<number> {
  const harness = (flags.target ?? flags.harness) as Harness | undefined;
  if (!isHarness(harness)) {
    console.error(`Specify --target ${HARNESS_CHOICES}`);
    return 1;
  }
  // Register this same program. The published build is one JavaScript file, which any
  // Node runs as it is. A source checkout is TypeScript, so it is registered with the
  // flags this process was started with (tsx's loader, say), which are what make
  // the runtime able to read it.
  // Where there is a relay for this platform, the harness runs that: a few MB
  // per session, handing the session to one shared daemon. Elsewhere, or with
  // --no-relay, it runs `serve`, a whole router per session.
  const relay = flags["no-relay"] ? null : await installRelay(VERSION);
  const launch = cliLaunch();
  const command = relay ?? launch.node;
  const args = relay ? [] : [...launch.args, "serve"];

  const notes = await runInit({ harness, command, args, yes: flags.yes });
  for (const note of notes) console.log(note);

  // Registering the router without adopting leaves every other server loaded,
  // which is a net *increase* in context. Say so rather than let it pass.
  const { plans, extras } = await runAdopt({
    harness,
    cwd: process.cwd(),
    keep: [],
    dryRun: true,
    extras: true,
  });
  const pending = [
    plansCount(plans) ? `${plansCount(plans)} MCP server(s)` : null,
    extras?.skills.length ? `${extras.skills.length} skill(s)` : null,
    extras?.plugins.length ? `${extras.plugins.length} plugin(s)` : null,
  ].filter(Boolean);
  if (pending.length) {
    console.log(
      `\n${pending.join(", ")} are still loaded directly by ${harness}.` +
        `\nUntil they move behind the router they stay in every prompt:` +
        `\n  autorouter adopt --target ${harness}`,
    );
  }
  const installed = await offerInstall(flags);
  console.log("\nRestart the harness for the change to take effect.");
  return installed;
}

/**
 * `autorouter relay`: moves registrations written before the relay (each runs
 * a whole `serve`) onto it, or back with --off. --offer is what `update` runs
 * after an upgrade: it asks first, and says nothing when there is nothing to do.
 */
async function cmdRelay(flags: Flags): Promise<number> {
  const off = Boolean(flags.off);
  const offer = Boolean(flags.offer);
  const dryRun = Boolean(flags["dry-run"]);
  const launch = cliLaunch();
  if (!off && !relayPlatform()) {
    if (offer) return 0;
    console.error(`There is no relay for ${process.platform}-${process.arch}; harnesses keep running \`serve\`.`);
    return 1;
  }
  // The relay starts the daemon from this install. One that npx unpacked into
  // its cache can be cleaned away under it.
  const install = detectInstall(entryPath());
  if (!off && install.kind === "transient") {
    if (offer) return 0;
    console.error(
      `This copy was unpacked by ${install.runner} into a temporary cache, which the relay cannot rely on.\n` +
        "  Install autorouter (npm install -g autorouter-mcp) and run `autorouter relay` from that.",
    );
    return 1;
  }
  const relayPath = join(relayDir(), RELAY_NAME);
  const target = off
    ? { command: launch.node, args: [...launch.args, "serve"] }
    : { command: relayPath, args: [] as string[] };
  const plan = await switchEntries({ to: off ? "serve" : "relay", target, dryRun: true });
  for (const note of plan.notes) console.error(note);
  if (!plan.switched.length) {
    if (!offer) console.log(off ? "No harness entry runs the relay." : "No harness entry runs `serve`; nothing to switch.");
    return 0;
  }
  const describe = (s: Switched) => `  ${s.name} in ${s.path}\n    ${[s.from.command, ...s.from.args].join(" ")}`;
  const what = off ? "back to `serve`" : "to the relay, which shares one router between sessions";
  if (dryRun) {
    console.log(`Would switch ${plan.switched.length} entr${plan.switched.length === 1 ? "y" : "ies"} ${what}:`);
    for (const s of plan.switched) console.log(describe(s));
    return 0;
  }
  if (offer) {
    console.log(`\n${plan.switched.length} harness entr${plan.switched.length === 1 ? "y runs" : "ies run"} a whole router per session:`);
    for (const s of plan.switched) console.log(describe(s));
    if (!process.stdin.isTTY || flags.yes) {
      console.log("To share one router between them: autorouter relay");
      return 0;
    }
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = ((await ask(rl, "Switch them to the relay now? [Y/n] ")) ?? "").trim().toLowerCase();
    rl.close();
    if (answer && answer !== "y" && answer !== "yes") {
      console.log("Left as they are. To switch later: autorouter relay");
      return 0;
    }
  }
  if (!off && !(await installRelay(VERSION))) {
    console.error("This build carries no relay for this platform; nothing was changed.");
    return 1;
  }
  const done = await switchEntries({ to: off ? "serve" : "relay", target });
  console.log(`Switched ${done.switched.length} entr${done.switched.length === 1 ? "y" : "ies"} ${what}:`);
  for (const s of done.switched) console.log(describe(s));
  console.log(
    "\nThe previous files are in ~/.autorouter/relay-backups." +
      "\nSessions already open keep what they started with; new ones use the change." +
      "\nA config another tool writes for you will be put back by it: change the entry there too.",
  );
  return 0;
}

/**
 * After `init`: a config that already lists servers (copied from another
 * machine, or written by a tool that manages several) is the common case on a
 * new box, and every server in it is still to be fetched. Offered, never
 * assumed — installing runs every command the config names.
 */
async function offerInstall(flags: Flags): Promise<number> {
  const resolved = await resolveConfig(process.cwd());
  const listed = resolved.configPath ? countListed(resolved.config) : 0;
  if (!listed) return 0;
  let go = Boolean(flags.install);
  if (!go && !flags.yes && process.stdin.isTTY) {
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (
      (await ask(rl, `\n${resolved.configPath} already lists ${listed} server(s). Install them on this machine now? [y/N] `)) ?? ""
    ).trim().toLowerCase();
    rl.close();
    go = answer === "y" || answer === "yes";
  }
  if (!go) {
    console.log(`\n${resolved.configPath} lists ${listed} server(s). To set them all up here: autorouter install`);
    return 0;
  }
  console.log("");
  return await cmdInstall([], false);
}

async function cmdInstall(names: string[], dryRun: boolean): Promise<number> {
  try {
    const result = await runInstall({ names, dryRun }, process.cwd(), {
      // stderr, so stdout carries one line per server and the summary.
      onProgress: (line) => console.error(line),
      onResult: (outcome) => console.log(outcomeLine(outcome)),
    });
    console.log(result.message);
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function plansCount(plans: { moved: string[] }[]): number {
  return plans.reduce((n, p) => n + p.moved.length, 0);
}

/**
 * The Claude Code installs `--config-dir` and `--all-claude-dirs` name, or the
 * active one (CLAUDE_CONFIG_DIR, else ~/.claude) when neither is given.
 */
function claudeTargets(flags: Flags): { installs: ClaudeInstall[]; error?: string } {
  const dirs = String(flags["config-dir"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const all = Boolean(flags["all-claude-dirs"]);
  if (!dirs.length && !all) return { installs: [claudeInstall()] };
  const out: ClaudeInstall[] = [];
  for (const dir of dirs) {
    const install = claudeInstall(dir);
    if (!existsSync(install.dir)) return { installs: [], error: `--config-dir ${dir}: no such directory` };
    out.push(install);
  }
  if (all) {
    const found = discoverClaudeInstalls();
    if (!found.length) return { installs: [], error: "--all-claude-dirs: no ~/.claude* install found" };
    out.push(...found);
  }
  const seen = new Set<string>();
  return { installs: out.filter((i) => !seen.has(i.dir) && seen.add(i.dir)) };
}

/** The flags that picked these installs, to repeat in a suggested command. */
function claudeTargetFlags(flags: Flags): string {
  return [
    flags["config-dir"] ? `--config-dir ${flags["config-dir"]}` : "",
    flags["all-claude-dirs"] ? "--all-claude-dirs" : "",
  ].filter(Boolean).join(" ");
}

function targetsForHarness(harness: Harness, flags: Flags): { installs: (ClaudeInstall | undefined)[]; error?: string } {
  if (harness !== "claude") {
    if (flags["config-dir"] || flags["all-claude-dirs"]) {
      return { installs: [], error: "--config-dir and --all-claude-dirs only apply to --target claude" };
    }
    return { installs: [undefined] };
  }
  return claudeTargets(flags);
}

async function cmdAdopt(flags: Flags): Promise<number> {
  const harness = (flags.target ?? flags.harness) as Harness | undefined;
  if (!isHarness(harness)) {
    console.error(`Specify --target ${HARNESS_CHOICES}`);
    return 1;
  }
  const targets = targetsForHarness(harness, flags);
  if (targets.error) {
    console.error(targets.error);
    return 1;
  }
  const list = (v: unknown) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const keep = list(flags.keep);
  const dryRun = Boolean(flags["dry-run"]);
  const skillModes: SkillMode[] = ["name-only", "user-invocable-only", "off"];
  const skillMode = (flags["skill-mode"] ?? "name-only") as SkillMode;
  if (!skillModes.includes(skillMode)) {
    console.error(`--skill-mode must be ${skillModes.join(", ")}`);
    return 1;
  }
  const extrasOpts = {
    extras: !flags["servers-only"],
    skillMode,
    keepSkills: list(flags["keep-skill"]),
    keepPlugins: list(flags["keep-plugin"]),
  };
  // One header per install whenever the output could be about more than one,
  // or about one that is not the default.
  const labelled = targets.installs.length > 1 || targets.installs.some((i) => i && !i.isDefault);
  const header = (install: ClaudeInstall | undefined) => {
    if (labelled && install) console.log(`\n== ${installLabel(install)} ==`);
  };

  // A server the router cannot reach is one the router cannot route to. Moving
  // it out of the harness config — or disabling the plugin that supplies it —
  // would silently delete a working capability, usually an OAuth server whose
  // token the harness holds and we do not. Resolve this before planning so the
  // plan itself can exclude them.
  type Planned = {
    install: ClaudeInstall | undefined;
    resolved: ResolvedConfig;
    unreachable: Map<string, string>;
    total: number;
    extrasTotal: number;
  };
  const planned: Planned[] = [];
  const blocked = new Set<string>();
  for (const install of targets.installs) {
    const unreachable = await unreachableServers(install);
    // Resolved once per install, for the preview and the apply below: the
    // apply re-reads the files it rewrites, so this only spares re-reading
    // every harness config.
    const resolved = await resolveConfig(process.cwd(), { install });
    const preview = await runAdopt({
      harness,
      cwd: process.cwd(),
      keep,
      dryRun: true,
      unreachable: new Set(unreachable.keys()),
      install,
      resolved,
      ...extrasOpts,
    });
    const total = preview.plans.reduce((n, p) => n + p.moved.length, 0);
    const extras = preview.extras;
    const extrasTotal = (extras?.skills.length ?? 0) + (extras?.plugins.length ?? 0);
    planned.push({ install, resolved, unreachable, total, extrasTotal });
    header(install);
    if (!total && !extrasTotal) {
      console.log(preview.notes.join("\n"));
      continue;
    }

    for (const plan of preview.plans) {
      if (!plan.moved.length && !plan.kept.length) continue;
      console.log(`\n${plan.file} [${plan.section}]`);
      for (const name of plan.moved) {
        const why = unreachable.get(name);
        console.log(why ? `  move  ${name}   ⚠ unreachable: ${truncate(why, 60)}` : `  move  ${name}`);
      }
      for (const name of plan.kept) console.log(`  keep  ${name}`);
    }

    if (extras && extrasTotal) {
      console.log(`\n${extras.file}`);
      for (const p of extras.plugins) console.log(`  disable plugin  ${p.name}   (${p.reason})`);
      for (const s of extras.skills) {
        const label = s.from ? `${s.from}:${s.name}` : s.name;
        console.log(`  hide skill      ${label}   → ${s.mode}`);
      }
    }
    if (extras?.skipped.length) {
      console.log("");
      for (const note of extras.skipped) console.log(`  skip  ${note}`);
    }
    for (const n of preview.plans.flatMap((p) => p.moved)) if (unreachable.has(n)) blocked.add(n);
  }

  const total = planned.reduce((n, p) => n + p.total, 0);
  const skillsAndPlugins = planned.reduce((n, p) => n + p.extrasTotal, 0);
  if (!total && !skillsAndPlugins) return 0;

  if (blocked.size) {
    const names = [...blocked].join(",");
    const where = claudeTargetFlags(flags);
    console.log(
      `\n⚠ The router could not connect to: ${[...blocked].join(", ")}.` +
        `\n  Adopting them would take a working server out of your harness and put it` +
        `\n  behind a router that cannot reach it. Authenticate them first, or keep them:` +
        `\n    autorouter adopt --target ${harness}${where ? ` ${where}` : ""} --keep ${names}`,
    );
    if (!flags.force) {
      console.log("\n  Re-run with --force to adopt them anyway.");
      return 1;
    }
  }

  if (dryRun) {
    console.log("\nDry run — nothing changed.");
    return 0;
  }
  if (!flags.yes && process.stdin.isTTY) {
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const what = [total ? `${total} server(s)` : null, skillsAndPlugins ? `${skillsAndPlugins} skill(s)/plugin(s)` : null]
      .filter(Boolean)
      .join(", ");
    const across = planned.filter((p) => p.total || p.extrasTotal).length;
    const answer = (
      (await ask(rl, `\nMove ${what}${across > 1 ? ` across ${across} installs` : ""} behind the router? [y/N] `)) ?? ""
    ).trim().toLowerCase();
    rl.close();
    if (answer !== "y" && answer !== "yes") {
      console.log("Aborted.");
      return 1;
    }
  }

  for (const p of planned) {
    if (!p.total && !p.extrasTotal) continue;
    const result = await runAdopt({
      harness,
      cwd: process.cwd(),
      keep,
      dryRun: false,
      unreachable: new Set(p.unreachable.keys()),
      install: p.install,
      resolved: p.resolved,
      ...extrasOpts,
    });
    if (labelled && p.install) console.log(`\n== ${installLabel(p.install)} ==`);
    else console.log("");
    for (const note of result.notes) console.log(note);
  }
  const where = claudeTargetFlags(flags);
  console.log(`\nUndo with: autorouter restore --target ${harness}${where ? ` ${where}` : ""}`);
  return 0;
}

async function cmdRestore(flags: Flags): Promise<number> {
  const harness = flags.target as Harness;
  if (!isHarness(harness)) {
    console.error(`--target is required: ${HARNESS_CHOICES}`);
    return 1;
  }
  const targets = targetsForHarness(harness, flags);
  if (targets.error) {
    console.error(targets.error);
    return 1;
  }
  const labelled = targets.installs.length > 1;
  for (const install of targets.installs) {
    if (labelled && install) console.log(`\n== ${installLabel(install)} ==`);
    for (const note of await runRestore(harness, { install })) console.log(note);
  }
  return 0;
}

type Flags = Record<string, string | undefined> & {
  raw?: boolean | any;
  json?: boolean | any;
  yes?: boolean | any;
};

function parseArgs(argv: string[]): {
  command?: string;
  positionals: string[];
  flags: Flags;
  rest: string[];
  /** Every value given for a flag, in order — `flags` keeps only the last. */
  repeated: Record<string, string[]>;
} {
  const positionals: string[] = [];
  const flags: Flags = {};
  const repeated: Record<string, string[]> = {};
  let command: string | undefined;
  let rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    // A bare "--" ends option parsing: everything after it is a command line for
    // something else, so `autorouter add foo -- npx -y foo-mcp --verbose` passes
    // that --verbose to foo-mcp rather than swallowing it here.
    if (arg === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (arg.startsWith("--")) {
      const [name, inline] = splitOnce(arg.slice(2), "=");
      // `autorouter --help` must print usage, not fall through to `serve`
      // because no positional command was given.
      if (!command && (name === "help" || name === "version")) {
        command = `--${name}`;
        continue;
      }
      // `--json` is a boolean everywhere else (machine-readable output) but
      // carries the pasted server snippet for `add`. Resolving that by command
      // keeps the flag named the way the vendor docs people copy from name it.
      const boolean =
        ["raw", "json", "yes", "dry-run", "force", "servers-only", "all-claude-dirs", "read-only", "all-scopes", "list-scopes", "device", "manual", "check", "no-reindex", "no-relay", "off", "offer", "apply", "servers", "link", "install", "restore", "no-update", "available", "keep-data"].includes(name) &&
        !(name === "json" && (command === "add" || command === "set" || command === "edit"));
      if (boolean) {
        flags[name] = true as any;
      } else if (inline === undefined && (argv[i + 1] === undefined || argv[i + 1]!.startsWith("--"))) {
        // Present with no value, which is how `--project` means "this
        // directory". Taking the next argument regardless turned
        // `--project --dry-run` into a project called "--dry-run" and dropped
        // the dry run, so the adoption was applied for real. A repeated
        // --config-dir keeps the values it already has.
        flags[name] = name === "config-dir" ? flags[name] : undefined;
      } else {
        const value = inline !== undefined ? inline : argv[++i];
        // --config-dir may be repeated; every occurrence counts.
        flags[name] = name === "config-dir" && flags[name] && value ? `${flags[name]},${value}` : value;
        if (value !== undefined) (repeated[name] ??= []).push(value);
      }
      continue;
    }
    if (!command) command = arg;
    else positionals.push(arg);
  }
  return { command, positionals, flags, rest, repeated };
}

/**
 * Splits `--command "npx -y foo"` into a command and its arguments, honouring
 * quotes. A string that is itself an executable (a path with spaces in it) is
 * left whole.
 */
function splitCommand(value: string): string[] {
  if (!/\s/.test(value.trim()) || which(value)) return [value];
  const out: string[] = [];
  for (const m of value.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

function splitOnce(s: string, sep: string): [string, string | undefined] {
  const i = s.indexOf(sep);
  return i === -1 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1)];
}

function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number.parseInt(v, 10);
  return Number.isNaN(n) ? undefined : n;
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });

/**
 * Names of configured servers the last catalog build could not reach. Read from
 * the persisted catalog rather than reconnecting, so `adopt` stays fast; a stale
 * answer is fine because it only ever adds a warning, never suppresses one.
 */
async function unreachableServers(install?: ClaudeInstall): Promise<Map<string, string>> {
  const catalog = await loadCatalog(process.cwd(), install);
  const out = new Map<string, string>();
  for (const [name, err] of Object.entries(catalog?.errors ?? {})) out.set(name, err);
  return out;
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
