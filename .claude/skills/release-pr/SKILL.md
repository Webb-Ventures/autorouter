---
name: release-pr
description: Open a new release/vX.Y.Z branch and the pull request from main into it that carries the release, in Webb-Ventures/autorouter. Use when asked to cut a release, open the release PR, release a version, or "what would the next release ship?". Takes an optional version or bump (/release-pr, /release-pr minor, /release-pr 0.4.0).
---

# Release PR: main → release/vX.Y.Z

Work merges into `main`, and `main` is what dev runs. Production moves only
when something is pushed to a `release/vX.Y.Z` branch: the release workflows
take the version from the branch name, write it into the package, publish, tag,
and deploy. This skill sets that push up as a pull request, so the release has
a diff to read and a merge button to press:

1. a new release branch, starting from the commit on `main` that the last
   release was cut from;
2. a pull request from `main` into that branch, which therefore shows exactly
   what `main` gained since the last release.

**Merging that pull request is the release.** The merge is the push that
publishes. So this skill opens the pull request and stops; it never merges it.

It releases what is on `main` and nothing else. A change still in an open pull
request is not in this release until that is merged.

## Run procedure

1. **Refresh the refs.** Tags too, because the version is counted from them:

   ```
   git fetch origin main --tags
   ```

2. **Plan the release.** This changes nothing:

   ```
   .claude/skills/release-pr/scripts/release-plan.sh [patch|minor|major|X.Y.Z]
   ```

   With no argument it is the patch after the newest release, which is what
   this repository's releases have been. Pass what the user asked for when they
   named a version or a bump. It prints `VERSION`, `BRANCH`, `LAST_TAG`, `BASE`,
   `COMMITS`, `BRANCH_EXISTS` and `OPEN_PR`.

   - Exit 3: `main` has nothing the last release lacks. Say so and stop.
   - Exit 4: that version is already released. Ask for another.
   - `OPEN_PR` set: this release is already open. Skip to step 4 and refresh
     that pull request instead of creating anything.
   - `BRANCH_EXISTS=yes` with no open pull request: the branch is there from an
     earlier attempt. Do not recreate it; look at it
     (`git log --oneline -5 origin/<BRANCH>`, and its runs with
     `gh run list -R Webb-Ventures/autorouter --branch <BRANCH>`) and tell the
     user what you found before opening a pull request into it.

3. **Create the release branch:**

   ```
   .claude/skills/release-pr/scripts/open-release-branch.sh <VERSION> <BASE>
   ```

   Use the script rather than `git push origin <sha>:refs/heads/release/…`.
   Creating a branch is a push, and a plain one would start the release
   workflows on the old code and publish it under the new version number. The
   script puts one empty `[skip ci]` commit on the branch so that no workflow
   starts, then watches for a run anyway and cancels any that appears.

   Exit 6 means a run did start and was cancelled. Stop there: open no pull
   request, give the user each run's URL, and check whether anything reached
   npm (`npm view autorouter-mcp versions --json | tail -5`).

   `--dry-run` as the first argument shows what would be pushed.

4. **Build the body.** First the table of what ships:

   ```
   BASE=<BASE> .claude/skills/release-pr/scripts/prs-between.sh > /tmp/release-table.md
   ```

   Rows are oldest merge first. `UNMATCHED` lines on stderr are commits on
   `main` with no pull request behind them: they ship too, so tell the user and
   append them under the table as short SHA and subject.

   Then find out what the merge will start, rather than assume it. The
   workflows change, and the ones that run are `main`'s, because that is what
   the release branch becomes:

   ```
   git grep -l 'release/v' origin/main -- .github/workflows
   ```

   Read each one's `on:` block and jobs for what a push to `release/v*` does
   (publish to npm and the MCP registry, tag, deploy the production site, apply
   production infrastructure).

   Write `/tmp/release-body.md`: one line saying what merging does, from what
   you just read, a blank line, and the table.

   ```markdown
   Merging this publishes **v0.3.9** to npm and the MCP registry, tags it, and deploys production. Use a merge commit.

   | PR | Title | Author |
   | --- | --- | --- |
   | [#22](https://github.com/Webb-Ventures/autorouter/pull/22) | feat: autorouter set to change a server | @riley-wv |
   ```

   Nothing else. The detail is on the linked pull requests. Do not reword or
   shorten their titles.

5. **Write the title:** `release vX.Y.Z: <summary>`, where the summary names
   what the set adds up to, from the pull request titles:
   `release v0.3.9: server updates and the login verifier fix`. Never put
   `[skip ci]` or one of its variants in it, which could end up in the merge
   commit and stop the release from running.

6. **Open it, ready for review:**

   ```
   gh pr create -R Webb-Ventures/autorouter --base release/v<VERSION> --head main \
     --title "release v<VERSION>: …" --body-file /tmp/release-body.md
   ```

   or, for a release that was already open (`OPEN_PR`):

   ```
   gh pr edit <n> -R Webb-Ventures/autorouter --title "release v<VERSION>: …" --body-file /tmp/release-body.md
   ```

   The pull request tracks `main`, so anything merged to `main` before it is
   merged joins the release. Re-run this skill to refresh the table when that
   happens.

7. **Report:** the pull request's URL, the version, the last release it is
   counted from, how many pull requests it ships, and any `UNMATCHED` commits.
   Say what merging it starts, and that it has to be a merge commit.

## What this skill leaves alone

- **The merge.** It is the release, and npm versions and tags cannot be taken
  back. The user presses it.
- **Version numbers in the code.** The publish workflow writes the version into
  `package.json`, `server.json` and `src/cli.ts` on the release branch. Do not
  bump them on `main` or in the pull request.
- **`CHANGELOG.md`.** Releases here have gone out with the changes under
  Unreleased. If the user wants a version heading, that is a change to `main`
  and goes through a pull request before this one is opened.
- **Old release branches.** They are kept: the tag points into them, and a
  failed publish is retried from them.

## After the merge

Merging pushes a merge commit to the release branch, and that push starts the
release workflows. It has to be a merge commit, not a squash. The next release
starts from the newest commit that `main` and this release's tag share; a
squash puts the changes on the release branch under a new commit, the two share
nothing newer than this release's own base, and the next release pull request
lists all of this one's changes again.

To follow it: `gh run list -R Webb-Ventures/autorouter --branch release/v<VERSION> --limit 5`.
If it fails partway, `RELEASING.md` says what each kind of failure needs; in
every case the fix is pushed to the same release branch, never a new version
for a release npm has not accepted yet.
