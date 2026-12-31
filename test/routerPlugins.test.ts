import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCatalog } from "../src/catalog/build.ts";
import { fillPluginBody, listRouterPlugins, loadRouterPluginServers } from "../src/config/adapters/routerPlugins.ts";
import { resolveConfig } from "../src/config/resolve.ts";
import { exists } from "../src/util/fs.ts";
import {
  addMarketplace,
  installPlugins,
  parseMarketplaceSource,
  removeMarketplace,
  removePlugins,
  updatePlugins,
} from "../src/workspace/pluginSources.ts";
import { pluginStorePath, readPluginStore } from "../src/workspace/pluginStore.ts";
import { CLI, fake, node } from "./support.ts";

let base: string;
let market: string;
let url: string;

const write = async (path: string, body: string | object) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof body === "string" ? body : JSON.stringify(body));
};
const skill = (name: string, text = `body of ${name}`) => `---\nname: ${name}\ndescription: ${name} skill.\n---\n${text}\n`;
const git = (repo: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const commit = (repo: string, message = "change") => {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};
const repo = async (name: string) => {
  const dir = join(base, name);
  await mkdir(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  return dir;
};
const listing = (plugins: object[], more: object = {}) =>
  write(join(market, ".claude-plugin", "marketplace.json"), { name: "acme", owner: { name: "A" }, plugins, ...more });
const add = async (input = url) => addMarketplace(await parseMarketplaceSource(input));
const root = async (name: string) => (await listRouterPlugins()).find((p) => p.name === name)!.root;
const ids = async () => (await buildCatalog(await resolveConfig(base))).capabilities.map((c) => c.id);

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "autorouter-plugins-")));
  process.env.AUTOROUTER_HOME = join(base, "home");
  process.env.AUTOROUTER_CACHE_DIR = join(base, "cache");
  process.env.AUTOROUTER_CONFIG = join(base, "autorouter.json");
  await write(join(base, "autorouter.json"), { import: [] });
  await mkdir(join(base, "home"));

  market = await repo("market");
  url = pathToFileURL(market).href;
  await listing([
    { name: "tools", source: "./plugins/tools", description: "Tools." },
    { name: "notes", source: "./plugins/notes", description: "Notes." },
  ]);
  const tools = join(market, "plugins", "tools");
  await write(join(tools, ".claude-plugin", "plugin.json"), {
    name: "tools",
    userConfig: { token: { required: true, sensitive: true }, region: { default: "eu" } },
  });
  await write(join(tools, ".mcp.json"), {
    mcpServers: {
      api: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/s.js"], env: { T: "${user_config.token}", R: "${user_config.region}" } },
    },
  });
  await write(join(tools, "skills", "deploy", "SKILL.md"), skill("deploy", "run ${CLAUDE_PLUGIN_ROOT}/x ${user_config.region} ${user_config.token}"));
  await write(join(tools, "commands", "ship.md"), "---\ndescription: Ship it.\n---\nShip.\n");
  await write(join(tools, "agents", "helper.md"), "---\nname: helper\ndescription: Helps.\n---\nHelp.\n");
  await write(join(market, "plugins", "notes", "skills", "note", "SKILL.md"), skill("note"));
  commit(market, "first");
});

afterEach(async () => {
  for (const name of ["AUTOROUTER_HOME", "AUTOROUTER_CACHE_DIR", "AUTOROUTER_CONFIG"]) delete process.env[name];
  await rm(base, { recursive: true, force: true });
});

describe("marketplaces", () => {
  test("reads the sources `claude plugin marketplace add` takes", async () => {
    const git = (repo: string, ref: string | null = null) => ({ kind: "git", url: `https://github.com/${repo}.git`, label: repo, ref });
    expect(await parseMarketplaceSource("a/b")).toEqual(git("a/b"));
    expect(await parseMarketplaceSource("a/b@v2")).toEqual(git("a/b", "v2"));
    expect(await parseMarketplaceSource("a/b#feat/x")).toEqual(git("a/b", "feat/x"));
    expect(await parseMarketplaceSource("https://github.com/a/b/tree/dev")).toEqual(git("a/b", "dev"));
    expect(await parseMarketplaceSource("git@host.io:a/b.git#v1")).toMatchObject({ kind: "git", url: "git@host.io:a/b.git", ref: "v1" });
    expect(await parseMarketplaceSource("https://tok@host.io/a/b.git")).toMatchObject({ kind: "git", label: "host.io/a/b" });
    expect(await parseMarketplaceSource("https://x.io/marketplace.json")).toEqual({ kind: "url", url: "https://x.io/marketplace.json" });
    expect(await parseMarketplaceSource("./market", base)).toEqual({ kind: "local", path: market });
    expect(await parseMarketplaceSource("market", base)).toEqual({ kind: "local", path: market });
    await expect(parseMarketplaceSource("./nope", base)).rejects.toThrow("does not exist");
  });

  test("adds one once, and refuses another of the same name", async () => {
    expect(await add()).toMatchObject({ added: true, marketplace: { name: "acme", autoUpdate: true } });
    expect(await add()).toMatchObject({ added: false });
    await expect(add(market)).rejects.toThrow("already added");
  });

  test("says when a repository is not a marketplace, and refuses a name that is a path", async () => {
    const plain = await repo("plain");
    await write(join(plain, "README.md"), "hi");
    commit(plain);
    await expect(add(pathToFileURL(plain).href)).rejects.toThrow("no .claude-plugin");
    await listing([], { name: "../../evil" });
    await expect(add(market)).rejects.toThrow('no usable "name"');
    expect((await readPluginStore()).marketplaces).toEqual([]);
  });

  test("removing one removes its plugins", async () => {
    await add();
    await installPlugins(["tools", "notes"]);
    const at = await root("tools");
    expect(await removeMarketplace("acme")).toEqual({ plugins: ["tools", "notes"] });
    expect(await exists(at)).toBe(false);
    expect(await readPluginStore()).toEqual({ version: 1, marketplaces: [], plugins: [] });
  });
});

describe("installing", () => {
  test("puts a plugin's skills, commands, agents and servers in the catalog", async () => {
    await add();
    expect(await installPlugins(["tools@acme"], { options: { token: "s3cret" } })).toMatchObject([
      { key: "tools@acme", status: "installed" },
    ]);
    const at = await root("tools");
    expect(await loadRouterPluginServers()).toMatchObject([
      {
        name: "tools:api",
        args: [`${at}/s.js`],
        cwd: at,
        env: { T: "s3cret", R: "eu", CLAUDE_PLUGIN_ROOT: at, CLAUDE_PLUGIN_DATA: join(base, "home/.autorouter/plugins/data/tools-acme") },
      },
    ]);
    // `import` lists harnesses to read, and these belong to none.
    expect(await ids()).toEqual(["skill:tools:deploy", "command:tools:ship", "agent:tools:helper"]);
    // Nothing of the plugin's neighbours, and only the user may read the options.
    expect(await exists(join(at, "..", "notes"))).toBe(false);
    expect((await stat(pluginStorePath())).mode & 0o777).toBe(0o600);
  });

  test("a skill's text gets the plugin's folder and options, but never a sensitive one", async () => {
    await add();
    await installPlugins(["tools"], { options: { token: "s3cret" } });
    const at = await root("tools");
    const file = join(at, "skills", "deploy", "SKILL.md");
    expect(await fillPluginBody(file, await readFile(file, "utf8"))).toContain(`run ${at}/x eu \${user_config.token}`);
    expect(await fillPluginBody("/elsewhere/SKILL.md", "${CLAUDE_PLUGIN_ROOT}")).toBe("${CLAUDE_PLUGIN_ROOT}");
  });

  test("fetches plugins from repositories of their own, at the pinned commit", async () => {
    const other = await repo("other");
    await write(join(other, "nested", "p", "skills", "one", "SKILL.md"), skill("one", "old"));
    await write(join(other, "SKILL.md"), "---\ndescription: The whole repo.\n---\nx\n");
    const sha = commit(other);
    await write(join(other, "nested", "p", "skills", "one", "SKILL.md"), skill("one", "new"));
    commit(other);
    const from = pathToFileURL(other).href;
    await listing([
      { name: "pinned", source: { source: "git-subdir", url: from, path: "nested/p", sha } },
      { name: "latest", source: { source: "git-subdir", url: from, path: "nested/p", ref: "main" } },
      { name: "whole", source: { source: "url", url: from } },
      { name: "packed", source: { source: "npm", package: "x" } },
      { name: "escape", source: "../other" },
    ]);
    commit(market);
    await add();
    const reports = await installPlugins(["pinned", "latest", "whole", "packed", "escape"]);
    expect(reports.map((r) => r.status)).toEqual(["installed", "installed", "installed", "failed", "failed"]);
    expect(reports[3]!.detail).toContain('"npm" source');
    expect(reports[4]!.detail).toContain("outside the marketplace");
    const text = async (name: string) => readFile(join(await root(name), "skills", "one", "SKILL.md"), "utf8");
    expect(await text("pinned")).toContain("old");
    expect(await text("latest")).toContain("new");
    // A repository that is one skill, named by nothing but the plugin.
    expect(await ids()).toEqual(["skill:pinned:one", "skill:latest:one", "skill:whole:whole"]);
  });

  test("an entry can be the manifest, and list its skills out of a shared folder", async () => {
    for (const name of ["pdf", "xlsx", "art"]) await write(join(market, "skills", name, "SKILL.md"), skill(name));
    await listing([
      { name: "docs", source: "./", strict: false, skills: ["./skills/pdf", "./skills/xlsx"] },
      { name: "inline", source: "./plugins/notes", mcpServers: { hosted: { type: "http", url: "https://mcp.example.com" } } },
    ]);
    commit(market);
    await add();
    await installPlugins(["docs", "inline"]);
    expect(await loadRouterPluginServers()).toMatchObject([{ name: "inline:hosted", url: "https://mcp.example.com" }]);
    await removePlugins(["inline"]);
    expect(await ids()).toEqual(["skill:docs:pdf", "skill:docs:xlsx"]);
  });

  test("links: kept inside the plugin, copied from the repository, dropped when they leave it", async () => {
    const notes = join(market, "plugins", "notes");
    await write(join(market, "shared", "guide.md"), "shared guide");
    await write(join(base, "private.txt"), "private");
    await symlink("../../shared", join(notes, "shared"));
    await symlink("skills/note/SKILL.md", join(notes, "inner.md"));
    await symlink(join(base, "private.txt"), join(notes, "outer.txt"));
    await symlink("../..", join(notes, "loop"));
    commit(market);
    await add();
    await installPlugins(["notes"]);
    const at = await root("notes");
    expect(await readFile(join(at, "shared", "guide.md"), "utf8")).toBe("shared guide");
    expect((await lstat(join(at, "shared"))).isSymbolicLink()).toBe(false);
    expect((await lstat(join(at, "inner.md"))).isSymbolicLink()).toBe(true);
    expect(await exists(join(at, "outer.txt"))).toBe(false);
  });

  test("brings the plugins it depends on, and names ones it cannot", async () => {
    await listing([
      { name: "tools", source: "./plugins/tools", dependencies: ["notes", { name: "far", marketplace: "elsewhere" }] },
      { name: "notes", source: "./plugins/notes", dependencies: ["tools"] },
    ]);
    commit(market);
    await add();
    const reports = await installPlugins(["tools"]);
    expect(reports).toMatchObject([
      { key: "tools@acme", status: "installed" },
      { key: "notes@acme", status: "installed", requiredBy: "tools" },
    ]);
    expect(reports[0]!.notes.join()).toContain("far@elsewhere");
  });

  test("a plugin of the same name from another marketplace is refused", async () => {
    await add();
    await installPlugins(["notes"]);
    await write(join(base, "second", ".claude-plugin", "marketplace.json"), { name: "second", plugins: [{ name: "notes", source: "./n" }] });
    await write(join(base, "second", "n", "skills", "z", "SKILL.md"), skill("z"));
    await add(join(base, "second"));
    expect(await installPlugins(["notes"])).toMatchObject([{ status: "failed", detail: expect.stringContaining("several marketplaces") }]);
    expect(await installPlugins(["notes@second"])).toMatchObject([{ status: "failed", detail: expect.stringContaining("already installed") }]);
  });

  test("the router's copy stands in for Claude Code's of the same plugin", async () => {
    await write(join(base, "autorouter.json"), { import: ["plugins"] });
    const claudes = join(base, "claude-copy");
    await write(join(claudes, "skills", "deploy", "SKILL.md"), skill("deploy"));
    await write(join(claudes, "skills", "only-claude", "SKILL.md"), skill("only-claude"));
    await write(join(claudes, ".mcp.json"), { api: { command: "node", args: ["claude.js"] } });
    await write(join(base, "home", ".claude", "plugins", "installed_plugins.json"), {
      plugins: { "tools@acme": [{ installPath: claudes }] },
    });
    await add();
    await installPlugins(["tools"]);
    const at = await root("tools");
    expect((await resolveConfig(base)).servers).toMatchObject([{ name: "tools:api", args: [`${at}/s.js`] }]);
    expect(await ids()).not.toContain("skill:tools:only-claude");
  });

  test("a local marketplace is read in place and watched", async () => {
    await add(market);
    await installPlugins(["notes"]);
    const at = join(market, "plugins", "notes");
    expect(await root("notes")).toBe(at);
    expect((await resolveConfig(base)).sources).toContain(join(at, "skills"));
    await removePlugins(["notes"]);
    expect(await exists(join(at, "skills", "note", "SKILL.md"))).toBe(true);
  });
});

describe("updating", () => {
  const change = async (text: string) => {
    await write(join(market, "plugins", "notes", "skills", "note", "SKILL.md"), skill("note", text));
    return commit(market);
  };

  test("moves to a new version, and keeps the one before it", async () => {
    await add();
    await installPlugins(["notes", "tools"], { options: { token: "t" } });
    const first = await root("notes");
    await change("two");
    expect(await updatePlugins({ check: true })).toMatchObject([
      { plugins: [{ key: "notes@acme", status: "behind" }, { key: "tools@acme", status: "current" }] },
    ]);
    expect(await root("notes")).toBe(first);

    expect(await updatePlugins()).toMatchObject([{ plugins: [{ status: "updated" }, { status: "current" }] }]);
    const second = await root("notes");
    expect(await readFile(join(second, "skills", "note", "SKILL.md"), "utf8")).toContain("two");
    expect(await exists(first)).toBe(true);
    await change("three");
    await updatePlugins({ names: ["notes"] });
    expect([await exists(first), await exists(second)]).toEqual([false, true]);
    // Options outlive an update.
    expect((await readPluginStore()).plugins.find((p) => p.name === "tools")!.options).toEqual({ token: "t" });
  });

  test("a check that finds nothing new leaves the watched file alone", async () => {
    await add();
    await installPlugins(["notes"]);
    const before = (await stat(pluginStorePath())).mtimeMs;
    await write(join(market, "README.md"), "a commit that touches no plugin");
    commit(market);
    expect(await updatePlugins({ dueMs: 0 })).toMatchObject([{ plugins: [{ status: "current" }] }]);
    expect((await stat(pluginStorePath())).mtimeMs).toBe(before);
    // Just looked at, so not due.
    expect(await updatePlugins({ dueMs: 60_000 })).toEqual([]);
  });

  test("the background check skips a marketplace with updates off", async () => {
    await addMarketplace(await parseMarketplaceSource(url), { autoUpdate: false });
    await installPlugins(["notes"]);
    await change("two");
    expect(await updatePlugins({ dueMs: 0 })).toEqual([]);
    expect(await updatePlugins()).toMatchObject([{ plugins: [{ status: "updated" }] }]);
  });

  test("a plugin taken out of its marketplace keeps working, and a rename is named", async () => {
    await add();
    await installPlugins(["notes"]);
    await listing([{ name: "jotter", source: "./plugins/notes" }], { renames: { notes: "jotter" } });
    commit(market);
    expect(await updatePlugins()).toMatchObject([
      { plugins: [{ status: "gone", detail: expect.stringContaining("jotter@acme") }] },
    ]);
    expect(await exists(join(await root("notes"), "skills"))).toBe(true);
  });

  test("a marketplace that cannot be reached is reported, and its plugins stay", async () => {
    await add();
    await installPlugins(["notes"]);
    await rm(market, { recursive: true });
    const [report] = (await updatePlugins())!;
    expect(report!.error).toBeTruthy();
    expect(await ids()).toEqual(["skill:notes:note"]);
  });
});

test("a store that does not parse is not written over", async () => {
  await add();
  await writeFile(pluginStorePath(), "{ broken");
  await expect(installPlugins(["notes"])).rejects.toThrow("not valid JSON");
  expect(await readFile(pluginStorePath(), "utf8")).toBe("{ broken");
  // And the router still starts.
  expect((await resolveConfig(base)).servers).toEqual([]);
});

test("the command line: add, install, list, remove", async () => {
  await write(join(market, "plugins", "notes", ".mcp.json"), { mcpServers: { fake: fake() } });
  await write(join(market, "plugins", "notes", "hooks", "hooks.json"), { hooks: { Stop: [] } });
  commit(market);
  const cli = (...args: string[]) => {
    const { command, args: run } = node(CLI, "plugin", ...args);
    const r = spawnSync(command, run, { encoding: "utf8", cwd: base, env: { ...process.env } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  expect(cli("marketplace", "add", url)).toMatchObject({ code: 0, out: expect.stringContaining("Added acme") });
  expect(cli("list", "--available").out).toContain("notes@acme");

  const notes = cli("install", "notes@acme");
  expect(notes.code).toBe(0);
  expect(notes.out).toContain("1 skill: note");
  expect(notes.out).toMatch(/installed\s+notes:fake/);
  expect(notes.out).toContain("only Claude Code itself can run them: hooks Stop");

  // A required option is asked for, and the server that needs it is not started without it.
  const tools = cli("install", "tools");
  expect(tools.out).toContain("--config token=");
  expect(tools.out).not.toContain("Checking");

  const listed = JSON.parse(cli("list", "--json").out);
  expect(listed.map((p: { key: string }) => p.key)).toEqual(["notes@acme", "tools@acme"]);
  expect(cli("remove", "notes")).toMatchObject({ code: 0 });
  expect(cli("install", "nothing").code).toBe(1);
}, 60_000);
