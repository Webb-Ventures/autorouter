// Pre-release builds from staging, and releases from main (.github/workflows/publish.yml, RELEASING.md).
//
// The version script decides what gets published, and npm versions cannot be taken back,
// so its ordering is pinned here. The workflow checks guard the two things that would be
// expensive to get wrong: a pre-release landing on "latest", and a push to staging
// running the real release.
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { compareVersions } from "../src/cli/update.ts";

const script = fileURLToPath(new URL("../.github/scripts/prerelease-version.mjs", import.meta.url));
const workflow = await readFile(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");

function version(...args: string[]) {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: run.status, out: run.stdout.trim(), err: run.stderr };
}

/** One job's block of the workflow, by its key. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("the pre-release version", () => {
  test("is the next patch after the newest release when package.json is behind it", () => {
    expect(version("--latest", "0.3.8", "--current", "0.1.0", "--build", "57").out).toBe("0.3.9-dev.57");
    expect(version("--latest", "0.3.8", "--current", "0.3.8", "--build", "57").out).toBe("0.3.9-dev.57");
  });

  test("is package.json's own version when that is ahead of npm", () => {
    expect(version("--latest", "0.3.8", "--current", "0.4.0", "--build", "3").out).toBe("0.4.0-dev.3");
    expect(version("--latest", "0.3.8", "--current", "0.3.10", "--build", "3").out).toBe("0.3.10-dev.3");
    expect(version("--latest", "1.0.0", "--current", "0.9.9", "--build", "3").out).toBe("1.0.1-dev.3");
  });

  test("sorts after the newest release and before the one it leads up to", () => {
    const dev = version("--latest", "0.3.8", "--current", "0.1.0", "--build", "57").out;
    expect(compareVersions(dev, "0.3.8")).toBe(1);
    expect(compareVersions(dev, "0.3.9")).toBe(-1);
  });

  test("refuses anything it can't turn into a version", () => {
    for (const args of [
      ["--latest", "0.3.8", "--current", "0.1.0"],
      ["--latest", "0.3.8", "--current", "0.1.0", "--build", "0"],
      ["--latest", "0.3.8", "--current", "0.1.0", "--build", "1.5"],
      ["--latest", "", "--current", "0.1.0", "--build", "4"],
      ["--current", "0.1.0", "--build", "4"],
    ]) {
      const run = version(...args);
      expect(run.status, args.join(" ")).toBe(1);
      expect(run.out).toBe("");
    }
  });
});

describe("publish.yml", () => {
  test("a push to staging or main starts it, and nothing else does", () => {
    expect(workflow).toMatch(/^ {2}push:\n {4}branches: \[staging, main\]\n/m);
    expect(workflow).not.toMatch(/^ {2}pull_request/m);
    expect(workflow).not.toContain("refs/heads/release");
  });

  test("the pre-release goes out under the dev tag, from staging only", () => {
    expect(job("changes")).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/staging'");
    const prerelease = job("prerelease");
    expect(prerelease).toContain("needs: [checks, changes]");
    expect(prerelease).toContain("npm publish --tag dev");
    // Nothing a release does besides npm.
    expect(prerelease).not.toContain("mcp-publisher");
    expect(prerelease).not.toContain("git tag");
    expect(prerelease).not.toContain("gh release");
    expect(prerelease).not.toContain("contents: write");
    // The trusted publisher on npmjs.com is registered without an environment.
    expect(prerelease).not.toMatch(/^ {4}environment:/m);
  });

  test("the release runs for main and never for a push to staging", () => {
    expect(job("prepare")).toContain("    if: github.ref == 'refs/heads/main'\n");
    // "checks" waits for CI on this commit: nothing is published before it passes.
    expect(job("publish")).toContain("needs: [checks, prepare]");
    for (const name of ["tag", "release"]) expect(job(name), name).toContain("needs: [prepare, publish");
    // The release's own publish has no dist-tag: it is "latest".
    expect(job("publish")).toMatch(/^ {12}npm publish$/m);
    // The only other `npm publish` is the pre-release's, under "dev".
    expect(workflow.match(/^\s+npm publish.*$/gm)?.map((line) => line.trim())).toEqual(["npm publish", "npm publish --tag dev"]);
  });

  test("main with nothing newer than the last release publishes nothing", () => {
    const prepare = job("prepare");
    const gate = prepare.indexOf("run: node .github/scripts/release-gate.mjs\n");
    expect(gate).toBeGreaterThan(-1);
    // Asked before a version is chosen, and with the whole history.
    expect(prepare).toContain("fetch-depth: 0");
    const choose = prepare.indexOf("- name: Choose the version\n");
    expect(gate).toBeLessThan(choose);
    expect(prepare.slice(choose, choose + 200)).toContain("if: steps.gate.outputs.newer == 'true'");
    // A "no" skips the publish, and the tag and the GitHub release with it.
    expect(job("publish")).toContain("    if: needs.prepare.outputs.newer == 'true'\n");
    expect(job("tag")).toContain("needs: [prepare, publish]");
    expect(job("release")).toContain("needs: [prepare, publish, tag]");
  });

  test("the release pushes its tag and nothing to a branch, once npm has the version", () => {
    expect(workflow.match(/git push .*/g)).toEqual(['git push origin "refs/tags/$RELEASE_TAG"']);
    // A version npm already has is only skipped when this commit is what it was published from.
    expect(job("publish")).toContain('if [ "$PUBLISHED_SHA" != "$GITHUB_SHA" ]; then');
  });
});
