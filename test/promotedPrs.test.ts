// .agents/skills/release-pr/scripts/promoted-prs.sh, which writes the release pull request's
// table: run against a throwaway repo and a fake gh that answers from fixtures through real jq.
// Pins two things you can't see in one run's output: the GraphQL and REST paths give the same
// body, and a stack merged in one go lists every PR in it, not just one. (From mergepond, which
// has the same script.)
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

const SCRIPT = fileURLToPath(new URL("../.agents/skills/release-pr/scripts/promoted-prs.sh", import.meta.url));

// Answers `pr list` from graphql.json and `api …&page=N` from that page of
// rest.json, applying the caller's --jq filter as gh would.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
filter=""; path=""
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift 2 ;;
    repos/*) path="$1"; shift ;;
    *) shift ;;
  esac
done
if [ -z "$path" ]; then
  if [ -n "\${FAKE_GH_GRAPHQL_FAIL:-}" ]; then
    echo "GraphQL: API rate limit already exceeded for user ID 1." >&2
    exit 1
  fi
  jq -r "$filter" "$FIXTURES/graphql.json"
else
  page="\${path##*page=}"
  jq -c --argjson p "$page" '.[($p - 1) * 100:$p * 100]' "$FIXTURES/rest.json" | jq -r "$filter"
fi
`;

let dir: string;
let env: NodeJS.ProcessEnv;
let shas: Record<"squash" | "stack" | "direct" | "bot", string>;

const git = (...args: string[]) => execFileSync("git", args, { cwd: join(dir, "repo"), env, encoding: "utf8" }).trim();
const commit = (msg: string) => {
  git("commit", "-q", "--allow-empty", "-m", msg);
  return git("rev-parse", "HEAD");
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "promoted-prs-"));
  env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    FIXTURES: dir,
    REPO: "acme/widgets",
    BASE: "main",
    HEAD: "staging",
  };
  execFileSync("mkdir", ["-p", join(dir, "repo"), join(dir, "bin")]);
  writeFileSync(join(dir, "bin", "gh"), FAKE_GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);

  git("init", "-q", "-b", "main");
  commit("Initial");
  git("checkout", "-q", "-b", "staging");
  const squash = commit("Docs: a pipe | in the title (#5)");
  git("checkout", "-q", "-b", "stack");
  commit("Stack: bottom");
  commit("Stack: top");
  git("checkout", "-q", "staging");
  git("merge", "-q", "--no-ff", "-m", "Merge pull request #8 from acme/stack", "stack");
  const stack = git("rev-parse", "HEAD");
  shas = { squash, stack, direct: commit("A direct push"), bot: commit("Bump a dependency (#9)") };

  // One merge commit for #6, #7 and #8, listed out of order on purpose.
  const prs = [
    { number: 9, title: "Bump a dependency", login: "dependabot", bot: true, oid: shas.bot },
    { number: 8, title: "Stack: top", login: "riley", oid: shas.stack },
    { number: 6, title: "Stack: bottom", login: "riley", oid: shas.stack },
    { number: 7, title: "Stack: middle", login: "sam", oid: shas.stack },
    { number: 5, title: "Docs: a pipe | in the title", login: "riley", oid: shas.squash },
  ];
  writeFileSync(
    join(dir, "graphql.json"),
    JSON.stringify(
      prs.map((p) => ({
        number: p.number,
        title: p.title,
        author: p.bot ? { is_bot: true, login: `app/${p.login}` } : { login: p.login },
        mergeCommit: { oid: p.oid },
      })),
    ),
  );
  // 150 closed-but-unmerged PRs first, so the merged ones sit on page 2.
  const unmerged = Array.from({ length: 150 }, (_, i) => ({
    number: 100 + i,
    title: "Closed",
    user: { login: "riley", type: "User" },
    merged_at: null,
    merge_commit_sha: "f".repeat(40),
  }));
  writeFileSync(
    join(dir, "rest.json"),
    JSON.stringify([
      ...unmerged,
      ...prs.map((p) => ({
        number: p.number,
        title: p.title,
        user: p.bot ? { login: `${p.login}[bot]`, type: "Bot" } : { login: p.login, type: "User" },
        merged_at: "2026-12-01T00:00:00Z",
        merge_commit_sha: p.oid,
      })),
    ]),
  );
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
  const r = spawnSync("bash", [SCRIPT, ...args], {
    cwd: join(dir, "repo"),
    env: { ...env, ...extra },
    encoding: "utf8",
  });
  expect(r.status, r.stderr).toBe(0);
  return r;
};

test("a stack merged in one go lists each PR by number, at its merge", () => {
  expect(run(["--tsv"]).stdout).toBe(
    [
      "5\triley\tDocs: a pipe | in the title",
      "6\triley\tStack: bottom",
      "7\tsam\tStack: middle",
      "8\triley\tStack: top",
      "9\tapp/dependabot\tBump a dependency",
      "",
    ].join("\n"),
  );
});

test("REST gives the same body as GraphQL, table and TSV", () => {
  for (const args of [[], ["--tsv"]]) {
    expect(run(args, { PROMOTED_PRS_REST: "1" }).stdout).toBe(run(args).stdout);
  }
});

test("a failed GraphQL call falls back to REST and says why", () => {
  const r = run([], { FAKE_GH_GRAPHQL_FAIL: "1" });
  expect(r.stdout).toBe(run().stdout);
  expect(r.stderr).toMatch(/over GraphQL failed.*REST/);
  expect(r.stderr).toMatch(/API rate limit already exceeded/);
});

test("a direct push is still reported, whichever path is used", () => {
  for (const extra of [{}, { PROMOTED_PRS_REST: "1" }]) {
    expect(run([], extra).stderr).toMatch(new RegExp(`UNMATCHED\\t${shas.direct.slice(0, 9)}\\tA direct push`));
  }
});
