import { Router, inventoryOf } from "../router.ts";
import { findDescription, instructionsFor } from "../server/index.ts";
import { resolveConfig } from "../config/resolve.ts";
import { buildCatalog, saveCatalog } from "../catalog/build.ts";
import { apiBackend, inferProvider, providerForModel } from "../selector/backends.ts";
import { createProvider } from "../index/embeddings.ts";
import { runAdopt } from "./adopt.ts";
import { switchEntries } from "./relay.ts";
import { relayPlatform } from "../util/relay.ts";
import { HARNESSES, type Harness } from "./init.ts";
import { hasAuth } from "../config/oauth.ts";
import { isManaged } from "../util/managed.ts";
import { promptList } from "../server/prompts.ts";
import { tokensOf } from "../util/compact.ts";
import { recentHookRuns } from "../util/transcripts.ts";
import { planProjectAdopt } from "../workspace/project.ts";
import { formatRepairPlan, planRepair } from "./repair.ts";
import { claudeInstall, discoverClaudeInstalls, installLabel, readJson, type ClaudeInstall } from "../util/paths.ts";
import {
  ancestorCommandLines,
  claudeDirectServers,
  expandDirect,
  findHooks,
  findInjected,
  findStaleRefs,
  readMemoryDocs,
  readSettingsFiles,
  renderHooks,
  renderInjected,
  renderStaleRefs,
} from "./doctorChecks.ts";

/**
 * Reports what the router can actually see and what it saves. The token
 * comparison is the number that justifies the whole design, so it is the
 * headline output.
 */
export async function runDoctor(cwd: string): Promise<string> {
  const lines: string[] = [];
  const resolved = await resolveConfig(cwd);
  const cfg = resolved.config;

  lines.push("# autorouter doctor", "");
  lines.push(`config: ${resolved.configPath ?? "(defaults — no autorouter.json found)"}`);
  lines.push(`cwd:    ${resolved.cwd}`);
  lines.push(`import: ${cfg.import.join(", ")}`, "");

  // Every Claude Code install on this machine is its own harness config: its
  // own .claude.json, settings.json and skills. Reporting only the active one
  // hides an install that was never adopted.
  const installs = claudeInstallsForDoctor(resolved.install);
  type Target = { key: string; harness: Harness; install?: ClaudeInstall; adopt: string };
  const targets: Target[] = [];
  for (const harness of HARNESSES) {
    if (harness !== "claude") {
      targets.push({ key: harness, harness, adopt: `autorouter adopt --target ${harness}` });
      continue;
    }
    for (const install of installs) {
      const active = install.dir === resolved.install.dir;
      targets.push({
        key: installs.length > 1 ? `claude ${installLabel(install)}` : "claude",
        harness,
        install,
        adopt: `autorouter adopt --target claude${active ? "" : ` --config-dir ${installLabel(install)}`}`,
      });
    }
  }

  // The adoption checks below only read config, so they start now and run
  // alongside the catalog build (which waits on every server) rather than one
  // after another once it is done. Each is handed the config resolved above,
  // which runAdopt uses when the target is the install it was resolved for;
  // results are used in `targets` order.
  const adoptChecks = Promise.all(
    targets.map((t) =>
      runAdopt({ harness: t.harness, cwd, keep: [], dryRun: true, extras: true, install: t.install, resolved }).catch(
        () => null,
      ),
    ),
  );
  const projectCheck = planProjectAdopt(cwd, resolved).catch(() => null);
  const repairCheck = planRepair().catch(() => null);

  lines.push(`## Servers (${resolved.servers.length})`);
  if (!resolved.servers.length) lines.push("  none discovered");
  // Auth state is only known for http servers, whose grant the router holds.
  // A stdio server keeps its own credentials (see cli/loginLocal.ts).
  const authorized = await Promise.all(
    resolved.servers.map(async (s) => s.transport === "http" && (await hasAuth(s.name))),
  );
  resolved.servers.forEach((s, i) => {
    const target = s.transport === "http" ? s.url : `${s.command} ${s.args.join(" ")}`.trim();
    const auth = authorized[i] ? " (authorized)" : "";
    // The catalog build below starts it if it is down, so "is it up right now"
    // would be stale by the next line; what it runs is the durable fact.
    const managed = isManaged(s) ? ` ← starts: ${truncate(`${s.start.command} ${s.start.args.join(" ")}`, 50)}` : "";
    lines.push(
      `  ${s.name.padEnd(20)} ${s.transport.padEnd(6)} [${s.origin}] ${truncate(target, 70)}${auth}${managed}`,
    );
  });
  lines.push("");

  // Force a rebuild so failures surface now rather than being served from cache.
  const catalog = await buildCatalog(resolved);
  await saveCatalog(catalog);

  const byKind = new Map<string, number>();
  for (const c of catalog.capabilities) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
  lines.push(`## Catalog (${catalog.capabilities.length} capabilities)`);
  for (const [kind, n] of [...byKind].sort((a, b) => b[1] - a[1])) {
    lines.push(`  ${String(n).padStart(4)} ${kind}`);
  }
  lines.push("");

  const errorEntries = Object.entries(catalog.errors);
  if (errorEntries.length) {
    lines.push(`## Unreachable (${errorEntries.length})`);
    for (const [name, err] of errorEntries) lines.push(`  ${name}: ${truncate(err, 120)}`);
    // An unauthorized server is the one failure the user can fix in one command,
    // so name the command instead of leaving it in the general error list.
    const needsLogin = errorEntries.filter(([, e]) => e.includes("autorouter login"));
    if (needsLogin.length) {
      lines.push(
        "",
        `  ${needsLogin.length} of these just need a grant of the router's own —`,
        "  the harness holds its token privately and cannot share it:",
        ...needsLogin.map(([name]) => `    autorouter login ${name}`),
      );
    }
    lines.push("");
  }

  lines.push("## Selector");
  const provider = cfg.selector.provider ?? providerForModel(cfg.selector.model) ?? inferProvider("cli");
  const backend = apiBackend(cfg.selector, "cli");
  lines.push(`  mode:     ${cfg.selector.mode ?? "auto"}`);
  lines.push(`  provider: ${provider ?? "(none resolvable)"}`);
  lines.push(`  model:    ${cfg.selector.model ?? backend?.model ?? "(unset)"}`);
  lines.push(
    backend
      ? "  status:   ready for direct API calls"
      : "  status:   no API backend — will use MCP sampling if the host offers it, else raw index order",
  );
  lines.push("");

  lines.push("## Embeddings");
  const embedder = createProvider(cfg.embeddings);
  lines.push(`  provider: ${cfg.embeddings.provider ?? "none"}`);
  lines.push(embedder ? `  status:   ready (${embedder.id})` : "  status:   disabled — lexical BM25 only");
  lines.push("");

  if (installs.length > 1 || !installs[0]!.isDefault) {
    lines.push(`## Claude Code installs (${installs.length})`);
    for (const install of installs) {
      const registered = Boolean(
        (await readJson<{ mcpServers?: Record<string, unknown> }>(install.claudeJson))?.mcpServers?.autorouter,
      );
      const active = install.dir === resolved.install.dir ? "  (active)" : "";
      lines.push(`  ${installLabel(install)}${active}`);
      lines.push(`    state:  ${install.claudeJson}`);
      lines.push(
        registered
          ? "    router: registered"
          : `    router: NOT registered → CLAUDE_CONFIG_DIR=${installLabel(install)} autorouter init --target claude`,
      );
    }
    lines.push("");
  }

  // Routing only saves anything if the servers it routes to are no longer
  // registered directly in the harness. Anything still listed there is loaded
  // in full on every turn, router or not, so report it as unrealized savings.
  const stillDirect = new Map<string, string[]>();
  /** Skills and plugins the harness still loads itself, by target. */
  const stillLoaded = new Map<string, { skills: string[]; plugins: string[] }>();
  const adoptResults = await adoptChecks;
  targets.forEach((t, i) => {
    // A harness we cannot read (null) is simply not reported on.
    const result = adoptResults[i];
    if (!result) return;
    const { plans, extras } = result;
    const names = plans.flatMap((p) => p.moved);
    if (names.length) stillDirect.set(t.key, [...new Set(names)]);
    if (extras && (extras.skills.length || extras.plugins.length)) {
      stillLoaded.set(t.key, {
        skills: extras.skills.map((x) => x.name),
        plugins: extras.plugins.map((x) => x.name),
      });
    }
  });

  /** What one harness still loads itself, in tokens. */
  const unrealized = (harness: string): number => {
    const servers = new Set(stillDirect.get(harness) ?? []);
    // Skills cost context even with every server routed: the harness injects
    // each one's name and description itself. Counting them with the servers is
    // what makes "still loaded" the whole remaining bill rather than part of it.
    const skills = new Set(stillLoaded.get(harness)?.skills ?? []);
    return catalog.capabilities
      .filter(
        (c) =>
          (c.server && servers.has(c.server)) || (c.kind === "skill" && skills.has(c.name)),
      )
      .reduce((sum, c) => sum + c.approxTokens, 0);
  };

  const full = catalog.capabilities.reduce((sum, c) => sum + c.approxTokens, 0);
  // The router's own permanent footprint: its tool definitions, plus the prompt
  // list, which the host fetches once and carries for the session. The prompt
  // list is measured rather than assumed, because it scales with what the
  // catalog holds — quoting a flat number here would understate the bill on a
  // machine with a large skill library. The instructions and find_capabilities'
  // description name the servers and skills, so they are measured the same
  // way; the 375 is the rest of the four default tools, measured over a live
  // serve.
  const inventory = inventoryOf(catalog.capabilities);
  const routerSurface =
    375 +
    tokensOf(instructionsFor(cfg.activation, inventory)) +
    tokensOf(findDescription(inventory)) +
    tokensOf(promptList(catalog.capabilities, cfg.promptMode));
  lines.push("## Context cost");
  lines.push(`  exposing everything: ~${full.toLocaleString()} tokens`);
  lines.push(`  router surface:      ~${routerSurface.toLocaleString()} tokens`);
  lines.push(`  best case:           ~${(full - routerSurface).toLocaleString()} tokens saved (${full > 0 ? Math.round(((full - routerSurface) / full) * 100) : 0}%)`);

  // Per harness, not summed. A session runs in exactly one harness, so charging
  // Claude Code for a server that is only still registered in Cursor makes the
  // headline number describe nobody's actual context.
  lines.push("", "  per harness (a session only ever runs in one):");
  const width = Math.max(7, ...targets.map((t) => t.key.length));
  for (const { key: harness } of targets) {
    if (!stillDirect.has(harness) && !stillLoaded.has(harness)) continue;
    const direct = unrealized(harness);
    const saved = full - routerSurface - direct;
    lines.push(
      `    ${harness.padEnd(width)} still loaded ~${direct.toLocaleString()}` +
        (saved > 0
          ? ` → saves ~${saved.toLocaleString()} (${Math.round((saved / full) * 100)}%)`
          : " → saves nothing yet"),
    );
  }
  const adopted = targets.map((t) => t.key).filter((h) => !stillDirect.has(h) && !stillLoaded.has(h));
  if (adopted.length) {
    lines.push(
      `    ${adopted.join(", ")}: fully adopted → saves ~${(full - routerSurface).toLocaleString()} (${Math.round(((full - routerSurface) / full) * 100)}%)`,
    );
  }

  if (stillDirect.size || stillLoaded.size) {
    lines.push("", "## Not yet adopted");
    lines.push("  These are loaded by a harness directly, so they are injected on every");
    lines.push("  turn regardless of the router:");
    for (const t of targets) {
      const harness = t.key;
      if (!stillDirect.has(harness) && !stillLoaded.has(harness)) continue;
      const parts: string[] = [];
      const servers = stillDirect.get(harness);
      const extra = stillLoaded.get(harness);
      if (servers?.length) parts.push(`servers: ${servers.join(", ")}`);
      if (extra?.plugins.length) parts.push(`plugins: ${extra.plugins.join(", ")}`);
      if (extra?.skills.length) parts.push(`skills: ${extra.skills.join(", ")}`);
      lines.push(`  ${harness}`);
      for (const part of parts) lines.push(`    ${part}`);
      lines.push(`    → ${t.adopt}`);
    }
  }

  // The repo this ran in: what serve would route, and what it cannot yet.
  const project = await projectCheck;
  if (
    project &&
    (project.servers.length || project.skills.length || project.migrated.length || project.unapproved.length)
  ) {
    lines.push("", "## This repo");
    if (project.servers.length) lines.push(`  .mcp.json, still loaded by Claude Code: ${project.servers.join(", ")}`);
    if (project.skills.length) lines.push(`  project skills, still loaded by Claude Code: ${project.skills.join(", ")}`);
    if (project.migrated.length) {
      lines.push(`  project skills Claude cannot invoke (user-invocable-only): ${project.migrated.join(", ")}`);
    }
    if (project.servers.length || project.skills.length || project.migrated.length) {
      lines.push("    → a running router routes these automatically, or: autorouter adopt --project");
    }
    if (project.unapproved.length) {
      lines.push(`  .mcp.json stdio servers the router may not launch: ${project.unapproved.join(", ")}`);
      lines.push("    → autorouter approve " + project.unapproved.join(" "));
    }
  }
  const repair = await repairCheck;
  if (repair && formatRepairPlan(repair).length) {
    lines.push("", "## Needs repair");
    lines.push("  Earlier versions of adopt moved these repo servers into the global config:");
    const all = formatRepairPlan(repair);
    lines.push(...all.slice(0, 4).map((l) => `  ${l}`));
    if (all.length > 4) lines.push(`    … and ${all.length - 4} more (autorouter repair lists them all)`);
    lines.push("    → autorouter repair --apply");
  }

  // What else Claude Code loads on every call that no adopt can move.
  const routed = resolved.servers.map((s) => s.name);
  const settings = await readSettingsFiles(cwd);
  const injected = await findInjected(await ancestorCommandLines());
  const direct = expandDirect(
    await claudeDirectServers(cwd, settings, injected.flatMap((i) => i.servers)),
    routed,
  );
  const extraSections = [
    renderHooks(findHooks(settings, await recentHookRuns())),
    renderStaleRefs(findStaleRefs(await readMemoryDocs(cwd), routed, direct)),
    renderInjected(injected, routed),
  ].filter((s) => s.length);
  for (const section of extraSections) lines.push("", ...section);

  // A registration from before the relay runs a whole router per session.
  if (relayPlatform()) {
    const { switched } = await switchEntries({ to: "relay", target: { command: "", args: [] }, dryRun: true }).catch(
      () => ({ switched: [] }),
    );
    if (switched.length) {
      lines.push("", `## Sessions`, `  ${switched.length} harness entr${switched.length === 1 ? "y runs" : "ies run"} a whole router per session (\`serve\`):`);
      for (const s of switched) lines.push(`    ${s.name} in ${s.path}`);
      lines.push("  `autorouter relay` switches them to the relay, which shares one router across sessions.");
    }
  }

  lines.push("", "Schemas are only part of the bill: `autorouter audit` reads your transcripts");
  lines.push("for what each API call actually re-reads, and which compaction window costs least.");

  return lines.join("\n");
}

/** The active install first, then every other ~/.claude* install found. */
function claudeInstallsForDoctor(active: ClaudeInstall = claudeInstall()): ClaudeInstall[] {
  const out = [active];
  for (const i of discoverClaudeInstalls()) if (!out.some((o) => o.dir === i.dir)) out.push(i);
  return out;
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
