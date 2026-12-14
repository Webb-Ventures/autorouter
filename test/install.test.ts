import { test, expect, describe } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLI, fake, node } from "./support.ts";

/** A sandboxed home, cache and router config, as in updateServers.test.ts. */
async function sandbox(config: Record<string, unknown>) {
  const saved = { ...process.env };
  const dir = await mkdtemp(join(tmpdir(), "autorouter-install-"));
  const configPath = join(dir, "autorouter.json");
  await writeFile(configPath, JSON.stringify({ import: [], skillPaths: [], selector: { mode: "off" }, ...config }));
  process.env.AUTOROUTER_CONFIG = configPath;
  process.env.AUTOROUTER_HOME = dir;
  process.env.AUTOROUTER_CACHE_DIR = join(dir, "cache");
  return {
    dir,
    configPath,
    cleanup: async () => {
      process.env = saved;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const launches = async (log: string) =>
  (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;

describe("deciding what install does with each entry", () => {
  const has = (cmd: string) => ["uvx", "npx", "/usr/bin/tool"].includes(cmd);

  test("a server switched off is skipped, whichever way it is written", async () => {
    const { planServer } = await import("../src/cli/install.ts");
    expect(planServer("a", { command: "npx", args: ["x"], enabled: false }, { has })).toMatchObject({
      action: "skip",
      reason: 'marked "enabled": false',
    });
    expect(planServer("b", { url: "https://x.example/mcp", disabled: true }, { has })).toMatchObject({
      action: "skip",
      reason: 'marked "disabled": true',
    });
  });

  test("a command that is not on this machine is skipped, naming what to install", async () => {
    const { planServer } = await import("../src/cli/install.ts");
    expect(planServer("m", { command: "pond", args: ["mcp"] }, { has })).toMatchObject({
      action: "skip",
      reason: "`pond` is not on this machine",
    });
    expect(planServer("b", { command: "bunx", args: ["foo"] }, { has })).toMatchObject({
      action: "skip",
      reason: "`bunx` is not on this machine; install Bun",
    });
    expect(planServer("p", { command: "/opt/pencil/server" }, { has })).toMatchObject({
      action: "skip",
      reason: "/opt/pencil/server is not on this machine",
    });
    expect(planServer("ok", { command: "uvx", args: ["--from", "semble[mcp]", "semble"] }, { has })).toMatchObject({
      action: "start",
      what: "uvx --from semble[mcp] semble",
    });
  });

  test("a local http server is judged by the command that serves it, and its folder must exist", async () => {
    const { planServer } = await import("../src/cli/install.ts");
    const raw = { url: "http://localhost:8000/mcp", start: { command: "uvx", args: ["workspace-mcp"] } };
    expect(planServer("ws", raw, { has })).toMatchObject({
      action: "start",
      what: "uvx workspace-mcp → http://localhost:8000/mcp",
    });
    expect(planServer("ws", { ...raw, start: { ...raw.start, cwd: "/nowhere/workspace-mcp" } }, { has })).toMatchObject({
      action: "skip",
      reason: "its working folder /nowhere/workspace-mcp is not on this machine",
    });
  });

  test("a value that never resolved is skipped rather than sent to the server", async () => {
    const { planServer } = await import("../src/cli/install.ts");
    delete process.env.AUTOROUTER_TEST_UNSET_KEY;
    expect(
      planServer("g", { command: "npx", args: ["g"], env: { KEY: "${AUTOROUTER_TEST_UNSET_KEY}" } }, { has }),
    ).toMatchObject({ action: "skip", reason: "needs $AUTOROUTER_TEST_UNSET_KEY, which is not set here" });
    expect(planServer("s", { command: "npx", args: ["s"], env: { KEY: "secret://gemini_api_key" } }, { has })).toMatchObject({
      action: "skip",
      reason: "needs secret://gemini_api_key, which is not set here",
    });
  });

  test("a remote server is connected to; a project server whose folder is missing is skipped", async () => {
    const { planConfig } = await import("../src/cli/install.ts");
    const steps = planConfig(
      {
        servers: { linear: { url: "https://mcp.linear.app/mcp" }, self: { command: "autorouter", args: ["serve"] } },
        projects: { "/nowhere/repo": { servers: { notion: { url: "https://mcp.notion.com/mcp" } } } },
      },
      () => true,
    );
    expect(steps.map((s) => [s.name, s.action, s.action === "skip" ? s.reason : s.what])).toEqual([
      ["linear", "connect", "https://mcp.linear.app/mcp"],
      ["self", "skip", "launches autorouter itself"],
      ["notion", "skip", "its project, /nowhere/repo, is not on this machine"],
    ]);
  });
});

describe("autorouter install", () => {
  test("starts every server the config lists, reports the rest, and indexes what answered", async () => {
    const { dir, cleanup } = await sandbox({});
    const log = join(dir, "launches.log");
    try {
      await writeFile(
        process.env.AUTOROUTER_CONFIG!,
        JSON.stringify({
          import: [],
          skillPaths: [],
          selector: { mode: "off" },
          servers: {
            tool: { ...fake(), env: { FAKE_MCP_LAUNCH_LOG: log } },
            off: { ...fake("--second"), enabled: false },
            missing: { command: "definitely-not-a-command-here", args: ["mcp"] },
          },
        }),
      );
      const { runInstall } = await import("../src/cli/install.ts");
      const { loadCatalog } = await import("../src/catalog/build.ts");

      const dry = await runInstall({ dryRun: true }, dir);
      expect(dry.outcomes.map((o) => o.status)).toEqual(["planned", "skipped", "skipped"]);
      expect(dry.outcomes[0]!.detail).toMatch(/^start /);
      expect(await launches(log)).toBe(0);

      const res = await runInstall({}, dir);
      expect(res.ok).toBe(true);
      expect(res.outcomes).toMatchObject([
        { name: "tool", status: "installed" },
        { name: "off", status: "skipped", detail: 'marked "enabled": false' },
        { name: "missing", status: "skipped", detail: "`definitely-not-a-command-here` is not on this machine" },
      ]);
      expect(res.outcomes[0]!.capabilities).toBeGreaterThan(0);
      expect(res.message).toBe("1 installed, 2 skipped. Running sessions pick the servers up within a few seconds.");
      // Started once for the install; the catalog rebuild reused what it listed.
      expect(await launches(log)).toBe(1);
      const catalog = (await loadCatalog(dir))!;
      expect(catalog.capabilities.some((c) => c.server === "tool")).toBe(true);

      const unknown = await runInstall({ names: ["nope"] }, dir);
      expect(unknown.ok).toBe(false);
      expect(unknown.message).toContain('lists no server named "nope"');
    } finally {
      await cleanup();
    }
  }, 90_000);

  test("a server that does not answer fails the run; the CLI prints one line per server", async () => {
    const { dir, configPath, cleanup } = await sandbox({
      servers: {
        tool: fake(),
        broken: { command: process.execPath, args: ["-e", "process.exit(3)"] },
      },
    });
    try {
      const cli = node(CLI);
      const out = spawnSync(cli.command, [...cli.args, "install"], {
        cwd: dir,
        env: { ...process.env, AUTOROUTER_CONFIG: configPath },
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(out.status).toBe(1);
      expect(out.stdout).toMatch(/installed +tool: /);
      expect(out.stdout).toMatch(/failed +broken: did not answer/);
      expect(out.stdout).toContain("1 installed, 1 failed.");
    } finally {
      await cleanup();
    }
  }, 90_000);
});
