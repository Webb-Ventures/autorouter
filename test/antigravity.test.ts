import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, mkdir, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { runAdopt, runAutoAdopt, runRestore } from "../src/cli/adopt.ts";
import { HARNESSES, isHarness, runInit } from "../src/cli/init.ts";
import { resolveConfig } from "../src/config/resolve.ts";
import { DEFAULT_CONFIG } from "../src/config/types.ts";
import { normalizeServer } from "../src/config/adapters/shared.ts";
import { collectSkills } from "../src/catalog/providers/skills.ts";
import { planProjectAdopt } from "../src/workspace/project.ts";
import { profileClient } from "../src/server/clientProfile.ts";
import { homeDir } from "../src/util/paths.ts";

/**
 * Antigravity keeps its servers in ~/.gemini/config/mcp_config.json. The shapes
 * below are what `agy mcp add` and `agy mcp disable` write (agy 1.5.27): a
 * remote server is `serverUrl`, not `url`, and every entry they touch carries an
 * explicit `disabled`.
 */
let dir: string;
let home: string;
let work: string;

const current = () => join(home, ".gemini", "config", "mcp_config.json");
const legacy = () => join(home, ".gemini", "antigravity", "mcp_config.json");
const routerConfig = () => join(dir, "autorouter.json");

async function write(path: string, body: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof body === "string" ? body : JSON.stringify(body, null, 2));
}
const readJsonFile = async (path: string) => JSON.parse(await readFile(path, "utf8"));

const ROUTER = { command: "npx", args: ["autorouter", "serve"] };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "autorouter-antigravity-"));
  home = join(dir, "home");
  work = join(dir, "work");
  await mkdir(home, { recursive: true });
  await mkdir(work, { recursive: true });
  process.env.AUTOROUTER_HOME = home;
  process.env.AUTOROUTER_CACHE_DIR = join(dir, "cache");
  process.env.AUTOROUTER_CONFIG = routerConfig();
  await write(routerConfig(), { import: ["antigravity"] });
  if (homeDir() !== home) throw new Error(`sandbox not in effect: homeDir() = ${homeDir()}`);
});

afterEach(async () => {
  delete process.env.AUTOROUTER_HOME;
  delete process.env.AUTOROUTER_CACHE_DIR;
  delete process.env.AUTOROUTER_CONFIG;
  await rm(dir, { recursive: true, force: true });
});

describe("antigravity: importing servers", () => {
  test("is a harness, and imported by default", () => {
    expect(isHarness("antigravity")).toBe(true);
    expect(HARNESSES).toContain("antigravity");
    expect(DEFAULT_CONFIG.import).toContain("antigravity");
  });

  test("serverUrl is read as the address of an http server", () => {
    const e = normalizeServer("web", { serverUrl: "https://example.com/mcp", disabled: false }, "antigravity");
    expect(e).toMatchObject({ transport: "http", url: "https://example.com/mcp", disabled: false });
    // `url` wins where a hand-edited entry has both.
    const both = normalizeServer("web", { url: "https://a.example/mcp", serverUrl: "https://b.example/mcp" }, "antigravity");
    expect(both).toMatchObject({ url: "https://a.example/mcp" });
  });

  test("reads the config, skipping disabled servers and the router itself", async () => {
    await write(current(), {
      mcpServers: {
        autorouter: ROUTER,
        fs: { command: "npx", args: ["-y", "server-filesystem", "/work"], env: { A: "b" } },
        web: { disabled: false, serverUrl: "https://example.com/mcp", headers: { "X-K": "v" } },
        off: { command: "echo", args: ["hi"], disabled: true },
      },
    });
    const { servers, sources } = await resolveConfig(work);
    expect(servers.map((s) => s.name).sort()).toEqual(["fs", "web"]);
    expect(servers.find((s) => s.name === "web")).toMatchObject({
      origin: "antigravity",
      transport: "http",
      url: "https://example.com/mcp",
      headers: { "X-K": "v" },
    });
    expect(servers.find((s) => s.name === "fs")).toMatchObject({ transport: "stdio", command: "npx", env: { A: "b" } });
    // Both locations are watched, so a file that appears later is a change.
    expect(sources).toContain(current());
    expect(sources).toContain(legacy());
  });

  test("still reads the location the IDE used before config/", async () => {
    await write(legacy(), { mcpServers: { old: { command: "old-server" } } });
    const { servers } = await resolveConfig(work);
    expect(servers.map((s) => s.name)).toEqual(["old"]);
  });

  test("tolerates the comments Antigravity allows in the file", async () => {
    await write(current(), '{\n  // mine\n  "mcpServers": { "fs": { "command": "fs-server" } } /* end */\n}\n');
    const { servers } = await resolveConfig(work);
    expect(servers.map((s) => s.name)).toEqual(["fs"]);
  });
});

describe("antigravity: init", () => {
  const init = () => runInit({ harness: "antigravity", command: "node", args: ["/opt/autorouter/cli.js", "serve"], yes: true });

  test("registers the router beside the servers already there", async () => {
    await write(current(), { mcpServers: { fs: { command: "fs-server" } } });
    const notes = await init();
    expect(notes.join("\n")).toContain(`Registered autorouter in ${current()}`);
    const cfg = await readJsonFile(current());
    expect(cfg.mcpServers.fs).toEqual({ command: "fs-server" });
    expect(cfg.mcpServers.autorouter).toEqual({ command: "node", args: ["/opt/autorouter/cli.js", "serve"] });
  });

  test("creates the config on a machine that has none", async () => {
    await init();
    expect((await readJsonFile(current())).mcpServers.autorouter.command).toBe("node");
  });

  test("writes to the older location when that is the only one in use", async () => {
    await write(legacy(), { mcpServers: {} });
    await init();
    expect((await readJsonFile(legacy())).mcpServers.autorouter.command).toBe("node");
    expect(existsSync(current())).toBe(false);
  });

  test("adds the primer to the global rules file once, keeping what is there", async () => {
    const rules = join(home, ".gemini", "GEMINI.md");
    await write(rules, "# Mine\n\nkeep this\n");
    await init();
    const first = await readFile(rules, "utf8");
    expect(first.startsWith("# Mine\n\nkeep this\n")).toBe(true);
    expect(first).toContain("<!-- autorouter -->");
    expect(first).toContain("find_capabilities");
    const again = await init();
    expect(again.join("\n")).toContain("Primer already current");
    expect(await readFile(rules, "utf8")).toBe(first);
  });
});

describe("antigravity: adopt", () => {
  const seed = () =>
    write(current(), {
      mcpServers: {
        autorouter: ROUTER,
        fs: { command: "fs-server", args: ["/work"] },
        web: { disabled: false, serverUrl: "https://example.com/mcp" },
      },
    });

  test("moves the other servers behind the router, as url entries", async () => {
    await seed();
    const original = await readFile(current(), "utf8");
    const { plans, backup } = await runAdopt({ harness: "antigravity", cwd: work, keep: [], dryRun: false });

    expect(plans.map((p) => [p.file, p.moved, p.kept])).toEqual([[current(), ["fs", "web"], ["autorouter"]]]);
    expect(Object.keys((await readJsonFile(current())).mcpServers)).toEqual(["autorouter"]);

    // `serverUrl` is Antigravity's spelling only; the router's config holds `url`.
    const router = await readJsonFile(routerConfig());
    expect(router.servers.fs).toEqual({ command: "fs-server", args: ["/work"] });
    expect(router.servers.web).toEqual({ url: "https://example.com/mcp", disabled: false });

    // The router still reaches them, now from its own config.
    const { servers } = await resolveConfig(work);
    expect(servers.map((s) => s.name).sort()).toEqual(["fs", "web"]);
    expect(servers.every((s) => s.origin === "config")).toBe(true);

    expect(backup).toBeTruthy();
    const notes = await runRestore("antigravity");
    expect(notes[0]).toBe(`Restored ${current()}`);
    expect(await readFile(current(), "utf8")).toBe(original);
  });

  test("a dry run changes nothing", async () => {
    await seed();
    const original = await readFile(current(), "utf8");
    const { plans, notes } = await runAdopt({ harness: "antigravity", cwd: work, keep: ["fs"], dryRun: true });
    expect(plans[0]!.moved).toEqual(["web"]);
    expect(plans[0]!.kept).toEqual(["autorouter", "fs"]);
    expect(notes[0]).toContain("Dry run");
    expect(await readFile(current(), "utf8")).toBe(original);
  });

  test("adopts from the older location too", async () => {
    await write(legacy(), { mcpServers: { autorouter: ROUTER, old: { command: "old-server" } } });
    const { plans } = await runAdopt({ harness: "antigravity", cwd: work, keep: [], dryRun: false });
    expect(plans.map((p) => [p.file, p.moved])).toEqual([[legacy(), ["old"]]]);
    expect(Object.keys((await readJsonFile(legacy())).mcpServers)).toEqual(["autorouter"]);
  });

  test("a server added with `agy mcp add` is adopted on the next pass", async () => {
    await seed();
    const notes = await runAutoAdopt(work);
    expect(notes).toEqual(["adopted fs, web from antigravity"]);
    expect(Object.keys((await readJsonFile(current())).mcpServers)).toEqual(["autorouter"]);
    expect(await runAutoAdopt(work)).toEqual([]);
  });

  test("has no skills or plugins of Claude Code's to hide", async () => {
    await seed();
    const res = await runAdopt({ harness: "antigravity", cwd: work, keep: [], dryRun: true, extras: true });
    expect(res.extras).toBeNull();
  });
});

describe("antigravity: skills", () => {
  const skill = (name: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\n\nBody.\n`;

  test("global and workspace skills are searchable, and never hidden in Claude Code", async () => {
    await write(join(home, ".gemini", "config", "skills", "agy-global", "SKILL.md"), skill("agy-global"));
    await write(join(work, ".agents", "skills", "agy-project", "SKILL.md"), skill("agy-project"));
    await write(join(home, ".claude", "skills", "claude-global", "SKILL.md"), skill("claude-global"));
    await write(join(work, ".claude", "skills", "claude-project", "SKILL.md"), skill("claude-project"));

    const { capabilities } = await collectSkills(DEFAULT_CONFIG.skillPaths, work, { includePlugins: false });
    expect(capabilities.map((c) => c.name).sort()).toEqual(["agy-global", "agy-project", "claude-global", "claude-project"]);
    expect(capabilities.find((c) => c.name === "agy-project")?.origin).toBe("project");

    // Claude Code never loaded Antigravity's skills, so adopt leaves them out.
    await write(routerConfig(), {});
    const user = await runAdopt({ harness: "claude", cwd: work, keep: [], dryRun: true, extras: true });
    expect(user.extras?.skills.map((s) => s.name)).toEqual(["claude-global"]);
    const project = await planProjectAdopt(work);
    expect(project?.skills).toEqual(["claude-project"]);
  });
});

describe("antigravity: as the host", () => {
  test("large results are saved to a file, since the agent can read one", () => {
    const profile = profileClient({ name: "antigravity-client", version: "1.5.27" }, {});
    expect(profile.readsFiles).toBe(true);
    // Not known to refetch tools on list_changed, so calls go through the proxy.
    expect(profile.supportsListChanged).toBe(false);
  });
});
