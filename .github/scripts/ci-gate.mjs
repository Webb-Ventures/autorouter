#!/usr/bin/env node
// Keeps one source tree from being tested twice.
//
//   ci-gate.mjs tested   ci.yml's first job: has a full CI run already passed on this tree?
//   ci-gate.mjs wait     deploys and publishes: wait for CI's run on this commit to pass
//
// A full pass of ci.yml uploads an artifact named tested-<tree>, where <tree> is the git tree
// of the commit it checked out (for a pull request, the merge GitHub made of it). A tree's id is
// a hash of every file, so the push that a merge makes has the same one exactly when the merge
// holds what the pull request tested. If the base moved in between it differs, and the tests run.
//
// Not being sure counts as "not tested" in `tested`, and as a failure in `wait`.
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const {
  GH_TOKEN,
  GITHUB_API_URL = "https://api.github.com",
  GITHUB_REPOSITORY,
  GITHUB_SHA,
  GITHUB_EVENT_NAME,
  GITHUB_OUTPUT,
  // The pull request's own commit; GITHUB_SHA is its merge into the base.
  PR_HEAD_SHA,
} = process.env;
const POLL_MS = Number(process.env.CI_GATE_POLL_MS ?? 15_000);
/** How many polls something that should appear any moment gets before it counts as missing. */
const GRACE_POLLS = 4;

async function api(path) {
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
  return response.json();
}

/** Did a run of this repository's own code pass on the tree? A fork's artifact proves nothing. */
async function passed(tree) {
  const { artifacts } = await api(`actions/artifacts?name=tested-${tree}&per_page=100`);
  return artifacts.some(
    ({ expired, workflow_run: run }) => !expired && run && run.head_repository_id === run.repository_id,
  );
}

/** The newest CI run on a commit that a push or a person started, or undefined. */
async function branchRun(sha) {
  const { workflow_runs: runs } = await api(`actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`);
  return runs
    .filter((run) => run.event !== "pull_request")
    .sort((a, b) => b.run_number - a.run_number)[0];
}

async function alreadyTested(tree) {
  // Someone who starts CI by hand wants it to run.
  if (GITHUB_EVENT_NAME === "workflow_dispatch") return false;
  for (let poll = 0; ; poll++) {
    if (await passed(tree)) return true;
    if (GITHUB_EVENT_NAME === "pull_request") {
      // The release pull request's commit is staging's, which staging's own push may be testing.
      const run = await branchRun(PR_HEAD_SHA);
      if (!run || run.status === "completed") return passed(tree);
    } else if (poll >= GRACE_POLLS) {
      // A pull request merged the moment its checks passed may not have recorded it yet.
      return false;
    }
    await sleep(POLL_MS);
  }
}

async function tested() {
  let tree = "";
  let result = false;
  try {
    tree = (await api(`git/commits/${GITHUB_SHA}`)).tree.sha;
    result = await alreadyTested(tree);
  } catch (error) {
    console.log(`::warning::Could not tell whether this tree was tested, so testing it: ${error.message}`);
  }
  console.log(result ? `Tree ${tree} already passed CI: nothing to test again.` : `Tree ${tree} needs testing.`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `tree=${tree}\ntested=${result}\n`);
}

async function wait() {
  let missing = 0;
  let errors = 0;
  for (;;) {
    let run;
    try {
      run = await branchRun(GITHUB_SHA);
      errors = 0;
    } catch (error) {
      if (++errors > GRACE_POLLS) throw error;
      await sleep(POLL_MS);
      continue;
    }
    if (run?.status === "completed") {
      if (run.conclusion === "success") return console.log(`CI passed on ${GITHUB_SHA}: ${run.html_url}`);
      throw new Error(`CI ended "${run.conclusion}" on ${GITHUB_SHA}: ${run.html_url}. Re-run it, then this.`);
    }
    if (!run && ++missing > GRACE_POLLS) {
      throw new Error(`CI has no run on ${GITHUB_SHA}. Start one on this branch (Actions, CI, Run workflow), then re-run this.`);
    }
    await sleep(POLL_MS);
  }
}

const command = { tested, wait }[process.argv[2]];
if (!command) {
  console.error("usage: ci-gate.mjs tested|wait");
  process.exit(2);
}
try {
  await command();
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exitCode = 1;
}
