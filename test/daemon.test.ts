import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  let runDir: string;
  let launchLog: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "autorouter-daemon-"));
    const bin = join(dir, ".autorouter", "bin");
    runDir = join(dir, ".autorouter", "run");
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
  }, 120_000);

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
    for (const pid of await daemonPids()) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    await sleep(500);
    await rm(dir, { recursive: true, force: true });
  });

  async function daemonPids(): Promise<number[]> {
    const files = await readdir(runDir).catch(() => [] as string[]);
    const pids: number[] = [];
    for (const f of files.filter((f) => f.endsWith(".pid"))) {
      pids.push(Number((await readFile(join(runDir, f), "utf8")).trim()));
    }
    return pids;
  }

  async function session(project: string): Promise<Client> {
    const client = new Client({ name: "claude-code", version: "2.1.300" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: relay,
        args: [],
        cwd: join(dir, project),
        env: {
          ...process.env,
          AUTOROUTER_HOME: dir,
          AUTOROUTER_CONFIG: join(dir, "autorouter.json"),
          AUTOROUTER_CACHE_DIR: join(dir, "cache"),
          CLAUDE_PROJECT_DIR: join(dir, project),
        },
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
    const log = await readFile(join(runDir, (await readdir(runDir)).find((f) => f.endsWith(".log"))!), "utf8");
    expect(log).toContain(`in ${join(dir, "alpha")}`);
    expect(log).toContain(`in ${join(dir, "beta")}`);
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
