---
name: release-tag
description: Set the version and changelog entry of the next autorouter release, or find out why a release didn't publish or tag and finish it, in Webb-Ventures/autorouter. Use when asked for a minor or major release, a named version, a changelog heading, to tag a release, or "why didn't the release run?". Run release-pr to open the staging to main pull request itself.
---

# Release tag: version, changelog, and a release that stopped

Normally nobody tags by hand. `publish.yml` runs on every push to `main`: it chooses the
version, publishes it to npm and the MCP registry, and only then pushes the tag `vX.Y.Z` and
the GitHub release. The version is:

- `package.json`'s own, when it is ahead of the newest tag;
- otherwise the newest tag bumped: a patch, or what the merged release PR's `release:minor`
  or `release:major` label says.

So this skill is for a minor or major release, for a changelog heading, and for a run that
failed or didn't happen.

## Set the next version

1. **See what is released and what is coming:**

   ```bash
   git fetch origin main staging --tags
   git tag --list 'v*' --sort=-v:refname | head -3
   git show origin/staging:package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version'
   gh pr list -R Webb-Ventures/autorouter --base main --head staging --state open
   ```

2. **Pick the version** with the user unless they named it. New commands or config are a
   minor bump, fixes only a patch. Never at or below the newest tag: it would be ignored.

3. **Set it on `staging`, through a pull request**, from a branch cut from `origin/staging`:

   ```bash
   node .github/scripts/set-release-version.mjs <version>
   node .github/scripts/check-release-metadata.mjs v<version>
   ```

   That writes `package.json`, `server.json` and `src/cli.ts`, which CI checks agree. From
   then on staging's builds are `<version>-dev.N`, and the release goes out as `<version>`.

   When the release PR is already open and only the size of the bump is in question, a label
   on it does the same with no commit: `gh pr edit <n> --add-label release:minor`. If the
   label doesn't exist yet, ask before making it.

4. **Add the changelog heading** in the same pull request: move what is under `## [Unreleased]`
   in `CHANGELOG.md` to `## [<version>] - <today>`, and leave an empty `## [Unreleased]` above.

5. Open it into `staging` in the house style (pr-message-style), then use **release-pr**.
   Do not merge either. Merging the release PR publishes; that is the user's call.

## A release that didn't finish

```bash
gh run list -R Webb-Ventures/autorouter --workflow publish.yml --branch main --limit 3
npm view autorouter-mcp dist-tags
git ls-remote --tags origin 'v*' | tail -3
```

- **Failed before "Publish to npm".** Nothing was published. Fix it through `staging` and
  release again; the version was not used.
- **npm has the version, a later step failed.** Re-run the failed jobs of that same run
  (`gh run rerun <id> --failed`): it skips what npm already has. Ask the user first, since it
  publishes to the registry and tags. Do not merge another release before it is finished: that
  run would stop with "already on npm, published from …", by design.
- **"Nothing to release".** `main` holds nothing the newest tag doesn't. The run is green.
- **No run at all.** Look for `[skip ci]` in the merge commit, then ask the user before
  starting one: `gh workflow run publish.yml -R Webb-Ventures/autorouter --ref main`.
- **The site didn't change.** `deploy.yml` runs only when the site, its infrastructure or the
  lockfile changed, and waits for a reviewer: look at its newest run before anything else.

`RELEASING.md`, "If it fails halfway", has the npm and registry errors by name.

## Never

- Push a `v*` tag by hand. Tags here can't be moved or deleted, and a tag without its npm
  version makes the next release skip that number.
- Run `npm publish` from a machine. Releases carry provenance from the workflow.
- Approve a deployment for the user.

## Report back

The version, the PR or run URL, what npm's `latest` and the newest tag say now, and what is
still waiting on the user.
