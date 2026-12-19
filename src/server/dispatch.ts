import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ServerEntry } from "../config/types.ts";
import { connect, withTimeout } from "../catalog/providers/mcp.ts";
import { authHint } from "../config/oauth.ts";
import { isManaged } from "../util/managed.ts";
import { envIdentity } from "../util/env.ts";

/**
 * Replaces an error with its actionable form, keeping the original when
 * authHint() had nothing to add — an unrelated failure should not be reworded
 * into something that looks like an auth problem.
 */
/**
 * True when a request failed because the server behind it is gone or was
 * replaced: the port refuses, or it answers but no longer knows our session.
 * Either way the request was never run, so sending it again is safe.
 */
function lostServer(err: unknown): boolean {
  let cur: any = err;
  for (let depth = 0; cur && depth < 8; depth++) {
    const codes = [cur, ...(Array.isArray(cur.errors) ? cur.errors : [])].map((e: any) => e?.code);
    if (codes.some((c) => c === "ECONNREFUSED" || c === "ConnectionRefused" || c === 404)) return true;
    cur = cur.cause;
  }
  return false;
}

function hinted(server: string, err: unknown, entry?: ServerEntry): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const hint = authHint(server, err, entry?.transport === "http" ? entry.oauth : undefined);
  return hint === raw ? (err instanceof Error ? err : new Error(raw)) : new Error(hint);
}

/** Whether two entries launch or reach the same thing (origin is bookkeeping). */
function sameTarget(a: ServerEntry, b: ServerEntry): boolean {
  return JSON.stringify({ ...a, origin: "" }) === JSON.stringify({ ...b, origin: "" });
}

/**
 * One live connection to a downstream server, shared by every pool whose entry
 * launches or reaches exactly the same thing.
 *
 * A `serve` process has one pool, so this changes nothing there. The daemon
 * holds a router per project folder, each with its own pool, and the sessions
 * in it would otherwise start firebase, semble and the rest once per folder.
 */
type Slot = {
  key: string;
  client: Promise<Client>;
  /** Pools holding it. The connection closes when the last one lets go. */
  refs: number;
  /** When the connection was begun, to tell one that predates an update. */
  begun: number;
  /** Told when the server goes away on its own (the process died, the socket closed). */
  onLost: Set<() => void>;
};

const slots = new Map<string, Slot>();

/**
 * The entry, plus the session environment its process would inherit: one
 * daemon serves sessions with different CLAUDE_CONFIG_DIRs and API keys, and a
 * child started for one must not answer another.
 */
function targetKey(entry: ServerEntry): string {
  return JSON.stringify({ ...entry, origin: "", session: envIdentity() });
}

function lease(entry: ServerEntry): Slot {
  const key = targetKey(entry);
  let slot = slots.get(key);
  if (!slot) {
    const fresh: Slot = { key, client: undefined as never, refs: 0, begun: Date.now(), onLost: new Set() };
    fresh.client = connect(entry).then((client) => {
      client.onclose = () => {
        retire(fresh);
        for (const lost of [...fresh.onLost]) lost();
      };
      return client;
    });
    // A failed connect is not offered to the next caller; it tries afresh.
    fresh.client.catch(() => retire(fresh));
    slots.set(key, fresh);
    slot = fresh;
  }
  slot.refs++;
  return slot;
}

/** New leases get a new connection; holders of this one keep it until they let go. */
function retire(slot: Slot): void {
  if (slots.get(slot.key) === slot) slots.delete(slot.key);
}

async function release(slot: Slot): Promise<void> {
  if (--slot.refs > 0) return;
  retire(slot);
  try {
    await (await slot.client).close();
  } catch {}
}

/** How many downstream connections are open or opening in this process. For tests. */
export function sharedConnections(): number {
  return slots.size;
}

/**
 * Lazily-opened, reused connections to downstream servers. Nothing is spawned
 * until a capability from that server is actually called, which is what makes
 * the router cheap: 20 configured servers cost zero processes at rest.
 */
export class ConnectionPool {
  private leases = new Map<string, { slot: Slot; lost: () => void }>();
  private byName = new Map<string, ServerEntry>();

  constructor(entries: ServerEntry[]) {
    for (const e of entries) this.byName.set(e.name, e);
  }

  entry(name: string): ServerEntry | undefined {
    return this.byName.get(name);
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  /**
   * Lets go of this pool's connection to `name`. `stale` also keeps every
   * other pool from being handed it: the server was updated, or the grant it
   * was opened with has been replaced.
   */
  private drop(name: string, stale = false): Promise<void> {
    const held = this.leases.get(name);
    if (!held) return Promise.resolve();
    this.leases.delete(name);
    held.slot.onLost.delete(held.lost);
    if (stale) retire(held.slot);
    return release(held.slot);
  }

  /**
   * Replaces the known servers, dropping the connections that no longer match.
   *
   * Called on refresh, because the set of servers is not fixed for the life of
   * the process — one can be added while it runs. An entry edited in place (a
   * new URL, a new env block) or removed has its client closed, since a pooled
   * connection to the old target would keep answering as if nothing changed.
   * Unchanged entries keep theirs: a refresh runs whenever any watched config
   * file changes, and closing every client each time failed whatever call
   * happened to be in flight.
   */
  setEntries(entries: ServerEntry[]): void {
    const next = new Map(entries.map((e) => [e.name, e]));
    for (const name of [...this.leases.keys()]) {
      const before = this.byName.get(name);
      const after = next.get(name);
      if (before && after && sameTarget(before, after)) continue;
      void this.drop(name);
    }
    this.byName = next;
  }

  async get(serverName: string): Promise<Client> {
    const existing = this.leases.get(serverName);
    if (existing) {
      try {
        return await existing.slot.client;
      } catch {
        // Only drop the lease that failed. A concurrent caller may already
        // have replaced it with a fresh connection, and dropping that one
        // would orphan a live client nobody will close.
        if (this.leases.get(serverName) === existing) void this.drop(serverName);
        else return this.get(serverName);
      }
    }
    const entry = this.byName.get(serverName);
    if (!entry) throw new Error(`unknown server: ${serverName}`);

    const slot = lease(entry);
    // Drop the lease when the process dies so the next call reconnects.
    const held = {
      slot,
      lost: () => {
        if (this.leases.get(serverName) === held) void this.drop(serverName);
      },
    };
    slot.onLost.add(held.lost);
    this.leases.set(serverName, held);
    try {
      return await slot.client;
    } catch (err) {
      if (this.leases.get(serverName) === held) void this.drop(serverName);
      // A grant can expire between a reindex and a call, so the actionable
      // message has to exist on this path too, not just at index time.
      throw hinted(serverName, err, entry);
    }
  }

  /**
   * Runs a request against a pooled client, rewriting auth failures.
   *
   * Connecting is not the only place a grant can turn out to be wrong. A
   * too-narrow one connects and lists perfectly well and only fails on the one
   * capability that needed the scope it lacks, so the translation has to sit on
   * the request itself rather than on the handshake.
   */
  private async request<T>(serverName: string, run: (client: Client) => Promise<T>): Promise<T> {
    const client = await this.get(serverName);
    try {
      return await run(client);
    } catch (err) {
      // A managed server outlives no reboot, and another router restarts it
      // when its `start` block changes. The pooled client is then pointing at
      // nothing; reconnecting goes back through connect(), which starts it.
      if (!isManaged(this.byName.get(serverName)) || !lostServer(err)) {
        throw hinted(serverName, err, this.byName.get(serverName));
      }
    }
    void this.drop(serverName, true);
    try {
      return await run(await this.get(serverName));
    } catch (err) {
      throw hinted(serverName, err, this.byName.get(serverName));
    }
  }

  async callTool(serverName: string, name: string, args: unknown, timeoutMs = 120_000) {
    return this.request(serverName, (client) =>
      withTimeout(
        client.callTool({ name, arguments: (args ?? {}) as Record<string, unknown> }, undefined, {
          timeout: timeoutMs,
        }),
        timeoutMs + 5000,
        `${serverName}/${name}`,
      ),
    );
  }

  async getPrompt(serverName: string, name: string, args: Record<string, string> = {}) {
    return this.request(serverName, (client) => client.getPrompt({ name, arguments: args }));
  }

  async readResource(serverName: string, uri: string) {
    return this.request(serverName, (client) => client.readResource({ uri }));
  }

  /**
   * Drops the connections begun before their server was last updated in place.
   *
   * `autorouter update <name>` fetches a newer release or restarts the server,
   * and the entry is the same afterwards, so setEntries keeps the connection: a
   * stdio one is the old process itself, and would go on answering with the old
   * release for as long as the session lived.
   */
  dropBegunBefore(updated: Record<string, number>): void {
    for (const [name, held] of [...this.leases]) {
      if (held.slot.begun >= (updated[name] ?? 0)) continue;
      void this.drop(name, true);
    }
  }

  /**
   * Drops every pooled connection without waiting for them to close.
   *
   * Called after a reindex: a client connected under a grant that has since
   * been replaced keeps failing, and there is no way to re-authenticate one in
   * place. The next call reconnects with whatever is on disk now.
   */
  reset(): void {
    for (const name of [...this.leases.keys()]) void this.drop(name, true);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.leases.keys()].map((name) => this.drop(name)));
  }
}
