import { test, expect, describe, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { exists } from "../src/util/fs.ts";
import { DEFAULT_CONFIG } from "../src/config/types.ts";
import { collectSkills } from "../src/catalog/providers/skills.ts";
import { sharedSkillsDir } from "../src/workspace/ownSkills.ts";
import { parseGitSource, readManifest, updateSkillSources } from "../src/workspace/skillSources.ts";
import { adoptNpxSkills, findNpxSkills, npxLockPath, restoreNpxSkills } from "../src/workspace/npxSkills.ts";
import { listOwnSkills, runSkillAdd, runSkillRemove, skillScope } from "../src/cli/skill.ts";

let base: string;
let home: string;
let upstream: string;
let url: string;

const write = async (path: string, body: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
};
const skillFile = (name: string, body = `body of ${name}`) =>
  `---\nname: ${name}\ndescription: ${name} skill.\n---\n${body}\n`;
const git = (...args: string[]) => {
  const r = spawnSync("git", ["-C", upstream, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const shared = () => skillScope(null).then((s) => s.dir);
const body = async (name: string) => readFile(join(sharedSkillsDir(), name, "SKILL.md"), "utf8");

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "autorouter-skill-sources-")));
  home = join(base, "home");
  upstream = join(base, "upstream");
  await mkdir(home, { recursive: true });
  process.env.AUTOROUTER_HOME = home;
  process.env.AUTOROUTER_CACHE_DIR = join(base, "cache");
  process.env.AUTOROUTER_CONFIG = join(base, "autorouter.json");
  await write(join(base, "autorouter.json"), JSON.stringify({ import: [] }));

  // A repository laid out the way skill collections are: several skills under skills/.
  await mkdir(upstream, { recursive: true });
  git("init", "-q", "-b", "main");
  await write(join(upstream, "skills", "alpha", "SKILL.md"), skillFile("alpha"));
  await write(join(upstream, "skills", "alpha", "scripts", "run.sh"), "echo alpha\n");
  await write(join(upstream, "skills", "beta", "SKILL.md"), skillFile("beta"));
  await write(join(upstream, "README.md"), "# skills\n");
  commit("first");
  url = pathToFileURL(upstream).href;
});

afterEach(async () => {
  delete process.env.AUTOROUTER_HOME;
  delete process.env.AUTOROUTER_CACHE_DIR;
  delete process.env.AUTOROUTER_CONFIG;
  await rm(base, { recursive: true, force: true });
});

describe("parseGitSource", () => {
  test("reads the shapes people paste", () => {
    expect(parseGitSource("anthropics/skills")).toMatchObject({
      url: "https://github.com/anthropics/skills.git",
      label: "anthropics/skills",
      ref: null,
      path: null,
      skills: null,
    });
    expect(parseGitSource("anthropics/skills/skills/pdf")).toMatchObject({ path: "skills/pdf" });
    expect(parseGitSource("anthropics/skills@pdf")).toMatchObject({ skills: ["pdf"], path: null });
    expect(parseGitSource("github:o/r#v1.2")).toMatchObject({ label: "o/r", ref: "v1.2" });
    expect(parseGitSource("https://github.com/o/r/tree/main/skills/x")).toMatchObject({
      url: "https://github.com/o/r.git",
      ref: "main",
      path: "skills/x",
    });
    expect(parseGitSource("https://github.com/o/r/blob/dev/skills/x/SKILL.md")).toMatchObject({ ref: "dev", path: "skills/x" });
    expect(parseGitSource("git@gitlab.com:o/r.git")).toMatchObject({ url: "git@gitlab.com:o/r.git" });
    expect(parseGitSource("file:///tmp/repo#main")).toMatchObject({ url: "file:///tmp/repo", ref: "main" });
  });

  test("a local-looking path is not a repository", () => {
    expect(parseGitSource("./skills/foo")).toBeNull();
    expect(parseGitSource("/abs/path")).toBeNull();
    expect(parseGitSource("~/skills")).toBeNull();
    expect(parseGitSource("single")).toBeNull();
  });
});

describe("skills from a git repository", () => {
  test("add takes every skill in the repository, and the router finds them", async () => {
    const { added, failed } = await runSkillAdd([url]);
    expect(failed).toEqual([]);
    expect(added.map((s) => s.name).sort()).toEqual(["alpha", "beta"]);
    expect(await exists(join(sharedSkillsDir(), "alpha", "scripts", "run.sh"))).toBe(true);
    // Not the repository's other files.
    expect(await exists(join(sharedSkillsDir(), "README.md"))).toBe(false);
    const { capabilities } = await collectSkills(DEFAULT_CONFIG.skillPaths, base, { includePlugins: false });
    expect(capabilities.map((c) => c.name)).toEqual(expect.arrayContaining(["alpha", "beta"]));
    const listed = await listOwnSkills(await skillScope(null));
    expect(listed.find((s) => s.name === "alpha")).toMatchObject({ source: expect.stringContaining("upstream"), autoUpdate: true });
  });

  test("--skill takes only the named ones, and adding another widens the same source", async () => {
    await runSkillAdd([url], { skills: ["alpha"] });
    expect(await exists(join(sharedSkillsDir(), "beta"))).toBe(false);
    await runSkillAdd([url], { skills: ["beta"] });
    const { sources } = await readManifest(await shared());
    expect(sources).toHaveLength(1);
    expect(sources[0]!.skills).toEqual(["alpha", "beta"]);
  });

  test("an unknown --skill name is reported, not silently ignored", async () => {
    const { added, failed } = await runSkillAdd([url], { skills: ["nope"] });
    expect(added).toEqual([]);
    expect(failed[0]!.reason).toMatch(/no skill named "nope"/);
    expect((await readManifest(await shared())).sources).toEqual([]);
  });

  test("update brings a changed skill up to date, adds new ones, and leaves the rest", async () => {
    await runSkillAdd([url]);
    const before = (await readManifest(await shared())).sources[0]!;

    // Nothing moved: no fetch, nothing rewritten.
    let [report] = (await updateSkillSources(await shared()))!;
    expect(report).toMatchObject({ added: [], updated: [], behind: false });

    await write(join(upstream, "skills", "alpha", "SKILL.md"), skillFile("alpha", "new body"));
    await write(join(upstream, "skills", "gamma", "SKILL.md"), skillFile("gamma"));
    const head = commit("second");

    [report] = (await updateSkillSources(await shared(), { check: true }))!;
    expect(report).toMatchObject({ behind: true, latest: head });
    expect(await body("alpha")).toContain("body of alpha");

    [report] = (await updateSkillSources(await shared()))!;
    expect(report!.updated).toEqual(["alpha"]);
    expect(report!.added).toEqual(["gamma"]);
    expect(report!.unchanged).toEqual(["beta"]);
    expect(await body("alpha")).toContain("new body");
    const after = (await readManifest(await shared())).sources[0]!;
    expect(after.commit).toBe(head);
    expect(after.installed.beta!.tree).toBe(before.installed.beta!.tree);
  });

  test("a skill edited here is not overwritten unless forced", async () => {
    await runSkillAdd([url]);
    await write(join(sharedSkillsDir(), "alpha", "SKILL.md"), skillFile("alpha", "my edit"));
    await write(join(upstream, "skills", "alpha", "SKILL.md"), skillFile("alpha", "upstream edit"));
    commit("second");

    let [report] = (await updateSkillSources(await shared()))!;
    expect(report!.kept.map((k) => k.name)).toEqual(["alpha"]);
    expect(await body("alpha")).toContain("my edit");

    [report] = (await updateSkillSources(await shared(), { names: ["alpha"], force: true }))!;
    expect(report!.updated).toContain("alpha");
    expect(await body("alpha")).toContain("upstream edit");
  });

  test("a removed skill stays removed after an update", async () => {
    await runSkillAdd([url]);
    await runSkillRemove(["beta"]);
    await write(join(upstream, "skills", "alpha", "SKILL.md"), skillFile("alpha", "v2"));
    commit("second");
    await updateSkillSources(await shared());
    expect(await exists(join(sharedSkillsDir(), "beta"))).toBe(false);
    expect((await readManifest(await shared())).sources[0]!.exclude).toEqual(["beta"]);
  });

  test("a skill removed upstream keeps its copy here and drops out of the record", async () => {
    await runSkillAdd([url]);
    await rm(join(upstream, "skills", "beta"), { recursive: true });
    commit("drop beta");
    const [report] = (await updateSkillSources(await shared()))!;
    expect(report!.gone).toEqual(["beta"]);
    expect(await exists(join(sharedSkillsDir(), "beta", "SKILL.md"))).toBe(true);
  });

  test("the background check skips sources checked recently and pinned ones", async () => {
    await runSkillAdd([url]);
    // Just added: not due.
    expect(await updateSkillSources(await shared(), { dueMs: 3_600_000 })).toEqual([]);
    // Due straight away with a zero period.
    expect((await updateSkillSources(await shared(), { dueMs: 0 }))!.length).toBe(1);

    const sha = git("rev-parse", "HEAD");
    await runSkillRemove(["alpha", "beta"]);
    await runSkillAdd([url], { ref: sha });
    const listed = await listOwnSkills(await skillScope(null));
    expect(listed.every((s) => s.autoUpdate === false)).toBe(true);
    expect(await updateSkillSources(await shared(), { dueMs: 0 })).toEqual([]);
  });

  test("a background check with nothing due does not touch the skill folder", async () => {
    // Every catalog fingerprints the folder by its stat. A lock file created
    // and removed there on each idle check rebuilt every router in a daemon.
    await runSkillAdd([url]);
    const dir = await shared();
    const before = (await stat(dir)).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    expect(await updateSkillSources(dir, { dueMs: 3_600_000 })).toEqual([]);
    expect((await stat(dir)).mtimeMs).toBe(before);
  });

  test("a name already taken by another skill is left alone without --force", async () => {
    await write(join(base, "lib", "alpha", "SKILL.md"), skillFile("alpha", "mine"));
    await runSkillAdd([join(base, "lib", "alpha")]);
    const { added, failed } = await runSkillAdd([url]);
    expect(added.map((s) => s.name)).toEqual(["beta"]);
    expect(failed.map((f) => f.source)).toEqual([`${url} (alpha)`]);
    expect(await body("alpha")).toContain("mine");
  });
});

describe("adopting what npx skills installed", () => {
  const install = async (name: string, opts: { sourceUrl?: string; skillPath?: string; tree?: string } = {}) => {
    const canonical = join(home, ".agents", "skills", name);
    await write(join(canonical, "SKILL.md"), skillFile(name));
    // Linked into two agents, as the installer does.
    for (const agent of [".claude", ".cursor"]) {
      await mkdir(join(home, agent, "skills"), { recursive: true });
      await symlink(`../../.agents/skills/${name}`, join(home, agent, "skills", name));
    }
    const lockFile = npxLockPath();
    const lock = (await exists(lockFile)) ? JSON.parse(await readFile(lockFile, "utf8")) : { version: 3, skills: {}, lastSelectedAgents: ["claude-code"] };
    lock.skills[name] = {
      source: "o/r",
      sourceType: "github",
      sourceUrl: opts.sourceUrl ?? "https://github.com/o/r.git",
      skillPath: opts.skillPath ?? `skills/${name}/SKILL.md`,
      skillFolderHash: opts.tree ?? "",
      installedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await write(lockFile, JSON.stringify(lock, null, 2));
  };

  test("finds each skill's copy and the links agents have to it", async () => {
    await install("alpha");
    const { skills } = await findNpxSkills();
    expect(skills).toHaveLength(1);
    expect(skills[0]!.dir).toBe(join(home, ".agents", "skills", "alpha"));
    expect(skills[0]!.links.sort()).toEqual([
      join(home, ".claude", "skills", "alpha"),
      join(home, ".cursor", "skills", "alpha"),
    ]);
    expect(skills[0]!.updatable).toBe(true);
  });

  test("--dry-run changes nothing", async () => {
    await install("alpha");
    const { adopted } = await adoptNpxSkills({ dryRun: true });
    expect(adopted[0]!.removed).toHaveLength(3);
    expect(await exists(join(home, ".claude", "skills", "alpha", "SKILL.md"))).toBe(true);
    expect(await exists(join(sharedSkillsDir(), "alpha"))).toBe(false);
  });

  test("moves the skill behind the router, removes the agent links and lock entry, and restore undoes it", async () => {
    await install("alpha");
    await install("beta");
    const { adopted, backup } = await adoptNpxSkills({ names: ["alpha"] });
    expect(adopted.map((a) => a.id)).toEqual(["skill:alpha"]);
    expect(backup).toBeTruthy();

    expect(await exists(join(sharedSkillsDir(), "alpha", "SKILL.md"))).toBe(true);
    expect(await lstat(join(home, ".claude", "skills", "alpha")).catch(() => null)).toBeNull();
    expect(await lstat(join(home, ".cursor", "skills", "alpha")).catch(() => null)).toBeNull();
    expect(await exists(join(home, ".agents", "skills", "alpha"))).toBe(false);
    const lock = JSON.parse(await readFile(npxLockPath(), "utf8"));
    expect(Object.keys(lock.skills)).toEqual(["beta"]);
    // The rest of the lock file is the installer's and is kept.
    expect(lock.lastSelectedAgents).toEqual(["claude-code"]);
    // beta was not asked for.
    expect(await exists(join(home, ".claude", "skills", "beta", "SKILL.md"))).toBe(true);

    const { sources } = await readManifest(sharedSkillsDir());
    expect(sources[0]).toMatchObject({ url: "https://github.com/o/r.git", path: "skills/alpha", from: "npx-skills" });

    const { restored } = await restoreNpxSkills();
    expect(restored).toEqual(["alpha"]);
    expect(await readlink(join(home, ".claude", "skills", "alpha"))).toBe("../../.agents/skills/alpha");
    expect(await exists(join(home, ".claude", "skills", "alpha", "SKILL.md"))).toBe(true);
    expect(await exists(join(sharedSkillsDir(), "alpha"))).toBe(false);
    expect(Object.keys(JSON.parse(await readFile(npxLockPath(), "utf8")).skills).sort()).toEqual(["alpha", "beta"]);
    expect((await readManifest(sharedSkillsDir())).sources).toEqual([]);
  });

  test("an adopted skill updates from the repository the installer recorded", async () => {
    const tree = git("rev-parse", "HEAD:skills/alpha");
    await install("alpha", { sourceUrl: url, tree });
    // The installed copy matches upstream; the installer wrote no commit.
    await writeFile(join(home, ".agents", "skills", "alpha", "SKILL.md"), skillFile("alpha"));
    await write(join(home, ".agents", "skills", "alpha", "scripts", "run.sh"), "echo alpha\n");
    await adoptNpxSkills();

    let [report] = (await updateSkillSources(sharedSkillsDir()))!;
    expect(report).toMatchObject({ updated: [], unchanged: ["alpha"] });

    await write(join(upstream, "skills", "alpha", "SKILL.md"), skillFile("alpha", "v2"));
    commit("second");
    [report] = (await updateSkillSources(sharedSkillsDir()))!;
    expect(report!.updated).toEqual(["alpha"]);
    expect(await body("alpha")).toContain("v2");
    // Only the skill it adopted, not the repository's others.
    expect(await exists(join(sharedSkillsDir(), "beta"))).toBe(false);
  });

  test("a skill already in the router's folder is not replaced without --force", async () => {
    await install("alpha");
    await write(join(sharedSkillsDir(), "alpha", "SKILL.md"), skillFile("alpha", "mine"));
    const { adopted, skipped } = await adoptNpxSkills();
    expect(adopted).toEqual([]);
    expect(skipped[0]!.reason).toMatch(/--force/);
    expect(await exists(join(home, ".claude", "skills", "alpha", "SKILL.md"))).toBe(true);
  });
});
