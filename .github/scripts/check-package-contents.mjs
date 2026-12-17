#!/usr/bin/env node
// The repo is a pnpm workspace: the published CLI at the root, with site/ and
// infra/pulumi beside it as private packages. This fails if anything of theirs would
// ship: a file in the tarball, or one of their dependencies in the CLI's package.json.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const root = read("package.json");
const others = ["site/package.json", "infra/pulumi/package.json"].map(read);
const problems = [];

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }));
const allowed = /^(dist\/|README\.md$|LICENSE$|server\.json$|package\.json$)/;
for (const { path } of pack.files) if (!allowed.test(path)) problems.push(`unexpected file in the package: ${path}`);

for (const other of others) {
  if (!other.private) problems.push(`${other.name} must stay private, so it can never be published`);
  const theirs = Object.keys({ ...other.dependencies, ...other.devDependencies });
  const mine = { ...root.dependencies, ...root.peerDependencies, ...root.optionalDependencies };
  for (const name of theirs) {
    if (name in mine && name !== "typescript") problems.push(`${name} (a dependency of ${other.name}) is in the CLI's package.json`);
  }
}
if (root.workspaces) problems.push("package.json must not declare `workspaces`; pnpm-workspace.yaml does that");

if (problems.length) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
console.log(`ok: ${pack.files.length} files, ${Object.keys(root.dependencies).length} dependencies, nothing from site/ or infra/`);
