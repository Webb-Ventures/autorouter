import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, mkdir, rm, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { homeDir } from "../src/util/paths.ts";
import { DEFAULT_CONFIG } from "../src/config/types.ts";
import { collectSkills } from "../src/catalog/providers/skills.ts";
import { planProjectAdopt } from "../src/workspace/project.ts";
import { planExtras } from "../src/cli/adoptExtras.ts";

let base: string;
let home: string;
let repo: string;
let other: string;

const skill = async (root: string, name: string, description = `${name} skill.`) => {
  const file = join(root, name, "SKILL.md");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`);
  return dirname(file);
};
const found = async (cwd: string) =>
  (await collectSkills(DEFAULT_CONFIG.skillPaths, cwd, { includePlugins: false })).capabilities;
const userPlan = () =>
  planExtras({
    cwd: repo,
    skillPaths: DEFAULT_CONFIG.skillPaths,
    keepSkills: [],
    keepPlugins: [],
    mode: "name-only",
    routedServers: new Set(),
  });

beforeEach(async () => {
  // realpath: macOS tmpdir is a symlink, and roots are compared as resolved paths.
  base = await realpath(await mkdtemp(join(tmpdir(), "autorouter-skill-folders-")));
  home = join(base, "home");
  repo = join(base, "repo");
  other = join(base, "other");
  await mkdir(home, { recursive: true });
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(other, ".git"), { recursive: true });
  process.env.AUTOROUTER_HOME = home;
  process.env.AUTOROUTER_CACHE_DIR = join(base, "cache");
  process.env.AUTOROUTER_CONFIG = join(base, "autorouter.json");
  await writeFile(join(base, "autorouter.json"), JSON.stringify({ import: ["claude"] }));
  if (homeDir() !== home) throw new Error(`sandbox not in effect: homeDir() = ${homeDir()}`);
});

afterEach(async () => {
  delete process.env.AUTOROUTER_HOME;
  delete process.env.AUTOROUTER_CACHE_DIR;
  delete process.env.AUTOROUTER_CONFIG;
  await rm(base, { recursive: true, force: true });
});

describe("skills in .codex and .agents folders", () => {
  test("user folders are searched from every project", async () => {
    await skill(join(home, ".codex", "skills"), "codex-global");
    await skill(join(home, ".agents", "skills"), "agents-global");
    // Codex keeps the skills it ships with in a dot folder; those stay its own.
    await skill(join(home, ".codex", "skills", ".system"), "codex-builtin");

    for (const cwd of [repo, other]) {
      const caps = await found(cwd);
      expect(caps.map((c) => c.name).sort()).toEqual(["agents-global", "codex-global"]);
      expect(caps.every((c) => c.origin === "user")).toBe(true);
    }
  });

  test("a repo's folders are searched from that repo and its subfolders only", async () => {
    await skill(join(repo, ".codex", "skills"), "codex-project");
    await skill(join(repo, ".agents", "skills"), "agents-project");
    await mkdir(join(repo, "packages", "app"), { recursive: true });

    for (const cwd of [repo, join(repo, "packages", "app")]) {
      const caps = await found(cwd);
      expect(caps.map((c) => c.name).sort()).toEqual(["agents-project", "codex-project"]);
      expect(caps.every((c) => c.origin === "project")).toBe(true);
    }
    expect(await found(other)).toEqual([]);
  });

  test("the folders are watched before they exist", async () => {
    const { sources } = await collectSkills(DEFAULT_CONFIG.skillPaths, repo, { includePlugins: false });
    expect(sources).toEqual(
      expect.arrayContaining([
        join(home, ".codex", "skills"),
        join(home, ".agents", "skills"),
        join(repo, ".codex", "skills"),
        join(repo, ".agents", "skills"),
      ]),
    );
  });

  test("adopt does not hide them in Claude Code, which never loaded them", async () => {
    await skill(join(home, ".codex", "skills"), "codex-global");
    await skill(join(home, ".agents", "skills"), "agents-global");
    await skill(join(repo, ".codex", "skills"), "codex-project");
    await skill(join(repo, ".agents", "skills"), "agents-project");
    await skill(join(home, ".claude", "skills"), "claude-global");
    await skill(join(repo, ".claude", "skills"), "claude-project");

    expect((await userPlan()).skills.map((s) => s.name)).toEqual(["claude-global"]);
    expect((await planProjectAdopt(repo))?.skills).toEqual(["claude-project"]);
  });

  test("a skill also in a Claude folder is Claude Code's, linked or copied", async () => {
    // An installer's layout: one copy in ~/.agents/skills, linked into ~/.claude/skills.
    const shared = await skill(join(home, ".agents", "skills"), "linked");
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await symlink(shared, join(home, ".claude", "skills", "linked"));
    await skill(join(home, ".codex", "skills"), "copied", "codex's copy");
    await skill(join(home, ".claude", "skills"), "copied", "claude's copy");

    const caps = await found(repo);
    expect(caps.map((c) => c.name).sort()).toEqual(["copied", "linked"]);
    expect(caps.find((c) => c.name === "copied")?.description).toBe("claude's copy");
    expect(caps.every((c) => c.bodyPath?.startsWith(join(home, ".claude", "skills")))).toBe(true);
    // Claude Code does load these two, so adopt hides them.
    expect((await userPlan()).skills.map((s) => s.name).sort()).toEqual(["copied", "linked"]);
  });
});
