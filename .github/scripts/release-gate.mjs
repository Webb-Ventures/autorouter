#!/usr/bin/env node
// Does this release branch hold anything the latest release doesn't? publish.yml and deploy.yml
// ask before they publish or deploy, so a release branch made at an old commit can't ship old
// code as a new version.
//
//   node release-gate.mjs --own v0.4.0     prints newer=true|false, and writes it to GITHUB_OUTPUT
//
// `--own` is the version this branch releases. Its own tag is left out, so a run started again
// after the tag was made still finishes the release.
//
// Nothing is newer when HEAD is already part of another release (an ancestor of its tag), or
// when its files are those of the latest release, before or after that release's version commit.
// That second case is a release branch as the release-pr skill opens it: the commit the last
// release was cut from, plus an empty commit, with `main` not merged in yet.
//
// A repository with no release tags has everything to release. A checkout without its history
// can't answer, and fails: the workflows check out with fetch-depth: 0.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Whether a git command exits 0: for the ones that answer with their status. */
function ok(...args) {
  try {
    execFileSync("git", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const args = process.argv.slice(2);
const own = args[0] === "--own" ? (args[1] ?? "") : "";
if (args.length > 0 && args[0] !== "--own") {
  console.error("usage: release-gate.mjs [--own vX.Y.Z]");
  process.exit(2);
}

function decide() {
  if (git("rev-parse", "--is-shallow-repository") === "true") {
    throw new Error("the checkout has no history (fetch-depth: 0 is needed), so what is newer can't be told");
  }
  const releases = (name) => /^v\d+\.\d+\.\d+/.test(name) && name !== own;
  // Newest version first.
  const tags = git("tag", "--list", "v*", "--sort=-v:refname").split("\n").filter(releases);
  if (tags.length === 0) return { newer: true, why: "there is no earlier release" };

  const within = git("tag", "--contains", "HEAD", "--list", "v*").split("\n").filter(releases);
  if (within.length > 0) return { newer: false, why: `this commit is already part of ${within[0]}` };

  const latest = tags[0];
  // The release's own commit, and the one its version was written on top of.
  for (const commit of [latest, `${latest}^`]) {
    if (ok("rev-parse", "--verify", "--quiet", `${commit}^{commit}`) && ok("diff", "--quiet", commit, "HEAD")) {
      return { newer: false, why: `its files are those of ${latest}` };
    }
  }
  return { newer: true, why: `it differs from ${latest}` };
}

let result;
try {
  result = decide();
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exit(1);
}
console.log(`newer=${result.newer} (${result.why})`);
if (!result.newer) {
  console.log(`::notice::Nothing to release: ${result.why}. Merge main into the release branch to release it.`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `newer=${result.newer}\n`);
