import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLI, fake, node } from "./support.ts";

/**
 * The relay and the daemon, end to end: a real Go relay per session, started
 * the way a harness starts it, handing sessions to one daemon over its socket.
 */

const go = process.env.GO || "go";
function haveGo(): boolean {
  try {
    execFileSync(go, ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const runnable = process.platform !== "win32" && haveGo();

describe.skipIf(!runnable)("one daemon for every session", () => {
  let dir: string;
  let relay: string;
  let socket: string;
  let launchLog: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "autorouter-daemon-"));
    const bin = join(dir, ".autorouter", "bin");
    await mkdir(bin, { recursive: true });
    relay = join(bin, "autorouter-relay");
    execFileSync(go, ["build", "-o", relay, "."], {
      cwd: join(__dirname, "..", "relay"),
      env: { ...process.env, CGO_ENABLED: "0" },
    });
    await writeFile(
      join(bin, "relay.json"),
      JSON.stringify({ node: process.execPath, args: node(CLI).args, version: "test" }),
    );
    launchLog = join(dir, "launches.log");
    await writeFile(
      join(dir, "autorouter.json"),
      JSON.stringify({
        import: [],
        skillPaths: [],
        selector: { mode: "off" },
        servers: { fake: { ...fake(), env: { FAKE_MCP_LAUNCH_LOG: launchLog } } },
      }),
    );
    for (const project of ["alpha", "beta"]) await mkdir(join(dir, project), { recursive: true });
    // Where the relay puts the socket: beside bin/, or under /tmp when that
    // path is too long for one (macOS temp folders are).
    socket = execFileSync(relay, ["--socket"], { env: sessionEnv("alpha"), encoding: "utf8" }).trim();
  }, 120_000);

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
    for (const pid of await daemonPids()) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    await sleep(500);
    await rm(`${socket}.log`, { force: true });
    await rm(dir, { recursive: true, force: true });
  });

  async function daemonPids(sock = socket): Promise<number[]> {
    const pid = await readFile(`${sock}.pid`, "utf8").catch(() => "");
    return pid.trim() ? [Number(pid.trim())] : [];
  }

  function sessionEnv(project: string, extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(process.env as Record<string, string>),
      ...extra,
      AUTOROUTER_HOME: dir,
      AUTOROUTER_CONFIG: join(dir, "autorouter.json"),
      AUTOROUTER_CACHE_DIR: join(dir, "cache"),
      CLAUDE_PROJECT_DIR: join(dir, project),
    };
  }

  async function session(project: string, command = relay, extra: Record<string, string> = {}): Promise<Client> {
    const client = new Client({ name: "claude-code", version: "2.1.300" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command,
        args: [],
        cwd: join(dir, project),
        env: sessionEnv(project, extra),
        stderr: "ignore",
      }),
    );
    clients.push(client);
    return client;
  }

  const text = (res: any) => (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n");

  test("sessions in two folders share one daemon and one downstream server", async () => {
    const a = await session("alpha");
    const b = await session("beta");
    expect(a.getServerVersion()?.name).toBe("autorouter");
    expect(text(await a.callTool({ name: "find_capabilities", arguments: { query: "run a sql query" } }))).toContain(
      "run_sql_query",
    );
    expect(text(await b.callTool({ name: "find_capabilities", arguments: { query: "database backups" } }))).toContain(
      "list_backups",
    );
    // Each folder's catalog build connects to index the server; calls are another matter.
    const indexed = (await readFile(launchLog, "utf8")).trim().split("\n").length;
    for (const client of [a, b]) {
      const res = await client.callTool({ name: "call_capability", arguments: { id: "mcp:fake/list_backups" } });
      expect(res.isError).not.toBe(true);
    }

    expect(await daemonPids()).toHaveLength(1);
    const log = await readFile(`${socket}.log`, "utf8");
    // macOS reaches its temp folder through a symlink (/var → /private/var).
    for (const project of ["alpha", "beta"]) {
      const named = [join(dir, project), await realpath(join(dir, project))];
      expect(named.some((p) => log.includes(`in ${p}`)), log).toBe(true);
    }
    // Two folders, two routers, one connection to the downstream server for both.
    const launches = (await readFile(launchLog, "utf8")).trim().split("\n");
    expect(launches).toHaveLength(indexed + 1);
  }, 120_000);

  test("a session carries on through a daemon restart", async () => {
    const [a] = clients;
    const [before] = await daemonPids();
    process.kill(before!, "SIGTERM");
    // The relay starts another and replays the session's initialize.
    let after: number | undefined;
    for (let i = 0; i < 100 && !after; i++) {
      await sleep(100);
      after = (await daemonPids()).find((pid) => pid !== before);
    }
    expect(after).toBeDefined();
    expect(text(await a!.callTool({ name: "find_capabilities", arguments: { query: "restart a container" } }))).toContain(
      "restart_container",
    );
  }, 120_000);

  test("a second Claude install shares the daemon but not the downstream server", async () => {
    // hp-office ran a daemon per CLAUDE_CONFIG_DIR, each with its own copy of
    // every server. The install now travels in the hello instead.
    const install = join(dir, "claude-bts");
    await mkdir(install, { recursive: true });
    const other = { CLAUDE_CONFIG_DIR: install };
    expect(execFileSync(relay, ["--socket"], { env: sessionEnv("alpha", other), encoding: "utf8" }).trim()).toBe(socket);

    const c = await session("alpha", relay, other);
    const [before] = await daemonPids();
    expect(before).toBeDefined();
    expect(text(await c.callTool({ name: "find_capabilities", arguments: { query: "run a sql query" } }))).toContain(
      "run_sql_query",
    );
    const res = await c.callTool({ name: "call_capability", arguments: { id: "mcp:fake/list_backups" } });
    expect(res.isError).not.toBe(true);
    expect(await daemonPids()).toEqual([before]);

    // The server it called was started for that install, not handed the
    // connection the sessions without one hold.
    const launches = (await readFile(launchLog, "utf8")).trim().split("\n");
    expect(launches.filter((line) => line === `launch ${install}`).length).toBeGreaterThanOrEqual(1);
    expect(launches.filter((line) => line === "launch").length).toBeGreaterThanOrEqual(2);
  }, 120_000);

  test("a relay installed too deep for a socket path keeps its socket under /tmp", async () => {
    // sun_path holds 104 bytes on macOS and 108 on Linux.
    const deep = join(dir, "d".repeat(60), "e".repeat(40), ".autorouter", "bin");
    await mkdir(deep, { recursive: true });
    const deepRelay = join(deep, "autorouter-relay");
    await copyFile(relay, deepRelay);
    await copyFile(join(dir, ".autorouter", "bin", "relay.json"), join(deep, "relay.json"));
    const deepSocket = execFileSync(deepRelay, ["--socket"], { env: sessionEnv("alpha"), encoding: "utf8" }).trim();
    expect(deepSocket.startsWith(`/tmp/autorouter-${userInfo().uid}/`)).toBe(true);

    const c = await session("alpha", deepRelay);
    try {
      expect(text(await c.callTool({ name: "find_capabilities", arguments: { query: "run a sql query" } }))).toContain(
        "run_sql_query",
      );
      expect(await daemonPids(deepSocket)).toHaveLength(1);
    } finally {
      await c.close().catch(() => {});
      for (const pid of await daemonPids(deepSocket)) process.kill(pid, "SIGTERM");
      await sleep(300);
      await rm(`${deepSocket}.log`, { force: true });
    }
  }, 120_000);

  test("the relay is small", async () => {
    if (process.platform !== "linux") return;
    const relays = execFileSync("pgrep", ["-f", relay], { encoding: "utf8" }).trim().split("\n").map(Number);
    expect(relays.length).toBeGreaterThan(0);
    for (const pid of relays) {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      const rssKb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1]);
      expect(rssKb).toBeLessThan(20_000);
    }
  });
});
