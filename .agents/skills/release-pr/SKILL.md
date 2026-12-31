---
name: release-pr
description: Open (or refresh) the release pull request that promotes staging to main in Webb-Ventures/autorouter. Use when asked to cut a release, ship staging to production, open the release PR, or "what's waiting to go to prod?".
---

# Release PR: staging → main

`main` is production. Merging to it publishes `autorouter-mcp` to npm as `latest` and to the
MCP registry, tags the version, and deploys autorouter.dev. Feature PRs land on `staging`;
this skill opens the PR that promotes `staging` to `main`. That PR is merged with a **merge
commit**, so each promoted PR keeps its own commit on `main`.

**Merging that pull request is the release.** npm versions and tags cannot be taken back, so
this skill opens the pull request and stops; it never merges it.

The description is deliberately thin: a table of the PRs being promoted and who wrote them,
plus what has to happen around the merge. The detail already lives on each linked PR. A
release PR that restates it goes stale as soon as someone merges one more thing into staging.
Do not add a summary section, a risk section, or checklists.

## Run procedure

1. **Refresh the refs.** The promotion set is a diff between two remote branches, so a stale
   local copy produces the wrong table without any warning. Tags too, because the version is
   counted from them:

   ```bash
   git fetch origin main staging --tags
   ```

2. **Build the body.** The script writes the finished table. Send it straight to a file
   rather than retyping it:

   ```bash
   .agents/skills/release-pr/scripts/promoted-prs.sh > /tmp/release-body.md
   ```

   Rows are oldest merge first. It exits 3 when staging and main are level. On exit 3, stop
   and tell the user there is nothing to release, and don't open an empty PR. (`--tsv` gives
   the same rows unformatted, if you need to count or group them.)

   `UNMATCHED` lines on stderr are commits pushed straight to staging with no PR behind them.
   The script already attributes merge-commit merges to their PR, resolves stacked PRs (whose
   base is the branch below them, not staging), and ignores back-merges of main. So an
   UNMATCHED line is a real orphan, and it still ships. Mention each one to the user, and add
   them under the table as bare SHAs and subjects.

3. **Work out the version it will ship.** `publish.yml` chooses it at the merge, with the
   same script:

   ```bash
   git show origin/staging:package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version'
   node .github/scripts/release-version.mjs --bump patch --current <that version>
   ```

   It is the patch after the newest tag, unless `package.json` on staging was set ahead of it
   or this pull request carries the label `release:minor` or `release:major` (then pass
   `--bump minor` or `major`). If the user asked for a particular version, that is the
   release-tag skill's job, before this one.

4. **Check what the release needs around the merge.** Read the promoted PRs and the range's
   diff, then add a short `## Before merging` list under the table for anything a person must
   do first. Leave the section out when there is nothing. Look for:

   - `infra/pulumi/` changes (`git diff --stat origin/main...origin/staging -- infra/pulumi`).
     The pull request gets production's plan as a comment, so read it. No changes is a normal,
     good result.
   - New or renamed secrets in the `production` or `infra-production-*` environments.
   - A changed default or a removed flag in the CLI that the changelog doesn't mention.

5. **Check for an existing release PR** before creating a second one:

   ```bash
   gh pr list -R Webb-Ventures/autorouter --base main --head staging --state open \
     --json number,title,url,labels
   ```

   If one is open, this run **edits** it instead of creating a new one:

   ```bash
   gh pr edit <n> -R Webb-Ventures/autorouter --title "…" --body-file /tmp/release-body.md
   ```

6. **Write the title:** `release vX.Y.Z: <theme>`, naming what the set adds up to in a few
   words: `release v0.3.17: plugin marketplaces`. Two unrelated threads get an "and". Never
   just list PR numbers, and never write `various changes`. Never put `[skip ci]` or one of
   its variants in it: it could end up in the merge commit and stop the release from running.

7. **Leave the table alone.** Do not reword or truncate the titles, and do not add prose
   around it beyond the optional `## Before merging` list and the UNMATCHED commits:

   ```markdown
   | PR | Title | Author |
   | --- | --- | --- |
   | [#44](https://github.com/Webb-Ventures/autorouter/pull/44) | fix: every "How a call goes" step has a filled marker | @riley-wv |
   ```

8. **Open it, ready for review:**

   ```bash
   gh pr create -R Webb-Ventures/autorouter --base main --head staging \
     --title "release vX.Y.Z: …" --body-file /tmp/release-body.md
   ```

   Use `--body-file`, not `--body`: a multi-line table survives shell quoting that way. Not a
   draft, unless the user asks. No labels, unless the user asked for a minor or major release.

   The pull request tracks `staging`, so anything merged to `staging` before it is merged
   joins the release. Re-run this skill to refresh the table when that happens.

9. **Report back:** the PR URL, the version, the number of PRs promoted, anything under
   **Before merging**, any UNMATCHED direct pushes, and that it has to be a merge commit.

## What happens on merge

Merging pushes `main`, which starts two workflows:

1. `publish.yml` publishes the version to npm (`latest`) and the MCP registry, pushes the tag
   and cuts the GitHub release. **Nothing waits for an approval here**: the merge was it.
2. `deploy.yml`, when the site, its infrastructure or the lockfile changed: production's
   Pulumi stack, if its plan changes anything, and then the page at autorouter.dev. Each
   waits for a reviewer on the run's page. Never approve one on the user's behalf.

`main` gets no version commit; the tag carries it. Do not bump versions in the pull request.

Use a merge commit, not a squash. Squashing puts the whole release on `main` as one new
commit that `staging` doesn't have, so the next release lists all of this one's PRs again.

To follow it: `gh run list -R Webb-Ventures/autorouter --branch main --limit 5`. If it fails
partway, use the release-tag skill.
