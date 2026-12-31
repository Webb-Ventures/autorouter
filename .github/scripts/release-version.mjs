#!/usr/bin/env node
// The version a push to main releases (publish.yml).
//
//   release-version.mjs --bump patch     v0.3.16 is the newest tag   -> 0.3.17
//   release-version.mjs --bump minor                                 -> 0.4.0
//   release-version.mjs --bump patch     package.json says 0.5.0     -> 0.5.0
//
// package.json's own version wins when it is ahead of the newest release: someone set it for
// this one (the release-tag skill). It is usually behind, because the version a release goes
// out with is committed on its tag and not on main. --current X.Y.Z stands in for package.json.
//
// Counted from the tags and not from npm, so a run started again after npm took the version but
// before the tag was made chooses the same version and finishes that release.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function fail(message) {
  console.error(message);
  console.error("Usage: release-version.mjs --bump patch|minor|major [--current X.Y.Z]");
  process.exit(1);
}

const parse = (version) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "")?.slice(1, 4).map(Number);

const bump = option("bump");
if (!["patch", "minor", "major"].includes(bump)) fail(`--bump must be patch, minor or major, got ${JSON.stringify(bump)}`);

const current = parse(option("current") ?? JSON.parse(readFileSync("package.json", "utf8")).version);
if (!current) fail("package.json's version is not X.Y.Z");

// Newest version first; a tag that isn't plain vX.Y.Z is not a release to count from.
const latest = execFileSync("git", ["tag", "--list", "v*", "--sort=-v:refname"], { encoding: "utf8" })
  .split("\n")
  .map(parse)
  .find(Boolean);

function next() {
  if (!latest) return current;
  const differs = current.findIndex((n, i) => n !== latest[i]);
  if (differs !== -1 && current[differs] > latest[differs]) return current;
  const [major, minor, patch] = latest;
  if (bump === "major") return [major + 1, 0, 0];
  if (bump === "minor") return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

console.log(next().join("."));
