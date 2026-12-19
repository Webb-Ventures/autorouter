import net from "node:net";
import { statSync } from "node:fs";
import { chmod, lstat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Router } from "../router.ts";
import { runSession, type SessionRouters } from "../server/index.ts";
import { ensureDir, exists, removePath, writeText } from "../util/fs.ts";
import { homeDir } from "../util/paths.ts";
import { envIdentity, installSessionEnv, sessionEnvFrom, withSessionEnv } from "../util/env.ts";

/**
 * `autorouter daemon`: one process that serves every session.
 *
 * Each harness session runs the relay (relay/, a few MB of Go) as its MCP
 * server instead of a whole `serve`. The relay connects here over a Unix
 * socket, sends one hello line naming the session's folder, and from then on
 * passes bytes. Sessions in the same folder share one Router — one catalog,
 * one watcher, one rebuild per change — and every router shares downstream
 * connections (see ConnectionPool), so a server runs once, not per session.
 *
 * There is one daemon per user, home and installed version: the relay names
 * the socket from HOME, AUTOROUTER_HOME and the install alone. The rest of the
 * environment that changes what the router reads (CLAUDE_CONFIG_DIR, the
 * other AUTOROUTER_* settings, API keys) comes in the hello, and the session
 * runs under it (see util/env.ts); sessions share a router only when both
 * folder and environment match.
 */

/** The first line a relay sends. */
export type Hello = {
  v: 1;
  cwd?: string;
  pid?: number;
  relay?: string;
  /**
   * The session's own values for the session variables; one left out is
   * unset. Relays from before one daemon per user send none: they hashed
   * their environment into the socket, so the daemon's own is theirs.
   */
  env?: Record<string, string>;
};

const HELLO_LIMIT = 64 * 1024;
const DEFAULT_IDLE_SEC = 600;
/** How long a folder's router outlives its last session, for the next one to reuse. */
const ROUTER_LINGER_MS = 5 * 60_000;

function log(message: string): void {
  process.stderr.write(`[autorouter daemon] ${new Date().toISOString()} ${message}\n`);
}

/**
 * Routers by folder, each held by the sessions working there. One whose last
 * session left lingers for a while, since sessions come and go in the same
 * few folders, and building a catalog is the expensive part.
 */
export class RouterHub implements SessionRouters {
  /** By folder and session environment (see util/env.ts). */
  private byCwd = new Map<
    string,
    { cwd: string; router: Promise<Router>; refs: number; linger?: ReturnType<typeof setTimeout> }
  >();

  constructor(private lingerMs = ROUTER_LINGER_MS) {}

  private keyOf(cwd: string): string {
    return `${resolve(cwd)}\u0000${envIdentity()}`;
  }

  async acquire(cwd: string): Promise<Router> {
    const key = this.keyOf(cwd);
    let held = this.byCwd.get(key);
    if (!held) {
      const router = Router.create({ cwd: resolve(cwd), warmInBackground: true });
      held = { cwd: resolve(cwd), router, refs: 0 };
      const entry = held;
      router.catch(() => {
        if (this.byCwd.get(key) === entry) this.byCwd.delete(key);
      });
      this.byCwd.set(key, held);
    }
    if (held.linger) clearTimeout(held.linger);
    held.linger = undefined;
    held.refs++;
    try {
      return await held.router;
    } catch (err) {
      held.refs--;
      throw err;
    }
  }

  async retarget(current: Router, cwd: string): Promise<Router | null> {
    if (resolve(cwd) === resolve(current.resolved.cwd)) return null;
    const next = await this.acquire(cwd);
    await this.release(current);
    return next;
  }

  async release(router: Router): Promise<void> {
    for (const [key, held] of this.byCwd) {
      if ((await held.router.catch(() => null)) !== router) continue;
      if (--held.refs > 0) return;
      held.linger = setTimeout(() => {
        if (this.byCwd.get(key) !== held || held.refs > 0) return;
        this.byCwd.delete(key);
        router.close().catch(() => {});
      }, this.lingerMs);
      held.linger.unref();
      return;
    }
  }

  /** Folders with a router, held or lingering. */
  folders(): string[] {
    return [...new Set([...this.byCwd.values()].map((held) => held.cwd))];
  }

  /** Routers, held or lingering, counting one per folder and environment. */
  size(): number {
    return this.byCwd.size;
  }

  async closeAll(): Promise<void> {
    const all = [...this.byCwd.values()];
    this.byCwd.clear();
    await Promise.all(
      all.map(async (held) => {
        if (held.linger) clearTimeout(held.linger);
        await (await held.router.catch(() => null))?.close().catch(() => {});
      }),
    );
  }
}

/** Reads the hello line, leaving everything after it unread on the socket. */
function readHello(socket: net.Socket): Promise<Hello> {
  return new Promise((resolveHello, reject) => {
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const newline = buffered.indexOf(0x0a);
      if (newline === -1) {
        if (buffered.length > HELLO_LIMIT) fail(new Error("hello line too long"));
        return;
      }
      cleanup();
      // Paused, or whatever arrives before the session's transport listens
      // is read with nobody to hand it to, and the host's initialize is lost.
      socket.pause();
      const rest = buffered.subarray(newline + 1);
      if (rest.length) socket.unshift(rest);
      try {
        const hello = JSON.parse(buffered.subarray(0, newline).toString("utf8")) as Hello;
        if (hello?.v !== 1) throw new Error(`unsupported hello version ${String(hello?.v)}`);
        resolveHello(hello);
      } catch (err) {
        reject(err);
      }
    };
    const onEnd = () => fail(new Error("closed before hello"));
    const fail = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", fail);
    };
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("error", fail);
  });
}

/** The session's folder, or the home directory when the relay named none that exists. */
function sessionCwd(hello: Hello): string {
  const cwd = hello.cwd;
  try {
    if (cwd && isAbsolute(cwd) && statSync(cwd).isDirectory()) return cwd;
  } catch {}
  return homeDir();
}

/** Whether something already answers on `socket`. */
function answering(socket: string): Promise<boolean> {
  return new Promise((done) => {
    const probe = net.connect(socket);
    probe.once("connect", () => {
      probe.destroy();
      done(true);
    });
    probe.once("error", () => done(false));
  });
}

export async function runDaemon(opts: { socket: string; idleSec?: number }): Promise<number> {
  const socket = resolve(opts.socket);
  const idleMs = Math.max(0, opts.idleSec ?? DEFAULT_IDLE_SEC) * 1000;
  await ensureDir(dirname(socket));
  // The relay moves the socket to /tmp/autorouter-<uid> when the usual path is
  // too long for a socket; a directory there someone else made is not ours.
  const dirInfo = await lstat(dirname(socket));
  if (!dirInfo.isDirectory() || (process.getuid && dirInfo.uid !== process.getuid())) {
    log(`${dirname(socket)} is not a directory of this user's; refusing to listen there`);
    return 1;
  }
  await chmod(dirname(socket), 0o700).catch(() => {});

  // Two relays can start a daemon at once; the second finds the first.
  if (await exists(socket)) {
    if (await answering(socket)) {
      log(`already running on ${socket}`);
      return 0;
    }
    await removePath(socket);
  }

  installSessionEnv();
  const hub = new RouterHub();
  let sessions = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  const pidFile = `${socket}.pid`;

  const server = net.createServer((conn) => {
    sessions++;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
    void handle(conn).finally(() => {
      sessions--;
      conn.destroy();
      if (!sessions) armIdle();
    });
  });

  async function handle(conn: net.Socket): Promise<void> {
    let hello: Hello;
    try {
      hello = await readHello(conn);
    } catch (err) {
      log(`dropped a connection: ${(err as Error).message}`);
      return;
    }
    // Everything the session does, the router it gets included, runs under
    // its own environment.
    if (hello.env === undefined) return serve(conn, hello);
    const env = sessionEnvFrom(hello.env);
    return withSessionEnv(env, () => serve(conn, hello));
  }

  async function serve(conn: net.Socket, hello: Hello): Promise<void> {
    const cwd = sessionCwd(hello);
    let router: Router;
    try {
      router = await hub.acquire(cwd);
    } catch (err) {
      // The relay sees the socket close before any answer, and serves this
      // session itself instead.
      log(`no router for ${cwd}: ${(err as Error).message}`);
      return;
    }
    log(`session from pid ${hello.pid ?? "?"} in ${cwd} (${sessions} open)`);
    const transport = new StdioServerTransport(conn, conn);
    const start = transport.start.bind(transport);
    transport.start = async () => {
      await start();
      conn.resume();
    };
    await runSession(transport, router, hub, (hangUp) => {
      conn.once("end", hangUp);
      conn.once("close", hangUp);
      conn.once("error", hangUp);
    });
  }

  function armIdle(): void {
    if (stopping || !idleMs) return;
    idleTimer = setTimeout(() => void stop(`idle for ${idleMs / 1000}s`), idleMs);
  }

  async function stop(why: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    log(`stopping: ${why}`);
    server.close();
    await removePath(socket).catch(() => {});
    await removePath(pidFile).catch(() => {});
    await hub.closeAll();
    process.exit(0);
  }

  const previousMask = process.umask(0o077);
  try {
    await new Promise<void>((listening, failed) => {
      server.once("error", failed);
      server.listen(socket, () => {
        server.off("error", failed);
        listening();
      });
    });
  } catch (err) {
    // Lost the race to another daemon starting on the same socket.
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE" && (await answering(socket))) return 0;
    throw err;
  } finally {
    process.umask(previousMask);
  }
  await writeText(pidFile, `${process.pid}\n`);
  log(`listening on ${socket}`);
  armIdle();

  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
  // Never exits on its own otherwise: the server keeps the loop alive.
  await new Promise<void>(() => {});
  return 0;
}
