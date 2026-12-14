import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, mkdir, rm, readFile, realpath, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { homeDir } from "../src/util/paths.ts";
import { exists } from "../src/util/fs.ts";
import { DEFAULT_CONFIG } from "../src/config/types.ts";
import { collectSkills } from "../src/catalog/providers/skills.ts";
import { projectSkillsDir, sharedSkillsDir } from "../src/workspace/ownSkills.ts";
import { planProjectAdopt } from "../src/workspace/project.ts";
import { planExtras } from "../src/cli/adoptExtras.ts";
import { listOwnSkills, runSkillAdd, runSkillRemove, skillScope } from "../src/cli/skill.ts";
import { CLI, node } from "./support.ts";

let base: string;
let home: string;
let repo: string;
let other: string;
let lib: string;

const write = async (path: string, body: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
};
const skillFile = (name: string, description = `${name} skill.`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\nbody of ${name}\n`;
/** A skill folder outside every repo and harness folder, as a personal library would hold it. */
const source = async (name: string, description?: string) => {
  await write(join(lib, name, "SKILL.md"), skillFile(name, description));
  await write(join(lib, name, "scripts", "run.sh"), "echo hi\n");
  return join(lib, name);
};
const names = async (cwd: string, opts: object = {}) =>
  (await collectSkills(DEFAULT_CONFIG.skillPaths, cwd, { includePlugins: false, ...opts })).capabilities.map(
    (c) => c.name,
  );

beforeEach(async () => {
  // realpath: macOS tmpdir is a symlink, and roots are compared as resolved paths.
  base = await realpath(await mkdtemp(join(tmpdir(), "autorouter-own-skills-")));
  home = join(base, "home");
  repo = join(base, "repo");
  other = join(base, "other");
  lib = join(base, "lib");
  await mkdir(home, { recursive: true });
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(other, ".git"), { recursive: true });
  process.env.AUTOROUTER_HOME = home;
  process.env.AUTOROUTER_CACHE_DIR = join(base, "cache");
  process.env.AUTOROUTER_CONFIG = join(base, "autorouter.json");
  await write(join(base, "autorouter.json"), JSON.stringify({ import: ["claude"] }));
  if (homeDir() !== home) throw new Error(`sandbox not in effect: homeDir() = ${homeDir()}`);
});

afterEach(async () => {
  delete process.env.AUTOROUTER_HOME;
  delete process.env.AUTOROUTER_CACHE_DIR;
  delete process.env.AUTOROUTER_CONFIG;
  await rm(base, { recursive: true, force: true });
});

describe("the router's own skills", () => {
  test("a shared skill is found from every project, and written only under ~/.autorouter", async () => {
    const { added, failed } = await runSkillAdd([await source("notes")]);
    expect(failed).toEqual([]);
    expect(added.map((s) => s.id)).toEqual(["skill:notes"]);
    expect(added[0]!.path).toBe(join(sharedSkillsDir(), "notes"));
    // The whole folder is copied, not just the SKILL.md.
    expect(await exists(join(sharedSkillsDir(), "notes", "scripts", "run.sh"))).toBe(true);

    expect(await names(repo)).toContain("notes");
    expect(await names(other)).toContain("notes");
    // Neither repo gained a file.
    expect(await exists(join(repo, ".claude"))).toBe(false);
    expect(await exists(join(other, ".claude"))).toBe(false);
  });

  test("a project skill is found in that project, its subfolders and its worktrees, and nowhere else", async () => {
    await runSkillAdd([await source("deploy")], { project: repo });
    expect((await skillScope(repo)).dir).toBe(await projectSkillsDir(repo));

    expect(await names(repo)).toContain("deploy");
    await mkdir(join(repo, "packages", "app"), { recursive: true });
    expect(await names(join(repo, "packages", "app"))).toContain("deploy");
    expect(await names(other)).not.toContain("deploy");

    // A linked worktree is the same project as its main checkout.
    const tree = join(base, "tree");
    await write(join(tree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "tree")}\n`);
    expect(await names(tree)).toContain("deploy");
    expect(await exists(join(repo, ".claude"))).toBe(false);
  });

  test("the project's skill wins over a shared one, and both over a harness's", async () => {
    await write(join(home, ".claude", "skills", "review", "SKILL.md"), skillFile("review", "from claude"));
    await runSkillAdd([await source("review", "shared")]);
    const described = async (cwd: string) =>
      (await collectSkills(DEFAULT_CONFIG.skillPaths, cwd, { includePlugins: false })).capabilities.find(
        (c) => c.name === "review",
      )?.description;
    expect(await described(repo)).toBe("shared");

    await write(join(lib, "mine", "review", "SKILL.md"), skillFile("review", "this project"));
    await runSkillAdd([join(lib, "mine", "review")], { project: repo });
    expect(await described(repo)).toBe("this project");
    expect(await described(other)).toBe("shared");
  });

  test("a new skill changes the sources the catalog watches", async () => {
    const before = (await collectSkills(DEFAULT_CONFIG.skillPaths, repo, { includePlugins: false })).sources;
    // Listed before they exist, so a store that appears later registers as a change.
    expect(before).toContain(sharedSkillsDir());
    expect(before).toContain(await projectSkillsDir(repo));
    await runSkillAdd([await source("notes")]);
    const after = (await collectSkills(DEFAULT_CONFIG.skillPaths, repo, { includePlugins: false })).sources;
    expect(after).toContain(join(sharedSkillsDir(), "notes", "SKILL.md"));
  });

  test("adopt does not try to hide them from Claude Code, which never loaded them", async () => {
    await runSkillAdd([await source("notes")]);
    await runSkillAdd([await source("deploy")], { project: repo });

    const plan = await planProjectAdopt(repo);
    expect(plan?.skills).toEqual([]);
    const extras = await planExtras({
      cwd: repo,
      skillPaths: DEFAULT_CONFIG.skillPaths,
      keepSkills: [],
      keepPlugins: [],
      mode: "name-only",
      routedServers: new Set(),
    });
    expect(extras.skills).toEqual([]);
    expect(await exists(join(repo, ".claude", "settings.local.json"))).toBe(false);
  });

  test("--link points at the original, and removing it leaves the original alone", async () => {
    const original = await source("notes", "first");
    const { added } = await runSkillAdd([original], { link: true });
    expect((await lstat(added[0]!.path)).isSymbolicLink()).toBe(true);

    await write(join(original, "SKILL.md"), skillFile("notes", "edited"));
    const scope = await skillScope(null);
    expect((await listOwnSkills(scope))[0]).toMatchObject({ description: "edited", linkedTo: original });

    const { removed } = await runSkillRemove(["notes"]);
    expect(removed.map((s) => s.name)).toEqual(["notes"]);
    expect(await names(repo)).not.toContain("notes");
    expect(await readFile(join(original, "SKILL.md"), "utf8")).toContain("edited");
  });

  test("a folder of skills adds each, and a lone Markdown file becomes a skill", async () => {
    await source("one");
    await source("two");
    const { added } = await runSkillAdd([lib]);
    expect(added.map((s) => s.name).sort()).toEqual(["one", "two"]);

    await write(join(base, "howto.md"), "---\ndescription: How to ship.\n---\nsteps\n");
    const file = await runSkillAdd([join(base, "howto.md")], { project: repo });
    expect(file.added[0]).toMatchObject({ name: "howto", scope: "project" });
    expect(await names(repo)).toEqual(expect.arrayContaining(["one", "two", "howto"]));
  });

  test("a name already taken is refused without --force, and replaced with it", async () => {
    await runSkillAdd([await source("notes", "first")]);
    await write(join(lib, "v2", "notes", "SKILL.md"), skillFile("notes", "second"));

    const again = await runSkillAdd([join(lib, "v2", "notes")]);
    expect(again.added).toEqual([]);
    expect(again.failed[0]!.reason).toContain("--force");

    const forced = await runSkillAdd([join(lib, "v2", "notes")], { force: true });
    expect(forced.added[0]).toMatchObject({ replaced: true, description: "second" });
    // The first copy's other files went with it.
    expect(await exists(join(sharedSkillsDir(), "notes", "scripts"))).toBe(false);
  });

  test("remove says where a skill is when it is in the other store", async () => {
    await runSkillAdd([await source("notes")]);
    const { removed, missing } = await runSkillRemove(["notes"], { project: repo });
    expect(removed).toEqual([]);
    expect(missing[0]!.hint).toContain("leave out --project");
  });

  test("the home directory is not a project", async () => {
    await expect(skillScope(home)).rejects.toThrow(/not a project/);
    expect(await projectSkillsDir(home)).toBeNull();
  });
});

describe("autorouter skill", () => {
  // Each call starts the CLI from source, through tsx. A dozen of those is past
  // the default five seconds on a slow runner.
  const cli = (cwd: string, ...args: string[]) => {
    const { command, args: argv } = node(CLI, "skill", ...args);
    const out = spawnSync(command, argv, { cwd, encoding: "utf8", env: process.env });
    return { code: out.status, stdout: out.stdout, stderr: out.stderr };
  };

  test("add, list, dir and remove, shared and per project", async () => {
    const notes = await source("notes");
    const deploy = await source("deploy");

    const shared = cli(repo, "add", notes);
    expect(shared.stderr).toBe("");
    expect(shared.stdout).toContain("Added skill:notes for every project");

    // `--project <path>` with nothing else to add: the path was the skill.
    const mine = cli(repo, "add", "--project", deploy);
    expect(mine.stdout).toContain("Added skill:deploy for");
    expect(mine.stdout).toContain("only");

    const listed = JSON.parse(cli(repo, "list", "--json").stdout);
    expect(listed.map((s: any) => [s.name, s.scope])).toEqual([
      ["notes", "shared"],
      ["deploy", "project"],
    ]);
    expect(JSON.parse(cli(other, "list", "--json").stdout).map((s: any) => s.name)).toEqual(["notes"]);

    expect(cli(repo, "dir").stdout.trim()).toBe(sharedSkillsDir());
    expect(cli(repo, "dir", "--project").stdout.trim()).toBe(await projectSkillsDir(repo));

    expect(cli(repo, "remove", "deploy").code).toBe(1);
    expect(cli(repo, "remove", "deploy", "--project").stdout).toContain("Removed skill:deploy");
    expect(cli(repo, "remove", "notes").code).toBe(0);
    expect(JSON.parse(cli(repo, "list", "--json").stdout)).toEqual([]);
  }, 30_000);

  test("a path that is no skill fails without writing anything", async () => {
    await mkdir(join(base, "empty"), { recursive: true });
    const out = cli(repo, "add", join(base, "empty"));
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("holds no SKILL.md");
    expect(await exists(sharedSkillsDir())).toBe(false);
  }, 30_000);
});
