import { test, expect, describe } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-mcp-server.ts");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/** A sandboxed home, cache and router config, as in catalogCache.test.ts. */
async function sandbox(config: Record<string, unknown>) {
  const saved = { ...process.env };
  const dir = await mkdtemp(join(tmpdir(), "autorouter-update-"));
  const configPath = join(dir, "autorouter.json");
  await writeFile(configPath, JSON.stringify({ skillPaths: [], selector: { mode: "off" }, ...config }));
  process.env.AUTOROUTER_CONFIG = configPath;
  process.env.AUTOROUTER_HOME = dir;
  process.env.AUTOROUTER_CACHE_DIR = join(dir, "cache");
  return {
    dir,
    configPath,
    written: async () => JSON.parse(await readFile(configPath, "utf8")),
    cleanup: async () => {
      process.env = saved;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const launches = async (log: string) =>
  (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;

describe("changing an entry keeps what was not named", () => {
  test("env keys merge and unset on a stdio server", async () => {
    const { applyEdit } = await import("../src/cli/set.ts");
    const next = applyEdit(
      "s",
      { command: "npx", args: ["-y", "foo"], env: { KEEP: "1", DROP: "2" }, login: "foo login" },
      { env: { NEW: "3", DROP: null } },
    );
    expect(next).toEqual({ command: "npx", args: ["-y", "foo"], env: { KEEP: "1", NEW: "3" }, login: "foo login" });
  });

  test("on a local http server, env and a new command line land in its start block", async () => {
    const { applyEdit } = await import("../src/cli/set.ts");
    const current = {
      url: "http://localhost:8000/mcp",
      oauth: { clientId: "abc" },
      start: { command: "uvx", args: ["old"], env: { A: "1" }, readyTimeoutSec: 90 },
    };
    expect(applyEdit("ws", current, { env: { B: "2" }, command: "uvx", args: ["new", "--flag"] })).toEqual({
      url: "http://localhost:8000/mcp",
      oauth: { clientId: "abc" },
      start: { command: "uvx", args: ["new", "--flag"], env: { A: "1", B: "2" }, readyTimeoutSec: 90 },
    });
    // The input is not edited in place: the caller compares the two.
    expect(current.start.args).toEqual(["old"]);
  });

  test("a URL moves without losing headers or the oauth block; headers merge and unset", async () => {
    const { applyEdit, changedFields } = await import("../src/cli/set.ts");
    const current = { url: "https://old.example/mcp", headers: { A: "1", B: "2" }, oauth: { clientId: "abc", scopes: "x" } };
    const next = applyEdit("r", current, { url: "https://new.example/mcp", headers: { B: null, C: "3" } });
    expect(next).toEqual({ url: "https://new.example/mcp", headers: { A: "1", C: "3" }, oauth: { clientId: "abc", scopes: "x" } });
    // Names only: a header's value is as likely as not a token.
    expect(changedFields(current, next)).toEqual(["headers.B", "headers.C", "url"]);
  });

  test("--json merges any field and null removes one", async () => {
    const { applyEdit } = await import("../src/cli/set.ts");
    const current = { url: "https://x.example/mcp", oauth: { clientId: "abc", callbackPort: 1234 }, disabled: true };
    expect(applyEdit("r", current, { json: '{"oauth":{"clientId":"def","callbackPort":null},"disabled":null}' })).toEqual({
      url: "https://x.example/mcp",
      oauth: { clientId: "def" },
    });
    // The wrapper people paste into `add` is read the same way here.
    expect(applyEdit("r", current, { json: '{"mcpServers":{"r":{"url":"https://y.example/mcp"}}}' }).url).toBe(
      "https://y.example/mcp",
    );
  });

  test("a flag that cannot apply to the entry says why instead of being dropped", async () => {
    const { applyEdit } = await import("../src/cli/set.ts");
    expect(() => applyEdit("s", { command: "foo" }, { url: "https://x.example" })).toThrow(/stdio server/);
    expect(() => applyEdit("s", { command: "foo" }, { headers: { A: "1" } })).toThrow(/--header is for an http server/);
    expect(() => applyEdit("r", { url: "https://x.example" }, { env: { A: "1" } })).toThrow(/runs none/);
    expect(() => applyEdit("r", { url: "https://x.example" }, { json: '{"start":{"args":[]}}' })).toThrow(/"start" needs a "command"/);
    // With a command in the same call, a remote entry becomes one the router starts.
    expect(applyEdit("r", { url: "http://localhost:9/mcp" }, { env: { A: "1" }, command: "srv", args: [] })).toEqual({
      url: "http://localhost:9/mcp",
      start: { command: "srv", args: [], env: { A: "1" } },
    });
  });

  test("set rewrites the entry in the config, relaunches it and re-indexes", async () => {
    const { dir, written, cleanup } = await sandbox({
      import: [],
      servers: { fake: { command: "bun", args: [FIXTURE], env: { KEEP: "1" }, login: "fake login" } },
    });
    const log = join(dir, "launches.log");
    try {
      const { runSet } = await import("../src/cli/set.ts");
      const { loadCatalog } = await import("../src/catalog/build.ts");
      const res = await runSet({ name: "fake", env: { FAKE_MCP_LAUNCH_LOG: log } }, dir);
      expect(res.ok).toBe(true);
      expect(res.changed).toEqual(["env.FAKE_MCP_LAUNCH_LOG"]);
      expect(res.message).toContain("Updated fake");
      // The value is in the config and nowhere in what gets printed.
      expect(res.message).not.toContain(log);
      expect((await written()).servers.fake).toEqual({
        command: "bun",
        args: [FIXTURE],
        env: { KEEP: "1", FAKE_MCP_LAUNCH_LOG: log },
        login: "fake login",
      });
      // Started once with the new environment; the rebuild reused what it listed.
      expect(await launches(log)).toBe(1);
      expect((await loadCatalog(dir))!.capabilities.filter((c) => c.server === "fake").length).toBe(res.capabilities!);

      const again = await runSet({ name: "fake", env: { KEEP: "1" } }, dir);
      expect(again.message).toContain("nothing was changed");
      expect(await launches(log)).toBe(1);
    } finally {
      await cleanup();
    }
  }, 60_000);

  test("a server defined in a harness is not the router's to edit", async () => {
    const { dir, written, cleanup } = await sandbox({ import: ["claude"] });
    try {
      await writeFile(join(dir, ".claude.json"), JSON.stringify({ mcpServers: { theirs: { command: "bun", args: [FIXTURE] } } }));
      const { runSet } = await import("../src/cli/set.ts");
      await expect(runSet({ name: "theirs", env: { A: "1" } }, dir)).rejects.toThrow(/not from the router's own config/);
      await expect(runSet({ name: "nobody", env: { A: "1" } }, dir)).rejects.toThrow(/No server named "nobody"/);
      await expect(runSet({ name: "theirs" }, dir)).rejects.toThrow(/Nothing to change/);
      expect((await written()).servers).toBeUndefined();
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("a project's server is edited in the project's block", async () => {
    const { dir, configPath, written, cleanup } = await sandbox({ import: [] });
    try {
      const { realpath } = await import("node:fs/promises");
      const project = await realpath(await mkdir(join(dir, "proj"), { recursive: true }).then(() => join(dir, "proj")));
      await writeFile(
        configPath,
        JSON.stringify({
          import: [],
          skillPaths: [],
          selector: { mode: "off" },
          projects: { [project]: { servers: { local: { command: "bun", args: [FIXTURE] } } } },
        }),
      );
      const { runSet } = await import("../src/cli/set.ts");
      const res = await runSet({ name: "local", env: { A: "1" } }, project);
      expect(res.ok).toBe(true);
      const config = await written();
      expect(config.projects[project].servers.local.env).toEqual({ A: "1" });
      expect(config.servers).toBeUndefined();
    } finally {
      await cleanup();
    }
  }, 60_000);

  test("the CLI takes repeated --env/--unset-env and refuses edits passed to update", async () => {
    const { dir, written, cleanup } = await sandbox({
      import: [],
      servers: { fake: { command: "bun", args: [FIXTURE], env: { OLD: "1" } } },
    });
    try {
      const run = (...args: string[]) =>
        Bun.spawnSync(["bun", "run", CLI, ...args], { cwd: dir, env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
      const set = run("set", "fake", "--env", "A=1", "--env", "B=x=y", "--unset-env", "OLD");
      expect(set.exitCode).toBe(0);
      expect(set.stdout.toString()).toContain("changed: env.A, env.B, env.OLD");
      expect((await written()).servers.fake.env).toEqual({ A: "1", B: "x=y" });

      const json = run("set", "fake", "--json", '{"startup_timeout_sec":45}');
      expect(json.exitCode).toBe(0);
      expect((await written()).servers.fake.startup_timeout_sec).toBe(45);

      const wrong = run("update", "fake", "--env", "A=2");
      expect(wrong.exitCode).toBe(1);
      expect(wrong.stderr.toString()).toContain("autorouter set fake");
      expect((await written()).servers.fake.env.A).toBe("1");
    } finally {
      await cleanup();
    }
  }, 90_000);
});

describe("what fetching a newer release means for each launcher", () => {
  test("uvx is asked to look again, on its own launch", async () => {
    const { fetchPlan } = await import("../src/cli/refresh.ts");
    expect(fetchPlan("uvx", ["--from", "semble[mcp]", "semble"])).toEqual({
      tool: "uvx",
      args: ["--refresh", "--from", "semble[mcp]", "semble"],
    });
    expect(fetchPlan("/opt/bin/uv", ["tool", "run", "workspace-mcp"])).toEqual({
      tool: "uvx",
      args: ["tool", "run", "--refresh", "workspace-mcp"],
    });
    expect(fetchPlan("uvx", ["--refresh", "x"])).toEqual({ tool: "uvx", args: ["--refresh", "x"] });
    // `uv run` is a project's own environment, not a fetched tool.
    expect(fetchPlan("uv", ["run", "server.py"])).toEqual({ tool: null, program: "uv" });
  });

  test("npx by name or tag needs nothing; a version or range is pinned", async () => {
    const { fetchPlan } = await import("../src/cli/refresh.ts");
    expect(fetchPlan("npx", ["-y", "pagespeed-insights-mcp"])).toEqual({ tool: "npx", pkg: "pagespeed-insights-mcp", pinned: false });
    expect(fetchPlan("npx", ["-y", "@scope/pkg@latest", "--stdio"])).toEqual({ tool: "npx", pkg: "@scope/pkg@latest", pinned: false });
    expect(fetchPlan("npx", ["@scope/pkg"])).toEqual({ tool: "npx", pkg: "@scope/pkg", pinned: false });
    expect(fetchPlan("npx", ["-y", "foo@1.2.3"])).toEqual({ tool: "npx", pkg: "foo@1.2.3", pinned: true });
    expect(fetchPlan("npx.cmd", ["-y", "foo@^2"])).toEqual({ tool: "npx", pkg: "foo@^2", pinned: true });
    expect(fetchPlan("npx", ["-y", "-p", "foo@1.0.0", "foo-bin"])).toEqual({ tool: "npx", pkg: "foo@1.0.0", pinned: true });
    expect(fetchPlan("npm", ["exec", "--package=foo", "--", "foo-bin"])).toEqual({ tool: "npx", pkg: "foo", pinned: false });
  });

  test("bunx names the install it reuses; anything else is not guessed at", async () => {
    const { fetchPlan } = await import("../src/cli/refresh.ts");
    const where = { tmp: "/tmp/x", uid: 501 };
    expect(fetchPlan("bunx", ["-y", "firebase-tools@latest", "mcp"], where)).toEqual({
      tool: "bunx",
      pkg: "firebase-tools@latest",
      pinned: false,
      cache: "/tmp/x/bunx-501-firebase-tools@latest",
    });
    expect(fetchPlan("bun", ["x", "prettier"], where)).toMatchObject({ cache: "/tmp/x/bunx-501-prettier@latest", pinned: false });
    expect(fetchPlan("bunx", ["vercel@68.0.0"], where)).toMatchObject({ pinned: true });
    expect(fetchPlan("/Users/me/.fleet/bin/mcp-npx", ["@houtini/gemini-mcp"])).toEqual({ tool: null, program: "mcp-npx" });
    expect(fetchPlan("docker", ["run", "-i", "image"])).toEqual({ tool: null, program: "docker" });
  });
});

describe("updating a server in place", () => {
  /** A stand-in uvx: `--refresh` is what releases version 2.0.0 into its "cache". */
  async function fakeUvx(dir: string) {
    const bin = join(dir, "bin");
    await mkdir(bin, { recursive: true });
    const versionFile = join(dir, "version");
    await writeFile(versionFile, "1.0.0\n");
    const uvx = join(bin, "uvx");
    await writeFile(
      uvx,
      `#!/bin/sh\nif [ "$1" = "--refresh" ]; then echo 2.0.0 > "${versionFile}"; shift; fi\nexec bun "$@"\n`,
    );
    await chmod(uvx, 0o755);
    return { uvx, versionFile };
  }

  test("a uvx server is refreshed, its new version reported, and the update recorded for running routers", async () => {
    const { dir, cleanup } = await sandbox({ import: [] });
    const log = join(dir, "launches.log");
    try {
      const { uvx, versionFile } = await fakeUvx(dir);
      await writeFile(
        process.env.AUTOROUTER_CONFIG!,
        JSON.stringify({
          import: [],
          skillPaths: [],
          selector: { mode: "off" },
          servers: {
            tool: { command: uvx, args: [FIXTURE], env: { FAKE_MCP_VERSION_FILE: versionFile } },
            other: { command: "bun", args: [FIXTURE, "--second"], env: { FAKE_MCP_LAUNCH_LOG: log } },
          },
        }),
      );
      const { runRefresh } = await import("../src/cli/refresh.ts");
      const { Router } = await import("../src/router.ts");
      const { loadCatalog, readRestarts } = await import("../src/catalog/build.ts");
      await (await Router.create({ cwd: dir, force: true })).close();
      expect(await launches(log)).toBe(1);

      const lines: string[] = [];
      const res = await runRefresh({ names: ["tool"] }, dir, { onResult: (u) => lines.push(u.message) });
      expect(res.ok).toBe(true);
      expect(res.updates[0]).toMatchObject({ name: "tool", before: "1.0.0", after: "2.0.0" });
      expect(lines[0]).toContain("tool: updated, 1.0.0 → 2.0.0");
      expect(Object.keys(await readRestarts())).toEqual(["tool"]);
      // The server that was not named is not started again for the rebuild.
      expect(await launches(log)).toBe(1);
      const catalog = (await loadCatalog(dir))!;
      expect(catalog.capabilities.some((c) => c.server === "tool")).toBe(true);
      expect(catalog.capabilities.some((c) => c.server === "other")).toBe(true);

      const again = await runRefresh({ names: ["tool"] }, dir);
      expect(again.updates[0]!.message).toContain("already the newest release its command allows, version 2.0.0");
    } finally {
      await cleanup();
    }
  }, 90_000);

  test("a launcher the router cannot refresh is restarted and said to be so; an unknown name changes nothing", async () => {
    const { dir, cleanup } = await sandbox({
      import: [],
      servers: { fake: { command: "bun", args: [FIXTURE] } },
    });
    try {
      const { runRefresh } = await import("../src/cli/refresh.ts");
      const { readRestarts } = await import("../src/catalog/build.ts");
      const missing = await runRefresh({ names: ["nope"] }, dir);
      expect(missing.ok).toBe(false);
      expect(missing.message).toContain('No server named "nope"');
      expect(await readRestarts()).toEqual({});

      const res = await runRefresh({ names: [], all: true }, dir);
      expect(res.ok).toBe(true);
      expect(res.updates[0]!.message).toContain("bun is not a launcher the router can ask for a newer release");
      expect(res.updates[0]!.message).toContain("version 1.0.0");
    } finally {
      await cleanup();
    }
  }, 60_000);

  test("bunx's reused install is removed so the next launch fetches again", async () => {
    const { dir, cleanup } = await sandbox({ import: [] });
    try {
      const { updateServer } = await import("../src/cli/refresh.ts");
      const cache = join(dir, "bunx-501-thing@latest");
      await mkdir(join(cache, "node_modules"), { recursive: true });
      const update = await updateServer(
        { name: "thing", origin: "config", transport: "stdio", command: "bun", args: [FIXTURE] },
        { plan: () => ({ tool: "bunx", pkg: "thing@latest", pinned: false, cache }) },
      );
      expect(update.ok).toBe(true);
      expect(update.message).toContain("fetched again by bunx");
      expect(await stat(cache).catch(() => null)).toBeNull();

      // A pin is left alone and said to be one, with the command that moves it.
      await mkdir(cache, { recursive: true });
      const pinned = await updateServer(
        { name: "thing", origin: "config", transport: "stdio", command: "bun", args: [FIXTURE, "thing@1.2.3"] },
        { plan: () => ({ tool: "bunx", pkg: "thing@1.2.3", pinned: true, cache }) },
      );
      expect(pinned.ok).toBe(true);
      expect(pinned.message).toContain("pinned to thing@1.2.3, so there is nothing newer to fetch");
      expect(pinned.message).toContain(`autorouter set thing -- bun ${FIXTURE} thing@<version>`);
      expect(await stat(cache).catch(() => null)).not.toBeNull();
    } finally {
      await cleanup();
    }
  }, 60_000);

  test("a running router asks only the updated server again and drops the process it held", async () => {
    const { dir, cleanup } = await sandbox({ import: [] });
    const [a, b] = [join(dir, "a.log"), join(dir, "b.log")];
    try {
      await writeFile(
        process.env.AUTOROUTER_CONFIG!,
        JSON.stringify({
          import: [],
          skillPaths: [],
          selector: { mode: "off" },
          servers: {
            one: { command: "bun", args: [FIXTURE], env: { FAKE_MCP_LAUNCH_LOG: a } },
            two: { command: "bun", args: [FIXTURE, "--second"], env: { FAKE_MCP_LAUNCH_LOG: b } },
          },
        }),
      );
      const { Router } = await import("../src/router.ts");
      const { markRestarted } = await import("../src/catalog/build.ts");
      const router = await Router.create({ cwd: dir, force: true });
      try {
        // One launch each to index, one each for the session's own connection.
        await router.pool.get("one");
        await router.pool.get("two");
        expect([await launches(a), await launches(b)]).toEqual([2, 2]);
        expect(await router.sourcesChanged()).toBe(false);

        await new Promise((r) => setTimeout(r, 20));
        await markRestarted(["one"]);
        expect(await router.sourcesChanged()).toBe(true);
        expect(await router.refresh()).toBe(true);
        // Asked again for what it lists; "two" kept what it had.
        expect([await launches(a), await launches(b)]).toEqual([3, 2]);

        // The held connection to "one" predates the update, so the next use
        // starts it afresh; "two" is still the same process.
        await router.pool.get("one");
        await router.pool.get("two");
        expect([await launches(a), await launches(b)]).toEqual([4, 2]);
      } finally {
        await router.close();
      }
    } finally {
      await cleanup();
    }
  }, 90_000);
});
