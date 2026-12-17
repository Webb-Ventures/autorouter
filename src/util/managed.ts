import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { open, readFile, rm, stat } from "node:fs/promises";
import net from "node:net";
import { join } from "node:path";
import type { ManagedStart, ServerEntry } from "../config/types.ts";
import { ensureDir, readText, writeText } from "./fs.ts";
import { homeDir } from "./paths.ts";
import { run } from "./proc.ts";

/**
 * Local HTTP servers the router starts itself (an http entry with `start`).
 *
 * Every harness runs its own router process, so "start it" cannot mean "spawn
 * it as my child": the second router would collide on the port, and the server
 * would die with whichever session happened to open first. Instead the process
 * is launched detached and the port is the source of truth — a router that
 * finds it answering uses it, one that does not takes a lock file, starts it,
 * and waits. Nothing here uses Bun APIs; see util/proc.ts for why.
 */

export type ManagedEntry = Extract<ServerEntry, { transport: "http" }> & { start: ManagedStart };

type State = {
  pid: number;
  key: string;
  name: string;
  url: string;
  startedAt: number;
  /** The process's start time as `ps` reports it; tells our pid from a reused one. */
  born?: string;
};

const DEFAULT_READY_TIMEOUT_SEC = 60;
const POLL_MS = 150;

export function isManaged(entry: ServerEntry | undefined): entry is ManagedEntry {
  return !!entry && entry.transport === "http" && !!entry.start;
}

/**
 * Not the cache dir: that is fair game for cleanup, and losing the pid file
 * means losing the ability to restart or stop a server we launched.
 */
function managedDir(): string {
  return join(homeDir(), ".autorouter", "managed");
}

function endpoint(url: string): { host: string; port: number } {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return { host, port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80 };
}

/** Keyed by port, not name: the port is the thing only one process can hold. */
function paths(url: string) {
  const { host, port } = endpoint(url);
  const base = join(managedDir(), `${host}-${port}`.replace(/[^a-zA-Z0-9.-]+/g, "_"));
  return { state: `${base}.json`, lock: `${base}.lock`, log: `${base}.log` };
}

export function managedLogPath(url: string): string {
  return paths(url).log;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isListening(url: string, timeoutMs = 500): Promise<boolean> {
  const { host, port } = endpoint(url);
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, we just may not signal it.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * When the process started, or null where that cannot be read (Windows, a `ps`
 * without lstart). A pid alone is not an identity: the server can crash and the
 * number be handed to something unrelated, which a later restart or `stop`
 * would then signal.
 */
async function birth(pid: number): Promise<string | null> {
  if (process.platform === "win32") return null;
  try {
    const res = await run("ps", ["-o", "lstart=", "-p", String(pid)], {
      // The format follows the locale, and routers do not share one.
      env: { ...process.env, LC_ALL: "C" },
      timeoutMs: 2000,
    });
    return res.code === 0 ? res.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

/** The recorded launch, only while that same process is still running. */
async function readState(url: string): Promise<State | null> {
  const text = await readText(paths(url).state);
  if (!text) return null;
  try {
    const s = JSON.parse(text) as State;
    if (typeof s.pid !== "number" || !alive(s.pid)) return null;
    if (s.born) {
      const now = await birth(s.pid);
      if (now && now !== s.born) return null;
    }
    return s;
  } catch {
    return null;
  }
}

/**
 * Takes the per-port lock, or returns null when another router holds it.
 *
 * A holder that died mid-start leaves the file behind, so a lock whose pid is
 * gone — or that has outlived any plausible start — is removed and retried.
 */
async function tryLock(path: string, staleAfterMs: number): Promise<(() => Promise<void>) | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      return () => rm(path, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const holder = Number.parseInt((await readText(path)) ?? "", 10);
    let age = 0;
    try {
      age = Date.now() - (await stat(path)).mtimeMs;
    } catch {
      continue; // Released between the two calls; try again.
    }
    // An empty file is a holder between create and write, not a dead one.
    const dead = Number.isFinite(holder) ? !alive(holder) : age > 2000;
    if (!dead && age < staleAfterMs) return null;
    await rm(path, { force: true });
  }
  return null;
}

async function terminate(pid: number): Promise<void> {
  const signal = (sig: NodeJS.Signals) => {
    try {
      // Detached, so it leads its own process group: signalling the group also
      // reaches what a launcher like uvx or npx spawned underneath itself.
      if (process.platform !== "win32") process.kill(-pid, sig);
      else process.kill(pid, sig);
    } catch {
      try {
        process.kill(pid, sig);
      } catch {}
    }
  };
  signal("SIGTERM");
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(POLL_MS);
  if (alive(pid)) signal("SIGKILL");
}

async function logTail(url: string, lines = 15): Promise<string> {
  try {
    const text = (await readFile(paths(url).log, "utf8")).trimEnd();
    if (!text) return "";
    return `\n${text.split("\n").slice(-lines).map((l) => `  | ${l}`).join("\n")}`;
  } catch {
    return "";
  }
}

/**
 * Makes sure the entry's server is answering, starting it if nobody has.
 *
 * Resolves as soon as the port accepts a connection. A server that is running
 * but was launched from an older `start` block is restarted, so editing the
 * config takes effect without hunting down the process by hand; one that
 * something else started (the user, a launch agent) is used as it is.
 *
 * Reports what it took: "running" when the server was already answering (or
 * came up under another router while this one waited), "started" and
 * "restarted" when this call launched it. `onLaunch` fires just before a
 * launch, which is the only branch that can take long enough to need saying.
 */
export async function ensureManaged(
  entry: ManagedEntry,
  opts: { onLaunch?: (restart: boolean) => void } = {},
): Promise<"running" | "started" | "restarted"> {
  const { start, url, name } = entry;
  const p = paths(url);
  const budgetMs = (start.readyTimeoutSec ?? DEFAULT_READY_TIMEOUT_SEC) * 1000;
  const deadline = Date.now() + budgetMs;
  const current = async () => {
    const [up, state] = [await isListening(url), await readState(url)];
    return { up, state, outdated: !!state && state.key !== start.key };
  };

  await ensureDir(managedDir());
  for (;;) {
    const seen = await current();
    if (seen.up && !seen.outdated) return "running";
    if (Date.now() > deadline) {
      throw new Error(
        `${name}: nothing answered at ${url} within ${budgetMs / 1000}s of starting ` +
          `\`${[start.command, ...start.args].join(" ")}\`. Log: ${p.log}${await logTail(url)}`,
      );
    }

    const release = await tryLock(p.lock, budgetMs + 30_000);
    if (!release) {
      await sleep(POLL_MS); // Another router is starting it; wait for the port.
      continue;
    }
    try {
      // Re-read under the lock: the previous holder may have just finished.
      const now = await current();
      if (now.up && !now.outdated) return "running";
      const restart = !!now.state && now.outdated;
      if (now.state && now.outdated) {
        await terminate(now.state.pid);
        await rm(p.state, { force: true });
      } else if (now.state) {
        // Ours and current, just not listening yet — its starter gave up or
        // exited mid-boot. A second copy would only fight it for the port.
        const pid = now.state.pid;
        try {
          await waitForPort(entry, deadline, () => (alive(pid) ? null : "exited"));
        } catch (err) {
          // Hung rather than slow: clear it so the next attempt starts fresh.
          if (alive(pid)) await terminate(pid);
          await rm(p.state, { force: true });
          throw err;
        }
        return "running";
      }
      opts.onLaunch?.(restart);
      await launch(entry, deadline);
      return restart ? "restarted" : "started";
    } finally {
      await release();
    }
  }
}

async function launch(entry: ManagedEntry, deadline: number): Promise<void> {
  const { start, url, name } = entry;
  const p = paths(url);

  // Truncated per run: this is "why did the last start fail", not an archive.
  const fd = openSync(p.log, "w");
  let exited: string | null = null;
  let child;
  try {
    child = spawn(start.command, start.args, {
      cwd: start.cwd,
      // Inherit, for the same reason stdio servers do: uvx and npx resolve via PATH.
      env: { ...process.env, ...(start.env ?? {}) },
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  child.once("error", (err) => (exited = err.message));
  child.once("exit", (code, signal) => (exited = signal ? `killed by ${signal}` : `exited with code ${code}`));
  // It must outlive this router: other sessions are about to depend on it.
  child.unref();

  if (child.pid) {
    const born = (await birth(child.pid)) ?? undefined;
    const state: State = { pid: child.pid, key: start.key, name, url, startedAt: Date.now(), born };
    await writeText(p.state, `${JSON.stringify(state, null, 2)}\n`);
  }

  try {
    await waitForPort(entry, deadline, () => exited);
  } catch (err) {
    if (child.pid && alive(child.pid)) await terminate(child.pid);
    await rm(p.state, { force: true });
    throw err;
  }
}

async function waitForPort(
  entry: ManagedEntry,
  deadline: number,
  exited: () => string | null,
): Promise<void> {
  const { start, url, name } = entry;
  const what = `\`${[start.command, ...start.args].join(" ")}\``;
  for (;;) {
    if (await isListening(url)) return;
    const gone = exited();
    if (gone) {
      throw new Error(
        `${name}: ${what} ${gone} before anything answered at ${url}. ` +
          `Log: ${paths(url).log}${await logTail(url)}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${name}: ${what} is running but nothing answered at ${url} in time. ` +
          `Raise "readyTimeoutSec" if it is just slow to boot. Log: ${paths(url).log}${await logTail(url)}`,
      );
    }
    await sleep(POLL_MS);
  }
}

/**
 * Stops a server a router launched. False when there is none — including when
 * the port is held by a process the router did not start, which is not its to
 * kill.
 */
export async function stopManaged(url: string): Promise<boolean> {
  const state = await readState(url);
  if (!state) return false;
  await terminate(state.pid);
  await rm(paths(url).state, { force: true });
  return true;
}
