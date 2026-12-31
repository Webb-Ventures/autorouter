// What publish.yml decides before it releases main: whether there is anything to release
// (.github/scripts/release-gate.mjs), and as which version (.github/scripts/release-version.mjs).
// npm versions and tags can't be taken back, so both are pinned here against real repositories.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = (name: string) => fileURLToPath(new URL(`../.github/scripts/${name}.mjs`, import.meta.url));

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
  /** What publish.yml does: the version committed on top of main, tagged, and main left alone. */
  const release = (tag: string) => {
    const branch = git("branch", "--show-current");
    git("switch", "-q", "--detach");
    writeFileSync(join(dir, "package.json"), `{"version":"${tag.slice(1)}"}\n`);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", `chore(release): set version to ${tag.slice(1)}`);
    git("tag", tag);
    git("switch", "-q", branch);
  };
  const run = (name: string, args: string[]) => {
    const ran = spawnSync(process.execPath, [script(name), ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir },
    });
    return { status: ran.status, out: ran.stdout + ran.stderr };
  };
  const gate = (...args: string[]) => run("release-gate", args);
  const version = (...args: string[]) => run("release-version", args);
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), `{"version":"0.1.0"}\n`);
  change();
  return { dir, git, change, release, gate, version };
}

test("with no earlier release, everything is new", () => {
  const { gate } = repo();
  expect(gate().out).toContain("newer=true");
});

test("staging merged into main is something to release, once", () => {
  const { git, change, release, gate } = repo();
  release("v0.1.0");
  expect(gate().out).toContain("newer=false");
  expect(gate().out).toContain("already part of v0.1.0");

  git("switch", "-q", "-c", "staging");
  change();
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "Merge staging into main", "staging");
  const merged = gate();
  expect(merged.status).toBe(0);
  expect(merged.out).toContain("newer=true");

  release("v0.1.1");
  expect(gate().out).toContain("newer=false");
});

test("a merge that changes no file releases nothing", () => {
  const { git, release, gate } = repo();
  release("v0.1.0");
  git("commit", "-q", "--allow-empty", "-m", "nothing");
  expect(gate().out).toContain("its files are those of v0.1.0");
});

test("releases made from release branches, as they were before staging, still count", () => {
  const { git, change, gate } = repo();
  git("switch", "-q", "-c", "release/v0.2.0");
  git("commit", "-q", "--allow-empty", "-m", "chore(release): open release/v0.2.0 [skip ci]");
  git("switch", "-q", "main");
  change();
  git("switch", "-q", "release/v0.2.0");
  git("merge", "-q", "--no-ff", "-m", "Merge main", "main");
  git("commit", "-q", "--allow-empty", "-m", "chore(release): set version to 0.2.0");
  git("tag", "v0.2.0");
  git("switch", "-q", "main");
  expect(gate().out).toContain("newer=false");
  change();
  expect(gate().out).toContain("newer=true");
});

test("it writes the answer for the workflow, and refuses a checkout without history", () => {
  const { dir, change, gate } = repo();
  change();
  const out = join(mkdtempSync(join(tmpdir(), "release-gate-output-")), "output");
  const run = spawnSync(process.execPath, [script("release-gate")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: out },
  });
  expect(run.status).toBe(0);
  expect(execFileSync("cat", [out], { encoding: "utf8" })).toBe("newer=true\n");

  const shallow = mkdtempSync(join(tmpdir(), "release-gate-shallow-"));
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, shallow]);
  const refused = spawnSync(process.execPath, [script("release-gate")], {
    cwd: shallow,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir },
  });
  expect(refused.status).toBe(1);
  expect(refused.stdout).toContain("::error::");
  expect(gate("--bogus").status).toBe(2);
});

test("the version is a bump of the newest tag, by version and not by date", () => {
  const { git, version } = repo();
  for (const tag of ["v0.3.10", "v0.3.9", "v0.4.0-rc.1", "vnext"]) git("tag", tag);
  expect(version("--bump", "patch").out.trim()).toBe("0.3.11");
  expect(version("--bump", "minor").out.trim()).toBe("0.4.0");
  expect(version("--bump", "major").out.trim()).toBe("1.0.0");
});

test("package.json's version is released as it is when it is ahead, and never when it is behind", () => {
  const { git, version } = repo();
  // Nothing released yet: whatever package.json says.
  expect(version("--bump", "patch").out.trim()).toBe("0.1.0");
  git("tag", "v0.3.16");
  expect(version("--bump", "patch", "--current", "0.4.0").out.trim()).toBe("0.4.0");
  expect(version("--bump", "minor", "--current", "0.5.0").out.trim()).toBe("0.5.0");
  expect(version("--bump", "patch", "--current", "0.3.16").out.trim()).toBe("0.3.17");
  expect(version("--bump", "patch", "--current", "0.3.9").out.trim()).toBe("0.3.17");
});

test("an unknown bump or a version that isn't one is refused", () => {
  const { version } = repo();
  for (const args of [[], ["--bump", "tiny"], ["--bump", "patch", "--current", "1.0"]]) {
    expect(version(...args).status, args.join(" ")).toBe(1);
  }
});
