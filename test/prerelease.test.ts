// Pre-release builds from main (.github/workflows/publish.yml, RELEASING.md).
//
// The version script decides what gets published, and npm versions cannot be taken back,
// so its ordering is pinned here. The workflow checks guard the two things that would be
// expensive to get wrong: a pre-release landing on "latest", and a push to main running
// the real release.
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
  test("a push to main starts it", () => {
    expect(workflow).toMatch(/^ {4}branches: \["release\/v\*", main\]$/m);
    expect(workflow).not.toContain("staging");
  });

  test("the pre-release goes out under the dev tag, from main only", () => {
    expect(job("changes")).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'");
    const prerelease = job("prerelease");
    expect(prerelease).toContain("needs: changes");
    expect(prerelease).toContain("npm publish --tag dev");
    // Nothing a release does besides npm.
    expect(prerelease).not.toContain("mcp-publisher");
    expect(prerelease).not.toContain("git tag");
    expect(prerelease).not.toContain("gh release");
    expect(prerelease).not.toContain("contents: write");
    // The trusted publisher on npmjs.com is registered without an environment.
    expect(prerelease).not.toMatch(/^ {4}environment:/m);
  });

  test("the release runs for a release branch and never for a push to main", () => {
    // A dispatch names the release branch it publishes; a push must be to one.
    expect(job("prepare")).toContain(
      "if: github.event_name == 'workflow_dispatch' || startsWith(github.ref, 'refs/heads/release/v')",
    );
    expect(job("prepare")).toContain("format('release/{0}', inputs.tag)");
    for (const name of ["publish", "tag", "release"]) {
      expect(job(name), name).toMatch(/needs: (prepare|\[prepare, )/);
    }
    // The release's own publish has no dist-tag: it is "latest".
    expect(job("publish")).toMatch(/^ {12}npm publish$/m);
    // The only other `npm publish` is the pre-release's, under "dev".
    expect(workflow.match(/^\s+npm publish.*$/gm)?.map((line) => line.trim())).toEqual(["npm publish", "npm publish --tag dev"]);
  });

  test("a release branch with nothing newer than the last release publishes nothing", () => {
    const prepare = job("prepare");
    const gate = prepare.indexOf('run: node .github/scripts/release-gate.mjs --own "$RELEASE_TAG"');
    expect(gate).toBeGreaterThan(-1);
    // Asked before the version is written or anything is pushed, and with the whole history.
    expect(prepare).toContain("fetch-depth: 0");
    expect(gate).toBeLessThan(prepare.indexOf("- name: Synchronize version metadata"));
    expect(gate).toBeLessThan(prepare.indexOf("git push origin"));
    for (const name of ["Synchronize version metadata", "Commit version metadata"]) {
      const at = prepare.indexOf(`- name: ${name}\n`);
      expect(prepare.slice(at, at + 200), name).toContain("if: steps.gate.outputs.newer == 'true'");
    }
    // A "no" skips the publish, and the tag and the GitHub release with it.
    expect(job("publish")).toContain("    if: needs.prepare.outputs.newer == 'true'\n");
    expect(job("tag")).toContain("needs: [prepare, publish]");
    expect(job("release")).toContain("needs: [prepare, publish, tag]");
  });
});
