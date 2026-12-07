#!/usr/bin/env node
// The version a push to staging publishes: <next version>-dev.<build>.
//
//   prerelease-version.mjs --latest 0.3.8 --build 57            -> 0.3.9-dev.57
//   prerelease-version.mjs --latest 0.3.8 --build 57 --current 0.4.0 -> 0.4.0-dev.57
//
// --latest is the newest release on npm; --build is the workflow's run number, so each
// build sorts after the last. The next version is package.json's own when that is ahead
// of npm (someone set it for the coming release), and otherwise the next patch: release
// versions are only committed on release branches, so package.json is usually behind.
// A pre-release of X.Y.Z sorts below X.Y.Z, so the real release still wins.
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function fail(message) {
  console.error(message);
  console.error("Usage: prerelease-version.mjs --latest X.Y.Z --build N [--current X.Y.Z]");
  process.exit(1);
}

/** X.Y.Z as numbers, ignoring any pre-release or build suffix. */
function core(version, what) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version ?? "");
  if (!match) fail(`${what} is not a version: ${JSON.stringify(version)}`);
  return match.slice(1, 4).map(Number);
}

const build = option("build");
if (!/^[1-9]\d*$/.test(build ?? "")) fail(`--build must be a positive whole number, got ${JSON.stringify(build)}`);

const latest = core(option("latest"), "--latest");
const current = core(option("current") ?? JSON.parse(readFileSync("package.json", "utf8")).version, "the current version");

const differs = current.findIndex((n, i) => n !== latest[i]);
const ahead = differs !== -1 && current[differs] > latest[differs];
const next = ahead ? current : [latest[0], latest[1], latest[2] + 1];

console.log(`${next.join(".")}-dev.${build}`);
