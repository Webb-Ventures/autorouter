// .github/scripts/release-gate.mjs: whether a release branch holds anything the latest release
// doesn't. publish.yml and deploy.yml publish and deploy only when it says so, which is what
// keeps a release branch made at an old commit from shipping old code as a new version.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = fileURLToPath(new URL("../.github/scripts/release-gate.mjs", import.meta.url));

/** A repository of its own, with `main` checked out and one commit on it. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "release-gate-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.test",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.test",
      },
    }).trim();
  let n = 0;
  /** A commit that changes a file. */
  const change = (file = "src.txt") => {
    writeFileSync(join(dir, file), `${++n}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", `change ${n}`);
  };
  /** What publish.yml does on a release branch: write the version, commit, tag. */
  const release = (tag: string) => {
    writeFileSync(join(dir, "package.json"), `{"version":"${tag.slice(1)}"}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", `chore(release): set version to ${tag.slice(1)}`);
    git("tag", tag);
  };
  const gate = (...args: string[]) => {
    const run = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir } });
    return { status: run.status, out: run.stdout + run.stderr };
  };
  git("init", "-q", "-b", "main");
  change();
  return { dir, git, change, release, gate };
}

test("with no earlier release, everything is new", () => {
  const { gate } = repo();
  expect(gate("--own", "v0.1.0").out).toContain("newer=true");
});

test("main merged into the release branch is something to release", () => {
  const { git, change, release, gate } = repo();
  git("switch", "-q", "-c", "release/v0.1.0");
  release("v0.1.0");
  git("switch", "-q", "main");
  const cutFrom = git("rev-parse", "HEAD");
  change();

  // As the release-pr skill opens it: the commit the last release was cut from, an empty commit.
  git("switch", "-q", "-c", "release/v0.2.0", cutFrom);
  git("commit", "-q", "--allow-empty", "-m", "open release v0.2.0 [skip ci]");
  const opened = gate("--own", "v0.2.0");
  expect(opened.status).toBe(0);
  expect(opened.out).toContain("newer=false");
  expect(opened.out).toContain("its files are those of v0.1.0");

  // The pull request from main, merged.
  git("merge", "-q", "--no-ff", "-m", "Merge main into release/v0.2.0", "main");
  expect(gate("--own", "v0.2.0").out).toContain("newer=true");
});

test("a release branch made by hand at an old commit releases nothing", () => {
  const { git, change, release, gate } = repo();
  const old = git("rev-parse", "HEAD");
  change();
  git("switch", "-q", "-c", "release/v0.1.0");
  release("v0.1.0");

  git("switch", "-q", "-c", "release/v9.9.9", old);
  const result = gate("--own", "v9.9.9");
  expect(result.status).toBe(0);
  expect(result.out).toContain("newer=false");
  expect(result.out).toContain("already part of v0.1.0");
});

test("a run started again after its own tag exists still finishes the release", () => {
  const { git, change, release, gate } = repo();
  git("switch", "-q", "-c", "release/v0.1.0");
  release("v0.1.0");
  git("switch", "-q", "main");
  change();
  git("switch", "-q", "-c", "release/v0.2.0");
  release("v0.2.0");
  // HEAD is v0.2.0's own commit: left out, so it is measured against v0.1.0.
  expect(gate("--own", "v0.2.0").out).toContain("newer=true");
  // The push's own commit, the one before the version was written.
  git("switch", "-q", "--detach", "HEAD^");
  expect(gate("--own", "v0.2.0").out).toContain("newer=true");
  // Without saying whose release it is, it is v0.2.0 over again.
  expect(gate().out).toContain("newer=false");
});

test("a fix on an older line is new, whatever newer release exists", () => {
  const { git, change, release, gate } = repo();
  git("switch", "-q", "-c", "release/v1.0.0");
  release("v1.0.0");
  git("switch", "-q", "main");
  change();
  git("switch", "-q", "-c", "release/v2.0.0");
  release("v2.0.0");

  git("switch", "-q", "-c", "release/v1.0.1", "v1.0.0");
  change("fix.txt");
  expect(gate("--own", "v1.0.1").out).toContain("newer=true");
});

test("it writes the answer for the workflow, and refuses a checkout without history", () => {
  const { dir, git, change, gate } = repo();
  change();
  const out = join(dir, "..", `gate-output-${Date.now()}`);
  const run = spawnSync(process.execPath, [script, "--own", "v0.1.0"], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: out },
  });
  expect(run.status).toBe(0);
  expect(execFileSync("cat", [out], { encoding: "utf8" })).toBe("newer=true\n");

  const shallow = mkdtempSync(join(tmpdir(), "release-gate-shallow-"));
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, shallow]);
  const refused = spawnSync(process.execPath, [script], { cwd: shallow, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir } });
  expect(refused.status).toBe(1);
  expect(refused.stdout).toContain("::error::");
  expect(gate("--bogus").status).toBe(2);
  void git;
});
