#!/usr/bin/env node
// Does main hold anything the latest release doesn't? publish.yml asks before it publishes, so
// running it again on a commit that is already out can't ship the same code as a new version.
//
//   node release-gate.mjs     prints newer=true|false, and writes it to GITHUB_OUTPUT
//
// Nothing is newer when HEAD is already part of a release (an ancestor of its tag: the tag is
// one version commit on top of the main it released), or when its files are those of the latest
// release, before or after that version commit.
//
// A repository with no release tags has everything to release. A checkout without its history
// can't answer, and fails: the workflow checks out with fetch-depth: 0.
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

if (process.argv.length > 2) {
  console.error("usage: release-gate.mjs");
  process.exit(2);
}

function decide() {
  if (git("rev-parse", "--is-shallow-repository") === "true") {
    throw new Error("the checkout has no history (fetch-depth: 0 is needed), so what is newer can't be told");
  }
  const releases = (name) => /^v\d+\.\d+\.\d+/.test(name);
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
if (!result.newer) console.log(`::notice::Nothing to release: ${result.why}.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `newer=${result.newer}\n`);
