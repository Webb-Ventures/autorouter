// .github/scripts/ci-gate.mjs decides that tests may be skipped, and that a deploy or a publish
// may go ahead, so both answers are pinned against a stand-in for GitHub's API. The workflow
// checks guard what would let untested code out: a required check skipped for the wrong reason,
// or a publish that doesn't wait for CI.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const script = fileURLToPath(new URL("../.github/scripts/ci-gate.mjs", import.meta.url));
const workflow = (name: string) => readFile(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");

const SHA = "c0ffee";
const HEAD = "beef";
const TREE = "7ree";

type Run = { event: string; status: string; conclusion?: string; run_number?: number };
type Artifact = { expired?: boolean; fork?: boolean };
type Api = {
  /** What each successive question gets; the last answer repeats. */
  runs?: Run[][];
  artifacts?: Artifact[][];
  broken?: boolean;
};

async function gate(command: string, event: string, api: Api) {
  const asked: string[] = [];
  const next = <T>(answers: T[][] | undefined) => (answers && answers.length > 1 ? answers.shift()! : answers?.[0] ?? []);
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    asked.push(url.pathname + url.search);
    const path = url.pathname.replace("/repos/o/r/", "");
    let body: unknown;
    if (api.broken) response.statusCode = 500;
    else if (path === `git/commits/${SHA}`) body = { tree: { sha: TREE } };
    else if (path === "actions/artifacts" && url.searchParams.get("name") === `tested-${TREE}`) {
      body = {
        artifacts: next(api.artifacts).map(({ expired = false, fork = false }) => ({
          expired,
          workflow_run: { repository_id: 1, head_repository_id: fork ? 2 : 1 },
        })),
      };
    } else if (path === "actions/workflows/ci.yml/runs") {
      body = { workflow_runs: next(api.runs).map((run, i) => ({ run_number: i, html_url: "u", ...run })) };
    } else response.statusCode = 404;
    response.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const output = join(mkdtempSync(join(tmpdir(), "ci-gate-")), "output");
  writeFileSync(output, "");
  const child = spawn(process.execPath, [script, command], {
    env: {
      PATH: process.env.PATH,
      GH_TOKEN: "t",
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SHA: SHA,
      GITHUB_EVENT_NAME: event,
      GITHUB_OUTPUT: output,
      PR_HEAD_SHA: HEAD,
      CI_GATE_POLL_MS: "1",
    },
  });
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const status = await new Promise((resolve) => child.on("close", resolve));
  server.close();
  return { status, log, asked, output: readFileSync(output, "utf8") };
}

const YES = `tree=${TREE}\ntested=true\n`;
const NO = `tree=${TREE}\ntested=false\n`;

describe("ci-gate.mjs tested", () => {
  test("a tree with a full pass is not tested again", async () => {
    expect((await gate("tested", "push", { artifacts: [[{}]] })).output).toBe(YES);
    expect((await gate("tested", "pull_request", { artifacts: [[{}]] })).output).toBe(YES);
  });

  test("a tree nobody tested is tested", async () => {
    expect((await gate("tested", "push", {})).output).toBe(NO);
    expect((await gate("tested", "pull_request", {})).output).toBe(NO);
  });

  test("an expired pass, or one from a fork, doesn't count", async () => {
    expect((await gate("tested", "push", { artifacts: [[{ expired: true }, { fork: true }]] })).output).toBe(NO);
  });

  test("a merge made just before its pull request recorded the pass still finds it", async () => {
    expect((await gate("tested", "push", { artifacts: [[], [], [{}]] })).output).toBe(YES);
  });

  test("the release pull request waits for staging's own run rather than testing beside it", async () => {
    const running = [{ event: "push", status: "in_progress" }];
    const done = [{ event: "push", status: "completed", conclusion: "success" }];
    const ran = await gate("tested", "pull_request", { runs: [running, running, done], artifacts: [[], [], [], [{}]] });
    expect(ran.output).toBe(YES);
    expect(ran.asked.some((path) => path.includes(`head_sha=${HEAD}`))).toBe(true);
    // Its own run is on the same commit, and is not one to wait for.
    const own = [{ event: "pull_request", status: "in_progress" }];
    expect((await gate("tested", "pull_request", { runs: [own] })).output).toBe(NO);
  });

  test("a run started by hand always tests", async () => {
    expect((await gate("tested", "workflow_dispatch", { artifacts: [[{}]] })).output).toBe(NO);
  });

  test("when GitHub doesn't answer, the tests run", async () => {
    const ran = await gate("tested", "push", { broken: true });
    expect(ran.status).toBe(0);
    expect(ran.output).toBe("tree=\ntested=false\n");
  });
});

describe("ci-gate.mjs wait", () => {
  const push = (status: string, conclusion?: string, run_number = 1): Run => ({ event: "push", status, conclusion, run_number });

  test("goes ahead once CI's run on the commit has passed", async () => {
    const ran = await gate("wait", "push", { runs: [[], [push("queued")], [push("in_progress")], [push("completed", "success")]] });
    expect(ran.status, ran.log).toBe(0);
    expect(ran.asked.at(-1)).toContain(`head_sha=${SHA}`);
  });

  test("refuses when CI failed or was cancelled, or never ran", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out"]) {
      expect((await gate("wait", "push", { runs: [[push("completed", conclusion)]] })).status, conclusion).toBe(1);
    }
    expect((await gate("wait", "push", {})).status).toBe(1);
    // A pull request's run tested its merge, not this commit.
    const other = [{ event: "pull_request", status: "completed", conclusion: "success" }];
    expect((await gate("wait", "push", { runs: [other] })).status).toBe(1);
  });

  test("the newest run decides, and an API that stays down refuses", async () => {
    const runs = [push("completed", "success", 1), push("completed", "failure", 2)];
    expect((await gate("wait", "push", { runs: [runs] })).status).toBe(1);
    expect((await gate("wait", "push", { broken: true })).status).toBe(1);
  });
});

describe("the workflows", () => {
  /** The checks the rules of main and staging require, by name. */
  const required = [
    "test (ubuntu-latest)",
    "test (macos-latest)",
    "site build and test",
    "infra typecheck and test",
    "package contents",
  ];

  test("ci.yml skips a required check only when the tree was tested, and keeps its name when it does", async () => {
    const ci = await workflow("ci");
    for (const name of required) {
      expect(ci, name).toContain(
        `    name: ${name}\n    needs: tested\n    if: \${{ !cancelled() && needs.tested.outputs.tested != 'true' }}\n`,
      );
    }
    // A matrix job that is skipped reports as "test (${{ matrix.os }})", which no rule asks for.
    expect(ci).not.toMatch(/^ {4}strategy:/m);
  });

  test("ci.yml records a pass only after every job, with no condition that outlives a failure", async () => {
    const ci = await workflow("ci");
    const record = ci.slice(ci.indexOf("\n  record:\n"));
    expect(record).toContain("needs: [tested, test-linux, test-macos, site, infra, package]");
    expect(record).toContain("    if: needs.tested.outputs.tree != ''\n");
    expect(record).toContain("name: tested-${{ env.TREE }}");
    const jobs = [...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z][\w-]*):\n/gm)].map((found) => found[1]);
    expect(jobs).toEqual(["tested", "test-linux", "test-macos", "site", "infra", "package", "record"]);
  });

  test("a push keeps its CI run when another follows, for the deploy that waits on it", async () => {
    const ci = await workflow("ci");
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(ci).toContain("github.event_name == 'pull_request' && github.ref || github.sha");
  });

  test("the tests run in ci.yml and nowhere else", async () => {
    for (const name of ["deploy", "staging", "publish", "infra"]) {
      const text = await workflow(name);
      expect(text, name).not.toMatch(/pnpm.* (run typecheck|test)$/m);
      expect(text, name).not.toContain("vitest");
      expect(text, name).toContain("uses: ./.github/workflows/ci-passed.yml");
    }
    expect(await workflow("ci-passed")).toContain("run: node .github/scripts/ci-gate.mjs wait\n");
  });
});
