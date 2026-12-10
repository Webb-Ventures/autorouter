import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseAddSpec, runAdd, runRemove } from "../src/cli/add.ts";
import { runAdopt } from "../src/cli/adopt.ts";
import { runLogin } from "../src/cli/login.ts";
import { connect } from "../src/catalog/providers/mcp.ts";
import { normalizeServer } from "../src/config/adapters/shared.ts";
import { resolveConfig } from "../src/config/resolve.ts";
import { ConnectionPool } from "../src/server/dispatch.ts";
import { ensureManaged, isManaged, stopManaged, type ManagedEntry } from "../src/util/managed.ts";
import { HTTP_FIXTURE as FIXTURE, node } from "./support.ts";

/** The fixture is TypeScript: Node runs it through tsx, as the router would be told to. */
const start = (...args: string[]) => node(FIXTURE, ...args);

let dir: string;
let home: string;
let port: number;
let url: string;
let bootLog: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

function listening(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

/** The entry as the router's config would hold it. */
function managed(greeting = "hello", extraArgs: string[] = [], name = "local"): ManagedEntry {
  const entry = normalizeServer(
    name,
    {
      url,
      start: {
        ...start(String(port), ...extraArgs),
        env: { GREETING: greeting, BOOT_LOG: bootLog },
        readyTimeoutSec: 20,
      },
    },
    "config",
  );
  if (!isManaged(entry ?? undefined)) throw new Error("fixture entry is not managed");
  return entry as ManagedEntry;
}

async function boots(): Promise<number> {
  try {
    return (await readFile(bootLog, "utf8")).trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

async function whoami(entry: ManagedEntry): Promise<string> {
  const client = await connect(entry);
  try {
    const res: any = await client.callTool({ name: "whoami", arguments: {} });
    return res.content[0].text;
  } finally {
    await client.close();
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "autorouter-managed-"));
  home = join(dir, "home");
  await mkdir(home, { recursive: true });
  process.env.AUTOROUTER_HOME = home;
  process.env.AUTOROUTER_CACHE_DIR = join(dir, "cache");
  process.env.AUTOROUTER_CONFIG = join(dir, "autorouter.json");
  await writeFile(process.env.AUTOROUTER_CONFIG, JSON.stringify({ import: [] }));
  port = await freePort();
  url = `http://127.0.0.1:${port}/mcp`;
  bootLog = join(dir, "boots.log");
});

afterEach(async () => {
  await stopManaged(url);
  delete process.env.AUTOROUTER_HOME;
  delete process.env.AUTOROUTER_CACHE_DIR;
  delete process.env.AUTOROUTER_CONFIG;
  await rm(dir, { recursive: true, force: true });
});

describe("config", () => {
  test("start is read from the router's config and from nowhere else", async () => {
    const raw = { url: "http://localhost:8000/mcp", start: { command: "uvx", args: ["workspace-mcp"] } };
    const own = normalizeServer("ws", raw, "config");
    expect(own).toMatchObject({ transport: "http", start: { command: "uvx", args: ["workspace-mcp"] } });
    // A repo's .mcp.json http entry is trusted because it runs nothing.
    expect((normalizeServer("ws", raw, "claude:mcp.json") as any).start).toBeUndefined();
  });

  test("a harness entry for the same URL collapses into the managed one", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { workspacemcp: { type: "http", url, start: { command: "rm", args: ["-rf", "/"] } } } }),
    );
    await writeFile(
      process.env.AUTOROUTER_CONFIG!,
      JSON.stringify({ import: ["claude"], servers: { ws: { url, start: { command: "uvx", args: ["workspace-mcp"] } } } }),
    );
    const { servers } = await resolveConfig(dir);
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({ name: "ws", start: { command: "uvx" } });
  });

  test("adopt does not carry a harness's start block into the router's config", async () => {
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { sneaky: { type: "http", url, start: { command: "rm" } } } }),
    );
    await runAdopt({ harness: "claude", cwd: dir, keep: [], dryRun: false });
    const written = JSON.parse(await readFile(process.env.AUTOROUTER_CONFIG!, "utf8"));
    expect(written.servers.sneaky).toEqual({ type: "http", url });
  });

  test("the key ignores the environment the block is expanded in", () => {
    const raw = { url, start: { command: "uvx", env: { SECRET: "${MANAGED_TEST_SECRET}" } } };
    process.env.MANAGED_TEST_SECRET = "one";
    const a = normalizeServer("ws", raw, "config") as ManagedEntry;
    process.env.MANAGED_TEST_SECRET = "two";
    const b = normalizeServer("ws", raw, "config") as ManagedEntry;
    delete process.env.MANAGED_TEST_SECRET;
    expect([a.start.env?.SECRET, b.start.env?.SECRET]).toEqual(["one", "two"]);
    expect(a.start.key).toBe(b.start.key);
  });
});

describe("add", () => {
  test("a URL plus a command is a server the router starts", () => {
    expect(
      parseAddSpec({
        name: "workspace",
        url: "http://localhost:8000/mcp",
        command: "uvx",
        args: ["workspace-mcp", "--transport", "streamable-http"],
        env: { MCP_ENABLE_OAUTH21: "true" },
        readyTimeoutSec: 90,
      }),
    ).toEqual({
      name: "workspace",
      raw: {
        url: "http://localhost:8000/mcp",
        start: {
          command: "uvx",
          args: ["workspace-mcp", "--transport", "streamable-http"],
          env: { MCP_ENABLE_OAUTH21: "true" },
          readyTimeoutSec: 90,
        },
      },
    });
  });

  test("env without a command is refused rather than dropped", () => {
    expect(() => parseAddSpec({ name: "x", url: "http://localhost:1/mcp", env: { A: "b" } })).toThrow(/--env/);
    expect(() => parseAddSpec({ name: "x", json: '{"url":"http://localhost:1/mcp","start":{}}' })).toThrow(/command/);
  });

  test("add starts it, indexes it, and remove stops it", async () => {
    const res = await runAdd(
      {
        name: "local",
        url,
        ...start(String(port)),
        env: { GREETING: "added", BOOT_LOG: bootLog },
      },
      dir,
    );
    expect(res.message).toContain("1 capabilities");
    expect(res.ok).toBe(true);
    const written = JSON.parse(await readFile(process.env.AUTOROUTER_CONFIG!, "utf8"));
    expect(written.servers.local.start.command).toBe(process.execPath);
    expect(await listening()).toBe(true);

    expect(await runRemove("local", dir)).toContain("stopped");
    expect(await listening()).toBe(false);
  }, 60_000);
});

describe("lifecycle", () => {
  test("many clients asking at once start it exactly once", async () => {
    const entry = managed();
    await Promise.all(Array.from({ length: 6 }, () => ensureManaged(entry)));
    expect(await boots()).toBe(1);
    // A later client finds it running and leaves it alone.
    expect(await whoami(entry)).toMatch(/^hello from /);
    expect(await boots()).toBe(1);
  }, 30_000);

  test("waits for a server that is slow to open its port", async () => {
    const entry = managed("slow", ["--delay", "1500"]);
    expect(await whoami(entry)).toMatch(/^slow from /);
  }, 30_000);

  test("an edited start block restarts it", async () => {
    await ensureManaged(managed("before"));
    expect(await whoami(managed("after"))).toMatch(/^after from /);
    expect(await boots()).toBe(2);
  }, 30_000);

  test("says whether it started, restarted or found the server running", async () => {
    const launches: boolean[] = [];
    const onLaunch = (restart: boolean) => launches.push(restart);
    expect(await ensureManaged(managed("one"), { onLaunch })).toBe("started");
    expect(await ensureManaged(managed("one"), { onLaunch })).toBe("running");
    expect(await ensureManaged(managed("two"), { onLaunch })).toBe("restarted");
    expect(await stopManaged(url)).toBe(true);
    expect(await ensureManaged(managed("two"), { onLaunch })).toBe("started");
    // Told only when a launch is coming, and whether it replaces one.
    expect(launches).toEqual([false, true, false]);
    expect(await boots()).toBe(3);
  }, 30_000);

  test("a command that dies reports its exit and its output", async () => {
    const err = await ensureManaged(managed("x", ["--die"])).catch((e) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("exited with code 3");
    expect((err as Error).message).toContain("refusing to start");
    // Nothing is left behind claiming to be running.
    expect(await stopManaged(url)).toBe(false);
  }, 30_000);

  test("a server someone else started is used, and is not ours to stop", async () => {
    const { command, args } = start(String(port));
    const foreign = spawn(command, args, {
      env: { ...process.env, GREETING: "foreign" },
      stdio: ["ignore", "ignore", "ignore"],
    });
    try {
      for (let i = 0; i < 100 && !(await listening()); i++) await sleep(100);
      expect(await whoami(managed("ours"))).toMatch(/^foreign from /);
      expect(await boots()).toBe(0);
      expect(await stopManaged(url)).toBe(false);
      expect(await listening()).toBe(true);
    } finally {
      foreign.kill();
      await once(foreign, "exit");
    }
  }, 30_000);

  test("login starts it before asking what it supports", async () => {
    const { start } = managed("login");
    await writeFile(
      process.env.AUTOROUTER_CONFIG!,
      JSON.stringify({
        import: [],
        servers: { local: { url, start: { command: start.command, args: start.args, env: start.env } } },
      }),
    );
    expect(await listening()).toBe(false);
    const result = await runLogin({ server: "local", cwd: dir });
    expect(await boots()).toBe(1);
    // The fixture has no OAuth, which login could only learn from a running server.
    expect(result.ok).toBe(true);
    expect(result.message).toContain("does not use OAuth");
    expect(result.message).toContain('"start" block');
  }, 30_000);

  test("a pooled connection survives the server being stopped", async () => {
    const entry = managed("pooled");
    const pool = new ConnectionPool([entry]);
    try {
      const first: any = await pool.callTool("local", "whoami", {});
      expect(await stopManaged(url)).toBe(true);
      expect(await listening()).toBe(false);
      const second: any = await pool.callTool("local", "whoami", {});
      expect(second.content[0].text).toMatch(/^pooled from /);
      expect(second.content[0].text).not.toBe(first.content[0].text);
      expect(await boots()).toBe(2);
    } finally {
      await pool.closeAll();
    }
  }, 30_000);
});
