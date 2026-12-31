import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { resolveConfig, type ResolvedConfig } from "./config/resolve.ts";
import {
  agedOut,
  buildCatalog,
  changedSources,
  getCatalog,
  isStale,
  readRestarts,
  reindexRequested,
  requestReindex,
  saveCatalog,
  sourcesChanged,
  type BuildOptions,
} from "./catalog/build.ts";
import type { Capability, Catalog, CapabilityKind } from "./catalog/types.ts";
import { HybridIndex, type Scored } from "./index/search.ts";
import { selectCapabilities } from "./selector/index.ts";
import type { SelectorResult } from "./selector/types.ts";
import { ConnectionPool } from "./server/dispatch.ts";
import { Guard } from "./server/guard.ts";
import { fillPluginBody } from "./config/adapters/routerPlugins.ts";
import { readText } from "./util/fs.ts";
import { resolve as resolvePath } from "node:path";

export type RouteHit = {
  capability: Capability;
  reason: string;
  score: number;
  confidence?: number;
};

export type CallOutcome = {
  capability: Capability;
  /** "server/tool" — echoed into results so the transcript stays auditable. */
  source: string;
  content: any[];
  isError: boolean;
  structuredContent?: unknown;
};

/** Distinguishes a router-level refusal from a downstream transport failure. */
export class CapabilityError extends Error {
  constructor(message: string, readonly needsConfirmation = false) {
    super(message);
    this.name = "CapabilityError";
  }
}

export type RouteResult = {
  hits: RouteHit[];
  backend: string;
  model?: string;
  note?: string;
  /** How many candidates the index produced before the selector narrowed them. */
  considered: number;
};

/**
 * Owns the whole pipeline: catalog -> hybrid index -> selector -> dispatch.
 * Shared by the MCP server and the CLI so both behave identically.
 */
export class Router {
  /**
   * Mutable, because `serve` is a long-lived process. These start as the
   * catalog built at startup and are replaced wholesale by refresh().
   */
  catalog: Catalog;
  index: HybridIndex;
  /**
   * Also mutable, and for a sharper reason than the catalog: a server can be
   * *added* while this process is running — by `autorouter add`, by adoption
   * moving one out of a harness, or by the add_server tool. Resolving the config
   * once at startup would leave the running router indexing and dispatching to
   * the set of servers that existed when it booted, so a newly added server
   * would not appear until the host was restarted.
   */
  resolved: ResolvedConfig;
  guard: Guard;
  /**
   * In-flight refresh, so concurrent searches share one rebuild. Resolves to
   * whether the catalog was found stale (and a rebuild ran), which is the
   * verdict callers need without paying for a second staleness check.
   */
  private refreshing: Promise<boolean> | null = null;

  private constructor(
    resolved: ResolvedConfig,
    catalog: Catalog,
    index: HybridIndex,
    readonly pool: ConnectionPool,
    guard: Guard,
  ) {
    this.resolved = resolved;
    this.guard = guard;
    this.catalog = catalog;
    this.index = index;
  }

  static async create(
    opts: {
      cwd?: string;
      force?: boolean;
      reuse?: BuildOptions["reuse"];
      /**
       * Let embeddings warm up after create() returns. Only for `serve`: a
       * search meanwhile is lexical (HybridIndex.search without vectors), and
       * the host's first requests are not held behind embedding the catalog.
       * A one-shot command would exit before the vectors arrived, so it waits.
       */
      warmInBackground?: boolean;
    } = {},
  ): Promise<Router> {
    const resolved = await resolveConfig(opts.cwd);
    const { catalog, rebuilding } = await getCatalog(resolved, { force: opts.force, reuse: opts.reuse });
    const index = new HybridIndex(catalog.capabilities, resolved.config);
    if (opts.warmInBackground) void index.warmEmbeddings();
    else await index.warmEmbeddings();
    const router = new Router(
      resolved,
      catalog,
      index,
      new ConnectionPool(resolved.servers),
      new Guard(resolved.config),
    );
    if (rebuilding) router.adopt(resolved, rebuilding);
    return router;
  }

  /**
   * Takes over the background rebuild getCatalog started for a stale cached
   * catalog, as this router's in-flight refresh.
   *
   * Holding it in the refresh slot is what makes it the only build: a search
   * that finds the catalog stale shares it instead of starting another, and a
   * forced refresh waits it out before building again, as it would any other.
   * A one-shot command never waits on it, so it still exits promptly.
   */
  private adopt(resolved: ResolvedConfig, rebuilding: Promise<Catalog>): void {
    let run!: Promise<boolean>;
    run = (async () => {
      try {
        const catalog = await rebuilding;
        // retarget() does not wait for this build (see there); once the router
        // has moved to another workspace, this one's catalog must not land.
        if (resolvePath(this.resolved.cwd) === resolvePath(resolved.cwd)) await this.install(resolved, catalog);
      } catch {
        // Same as a failed refresh: keep serving the catalog we have.
      } finally {
        if (this.refreshing === run) this.refreshing = null;
        if (this.adopted === run) this.adopted = null;
      }
      return true;
    })();
    this.refreshing = run;
    this.adopted = run;
  }

  /** The refresh slot's occupant when it is an adopted background build. */
  private adopted: Promise<boolean> | null = null;

  /** Swaps in a built catalog, once its index is ready. */
  private async install(resolved: ResolvedConfig, catalog: Catalog): Promise<void> {
    const index = new HybridIndex(catalog.capabilities, resolved.config);
    await index.warmEmbeddings();
    // Swap only after the new index is fully built, so no search ever sees
    // a half-populated one.
    this.resolved = resolved;
    this.guard = new Guard(resolved.config);
    this.catalog = catalog;
    this.index = index;
    // Servers that failed at the previous build may now be reachable, and
    // a pooled connection created against the old grant would keep failing.
    // The entry list is replaced too, or a server added since startup is
    // indexed and then fails to dispatch.
    this.pool.setEntries(resolved.servers);
    this.pool.dropBegunBefore(await readRestarts());
  }

  /**
   * Rebuilds the catalog when it has gone stale, and swaps the live index.
   *
   * Without this, a `serve` process indexes once at startup and serves that
   * snapshot for its entire life. That is wrong in the one case that matters
   * most: a server which was unauthorized at startup contributes *no*
   * capabilities, so `autorouter login` followed by `reindex` fixes the file on
   * disk while every running host keeps searching a catalog the server is
   * missing from — and the model concludes the tool does not exist.
   *
   * The rebuild runs in the background and the caller is not blocked; a search
   * issued during it still answers from the current index.
   *
   * Resolves true when the catalog was stale (or the refresh was forced) and a
   * rebuild ran, even one that failed. Callers used to get that verdict from a
   * separate isStale() call first, which stat'd every source file and parsed
   * every grant a second time.
   */
  async refresh(opts: { force?: boolean } = {}): Promise<boolean> {
    if (this.refreshing) {
      const inFlight = this.refreshing;
      if (!opts.force) return inFlight;
      // A forced refresh exists to pick up a change the caller just made, and
      // the build in flight may have read the config before it. Wait it out,
      // then build again (or share a build that started after this call).
      await inFlight;
      if (this.refreshing) return this.refreshing;
    }

    // The slot is claimed before the first await. Checking staleness first left
    // a window in which two back-to-back requests both saw no refresh running
    // and each started a full rebuild.
    let run!: Promise<boolean>;
    run = (async () => {
      let stale = Boolean(opts.force);
      try {
        if (!stale) stale = await isStale(this.catalog, this.resolved.config.cacheTtlSec, this.resolved.install);
        if (!stale) return false;
        // Re-read the config, not just the catalog. The server list is an input
        // to the build, and the thing that most often changed since the last one
        // is precisely that list.
        const resolved = await resolveConfig(this.resolved.cwd);
        // A file changed, and nothing says the servers themselves did: those
        // whose entries are untouched keep what they listed. Age, a forced
        // refresh and a reindex requested from elsewhere are the cases that
        // exist to ask every server again.
        const fileChangeOnly =
          !opts.force &&
          !agedOut(this.catalog, this.resolved.config.cacheTtlSec) &&
          !(await reindexRequested(this.catalog));
        // The kept capabilities are the ones that survived the old `exclude`.
        const sameFilter =
          JSON.stringify(resolved.config.exclude) === JSON.stringify(this.resolved.config.exclude);
        const catalog = await buildCatalog(resolved, {
          force: opts.force,
          previous:
            fileChangeOnly && sameFilter ? { catalog: this.catalog, servers: this.resolved.servers } : undefined,
        });
        await saveCatalog(catalog);
        await this.install(resolved, catalog);
      } catch {
        // Keep serving what we have. A transient network failure during a
        // background rebuild must not take the router down.
      } finally {
        if (this.refreshing === run) this.refreshing = null;
      }
      return stale;
    })();
    this.refreshing = run;
    return run;
  }

  /**
   * Points the router at a different workspace.
   *
   * The catalog is per directory — a repo's `.mcp.json` servers and project
   * skills are part of it — so when the host reports a different root than the
   * one the process started in (Claude Code's roots/list), everything is
   * re-resolved for that root. A cached catalog for it is reused when fresh.
   * Returns false when the root did not change.
   */
  async retarget(cwd: string): Promise<boolean> {
    if (resolvePath(cwd) === resolvePath(this.resolved.cwd)) return false;
    // An adopted background build is not waited for. It rebuilds the
    // directory being left, which used to happen unobserved: holding the move
    // to the host's real workspace behind it (every server connected first)
    // would be a new delay. It checks the workspace before installing instead.
    while (this.refreshing && this.refreshing !== this.adopted) await this.refreshing;
    if (resolvePath(cwd) === resolvePath(this.resolved.cwd)) return false;

    const work = (async () => {
      const resolved = await resolveConfig(resolvePath(cwd));
      const { catalog, rebuilding } = await getCatalog(resolved);
      await this.install(resolved, catalog);
      // A stale cached catalog for the new root is being rebuilt. It takes
      // over the slot as the next refresh, as in create(), so the first search
      // there shares it rather than building a second time.
      if (rebuilding) this.adopt(resolved, rebuilding);
    })();
    // Retargeting holds the refresh slot. Otherwise a refresh that starts while
    // this is awaiting builds for the old directory and, finishing later,
    // overwrites the new workspace's state with it.
    const slot: Promise<boolean> = work
      .then(
        () => false,
        () => false,
      )
      .finally(() => {
        if (this.refreshing === slot) this.refreshing = null;
      });
    this.refreshing = slot;
    await work;
    return true;
  }

  /** True when the on-disk catalog has moved on from the one in memory. */
  async isStale(): Promise<boolean> {
    return await isStale(this.catalog, this.resolved.config.cacheTtlSec, this.resolved.install);
  }

  /**
   * True when a config, a grant or the reindex stamp changed under the catalog
   * in memory. Unlike isStale() it ignores age, so it is what a background
   * watcher asks: see sourcesChanged in catalog/build.ts.
   */
  async sourcesChanged(): Promise<boolean> {
    return await sourcesChanged(this.catalog, this.resolved.install);
  }

  /** As sourcesChanged(), but naming the changed state; see changedSources in catalog/build.ts. */
  async changedSources(): Promise<string | null> {
    return await changedSources(this.catalog, this.resolved.install);
  }

  /**
   * Asks every server again, here and in every other running router.
   *
   * The stamp is written first, so the catalog built here records it and this
   * router does not then see its own request as a change. The others see it on
   * their next look and rebuild in full: a moved stamp means a reindex was
   * asked for, which is exactly when an unchanged entry proves nothing.
   */
  async reindex(): Promise<void> {
    await requestReindex();
    await this.refresh({ force: true });
  }

  /** One-line inventory used in the router tool's own description. */
  summary(): string {
    const counts = new Map<string, number>();
    const servers = new Set<string>();
    for (const cap of this.catalog.capabilities) {
      counts.set(cap.kind, (counts.get(cap.kind) ?? 0) + 1);
      if (cap.server) servers.add(cap.server);
    }
    const parts = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`);
    const domains = [...servers].slice(0, 12).join(", ");
    return `${servers.size} providers · ${parts.join(" · ")}${domains ? ` · ${domains}` : ""}`;
  }

  /**
   * The names the model is told to search for: every server and plugin, and
   * every skill. Without them it has no way to connect "check my Linear
   * issues" or "make a .docx" to the router, and works around it instead.
   * Clipped, because the host repeats this text on every request.
   */
  inventory(): Inventory {
    return inventoryOf(this.catalog.capabilities);
  }

  /** Total tokens the catalog would cost if every capability were exposed. */
  fullSurfaceTokens(): number {
    return this.catalog.capabilities.reduce((sum, c) => sum + c.approxTokens, 0);
  }

  async route(
    query: string,
    opts: {
      kind?: CapabilityKind | CapabilityKind[];
      server?: string;
      limit?: number;
      harness?: string;
      server_handle?: Server;
    } = {},
  ): Promise<RouteResult> {
    const cfg = this.resolved.config;
    const candidates = await this.index.search(query, {
      kind: opts.kind,
      server: opts.server,
      limit: cfg.selector.candidates ?? 30,
    });

    const selection: SelectorResult = await selectCapabilities(query, candidates, {
      config: { ...cfg.selector, maxResults: opts.limit ?? cfg.selector.maxResults },
      harness: opts.harness ?? "cli",
      server: opts.server_handle,
    });

    const scoreById = new Map(candidates.map((c) => [c.capability.id, c.score]));
    const hits: RouteHit[] = [];
    for (const sel of selection.selections) {
      const cap = this.index.get(sel.id);
      if (!cap) continue;
      hits.push({
        capability: cap,
        reason: sel.reason,
        score: scoreById.get(sel.id) ?? 0,
        confidence: sel.confidence,
      });
    }

    return {
      hits,
      backend: selection.backend,
      model: selection.model,
      note: selection.note,
      considered: candidates.length,
    };
  }

  /** Index-only search, no selector. Used by `autorouter search --raw`. */
  async rawSearch(
    query: string,
    opts: { kind?: CapabilityKind | CapabilityKind[]; server?: string; limit?: number } = {},
  ): Promise<Scored[]> {
    return this.index.search(query, { ...opts, limit: opts.limit ?? 20 });
  }

  get(id: string): Capability | undefined {
    return this.index.get(id);
  }

  /** Full detail for one capability: schema for tools, body text for skills. */
  async describe(id: string): Promise<{ capability: Capability; body?: string } | null> {
    const capability = this.index.get(id);
    if (!capability) return null;
    let body: string | undefined;
    if (capability.bodyPath) {
      const text = await readText(capability.bodyPath);
      if (text !== null) body = await fillPluginBody(capability.bodyPath, text);
    }
    return { capability, body };
  }

  /**
   * Resolves a capability id to an actual invocation. Lives here rather than in
   * the MCP server so the CLI, the server, and tests all take the same path —
   * including the guard check, which must not be skippable by a caller.
   */
  async call(
    id: string,
    args: unknown = {},
    opts: { confirmed?: boolean } = {},
  ): Promise<CallOutcome> {
    const capability = this.index.get(id);
    if (!capability) throw new CapabilityError(`No capability with id "${id}".`);

    if (this.guard.requiresConfirmation(capability) && !opts.confirmed) {
      throw new CapabilityError(this.guard.confirmationMessage(capability, args), true);
    }

    // Skills, commands and agents are instructions, not RPCs: returning the
    // body *is* the invocation.
    if (capability.kind === "skill" || capability.kind === "command" || capability.kind === "agent") {
      const found = await this.describe(id);
      return {
        capability,
        source: capability.id,
        content: [
          {
            type: "text",
            text: found?.body
              ? `${capability.id} is a ${capability.kind}; follow these instructions directly.\n\n${found.body.trim()}`
              : `${capability.id} has no instruction body.`,
          },
        ],
        isError: false,
      };
    }

    const parsed = parseCapabilityId(capability.id);
    if (!parsed.server) throw new CapabilityError(`${capability.id} has no owning server.`);
    const source = `${parsed.server}/${capability.name}`;

    if (capability.kind === "resource" && capability.uri) {
      const res = await this.pool.readResource(parsed.server, capability.uri);
      return {
        capability,
        source,
        content: [
          {
            type: "text",
            text: res.contents
              .map((c: any) => c.text ?? `[${c.mimeType ?? "binary"} at ${c.uri}]`)
              .join("\n\n"),
          },
        ],
        isError: false,
      };
    }

    if (capability.kind === "prompt") {
      const res = await this.pool.getPrompt(
        parsed.server,
        capability.name,
        (args ?? {}) as Record<string, string>,
      );
      return {
        capability,
        source,
        content: [
          {
            type: "text",
            text: res.messages
              .map((m: any) => `${m.role}: ${m.content?.text ?? JSON.stringify(m.content)}`)
              .join("\n\n"),
          },
        ],
        isError: false,
      };
    }

    // A downstream tool that rejects its arguments throws a protocol error
    // rather than returning isError. That is a normal tool outcome, not a router
    // failure, so it must reach the model as content it can act on — a stack
    // trace here would just be noise the caller cannot use.
    let res: any;
    try {
      res = await this.pool.callTool(parsed.server, capability.name, args);
    } catch (err) {
      return {
        capability,
        source,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      };
    }
    return {
      capability,
      source,
      content: res.content ?? [],
      isError: res.isError === true,
      structuredContent: res.structuredContent,
    };
  }

  async close(): Promise<void> {
    await this.pool.closeAll();
  }
}

/** "mcp:supabase/execute_sql" -> { kind, server, name } */
export function parseCapabilityId(id: string): { prefix: string; server?: string; name: string } {
  const colon = id.indexOf(":");
  if (colon === -1) return { prefix: "", name: id };
  const prefix = id.slice(0, colon);
  const rest = id.slice(colon + 1);
  const slash = rest.indexOf("/");
  if (slash === -1) return { prefix, name: rest };
  return { prefix, server: rest.slice(0, slash), name: rest.slice(slash + 1) };
}

/** Server and skill names, each a comma-separated list or "" when there are none. */
export type Inventory = { servers: string; skills: string };

export function inventoryOf(capabilities: Capability[]): Inventory {
  // A plugin's server is catalogued as "plugin:server"; the plugin's name is
  // the word a request would use, and is usually listed already.
  const servers = capabilities
    .map((c) => c.server?.split(":")[0])
    .filter((s): s is string => Boolean(s));
  const skills = capabilities.filter((c) => c.kind === "skill").map((c) => c.name);
  return {
    servers: clip(servers.map((label) => ({ label, count: 1 })), 320),
    skills: clip(families(skills), 480),
  };
}

type Entry = { label: string; count: number };

/**
 * Skill names with large families folded into one entry: five skills called
 * cloudflare-something become "cloudflare*". A big library otherwise spends
 * the whole budget on whichever family sorts first.
 */
function families(names: string[]): Entry[] {
  const distinct = [...new Set(names)];
  const head = (name: string) => name.split(/[-_:]/)[0]!;
  const sizes = new Map<string, number>();
  for (const name of distinct) sizes.set(head(name), (sizes.get(head(name)) ?? 0) + 1);
  const out: Entry[] = [];
  const folded = new Set<string>();
  for (const name of distinct) {
    const h = head(name);
    const size = sizes.get(h)!;
    if (size < 3) out.push({ label: name, count: 1 });
    else if (!folded.has(h)) {
      folded.add(h);
      out.push({ label: `${h}*`, count: size });
    }
  }
  return out;
}

/** Distinct names in catalog order, up to `maxChars`, then "+N more". */
export function clipNames(names: string[], maxChars: number): string {
  return clip(names.map((label) => ({ label, count: 1 })), maxChars);
}

function clip(entries: Entry[], maxChars: number): string {
  const seen = new Set<string>();
  const distinct = entries.filter((e) => !seen.has(e.label) && seen.add(e.label));
  const kept: string[] = [];
  let used = 0;
  let rest = 0;
  for (const entry of distinct) {
    // The first entry is always kept, so a list is never just "+N more".
    if (rest || (kept.length && used + entry.label.length + 2 > maxChars)) {
      rest += entry.count;
      continue;
    }
    kept.push(entry.label);
    used += entry.label.length + 2;
  }
  return rest > 0 ? `${kept.join(", ")} +${rest} more` : kept.join(", ");
}
