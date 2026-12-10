---
name: promote-pr
description: Open (or refresh) the pull request that promotes everything on staging to main in Webb-Ventures/autorouter, without releasing anything. Use when asked to promote staging, move staging to main, open the promotion PR, or "what's on staging that main doesn't have?". Not for publishing a version: that is release-pr.
---

# Promote PR: staging → main

Changes land on `staging` first. `main` is what releases are cut from, and it
gets those changes one way: a pull request from `staging`, merged with a
**merge commit**. This skill opens that pull request and lists what it carries.

Promoting is not releasing. Nothing is published by this skill or by merging
its pull request: no version is chosen, no `release/v*` branch is created and
no tag is made. A release is a separate, later decision (`/release-pr`). Keep
the two apart even when asked for both in one breath: open this pull request,
say it has to merge first, and stop.

The description is a table of the pull requests being promoted and who wrote
them. The detail lives on each linked pull request, and a promotion that
restates it goes stale the moment one more thing merges into staging. No
summary section, no checklist.

## Run procedure

1. **Refresh the refs.** The promotion set is a difference between two remote
   branches, and a stale local copy gives the wrong table without any error:

   ```
   git fetch origin main staging
   ```

2. **Build the body:**

   ```
   .claude/skills/promote-pr/scripts/prs-between.sh > /tmp/promote-body.md
   ```

   Rows are oldest merge first. Exit 3 means staging has nothing main lacks:
   stop and say there is nothing to promote. Do not open an empty pull request.

   `UNMATCHED` lines on stderr are commits pushed straight to staging with no
   pull request behind them. They are promoted too, so tell the user and append
   them under the table as short SHA and subject.

3. **See whether main has moved on its own:**

   ```
   git log --no-merges --oneline origin/staging..origin/main
   ```

   After a promotion, main is ahead of staging only by the promotion's merge
   commit, which this ignores. Anything listed is a change made on main that
   staging never got (a hotfix, or work merged before staging existed). The
   promotion still works, so carry on, but report those commits: staging is
   testing without them until main is merged back into it, and that back-merge
   is the user's to ask for.

4. **Look for an open promotion** before creating a second one. The two
   branches are fixed, so there can only be one:

   ```
   gh pr list -R Webb-Ventures/autorouter --base main --head staging --state open \
     --json number,title,url
   ```

   If one is open, edit it instead:

   ```
   gh pr edit <n> -R Webb-Ventures/autorouter --title "promote: …" --body-file /tmp/promote-body.md
   ```

5. **Write the title:** `promote: <summary>`, lower case after the prefix, no
   trailing period. Name what the set adds up to, from the pull request titles:
   `promote: server updates and the login verifier fix`. Not a list of numbers,
   and not `promote: various changes`.

6. **Open it, ready for review:**

   ```
   gh pr create -R Webb-Ventures/autorouter --base main --head staging \
     --title "promote: …" --body-file /tmp/promote-body.md
   ```

   `--body-file`, because a table does not survive shell quoting. Not a draft
   unless the user asks: `main` is protected and the pull request is where the
   review happens.

7. **Check what merging will start.** "Without a release" is a claim about the
   workflows, and they change, so read them rather than assume. The ones that
   run are the versions on staging, because that is what main becomes:

   ```
   git grep -n -A6 '^on:' origin/staging -- .github/workflows
   ```

   For each workflow that runs on a push to `main`, see what its jobs do. Tests
   and previews are expected. If one publishes a package, deploys the site or
   applies infrastructure on that push, say so plainly in the report, with the
   workflow's file name: the user asked for a promotion that ships nothing and
   should hear about it before merging, not after.

8. **Report:** the pull request's URL, how many pull requests it promotes, any
   `UNMATCHED` commits, anything from steps 3 and 7. Do not merge it.

## Merging

Merging is the user's call. When they do it, it should be a merge commit, not
a squash: a squash puts the same changes on main under a new commit, so staging
and main no longer share history and every later promotion lists these pull
requests again. Leave `staging` in place afterwards; it is long-lived, and
`gh pr merge --delete-branch` would remove it.
