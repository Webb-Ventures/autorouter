# Releasing

Two branches publish, and both do it from
[`.github/workflows/publish.yml`](.github/workflows/publish.yml):

| Branch | A merge into it | npm | Site |
|---|---|---|---|
| `staging` | a feature or fix, by pull request | `X.Y.Z-dev.N`, tagged `dev` | [staging.autorouter.dev](https://staging.autorouter.dev), behind Cloudflare Access |
| `main` | a release: `staging`, by pull request | `X.Y.Z`, tagged `latest` | [autorouter.dev](https://autorouter.dev), once approved |

A release publishes to npm and the
[MCP registry](https://registry.modelcontextprotocol.io), then creates the matching `vX.Y.Z`
tag and a GitHub release. The tag is only created after both registries accept the release, so
a failed publish never tags an unpublished commit.

`latest` on npm, the MCP registry, the tags, the GitHub releases and autorouter.dev change only
from `main`. See [Pre-releases from staging](#pre-releases-from-staging) and
[What a merge to main does](#what-a-merge-to-main-does).

## One-time setup

Publishing uses **npm trusted publishing** (OIDC) and the MCP registry's
`github-oidc` login, so there is no long-lived credential in this repository at
all — no `NPM_TOKEN`, no registry PAT.

### 1. Bootstrap the npm package (once, by hand)

Trusted publishing cannot perform a package's *first* publish: npmjs.com only
exposes the Trusted Publisher setting on a package that already exists, and the
package cannot exist until something publishes it. npm tracks this in
[npm/cli#8544](https://github.com/npm/cli/issues/8544). So version 0.1.0 goes out
manually:

```sh
npm login
pnpm run build
npm publish --access public      # from a clean checkout of the tag
```

`autorouter-mcp` is unclaimed as of writing, so this also reserves the name.

### 2. Register the trusted publisher

On npmjs.com → the package → **Settings → Trusted Publisher → GitHub Actions**:

| field | value |
|---|---|
| Organization or user | `Webb-Ventures` |
| Repository | `autorouter` |
| Workflow filename | `publish.yml` |
| Environment | *(leave empty)* |
| Allowed actions | `npm publish` |

Every field is case-sensitive and matched exactly, the workflow filename is a
bare filename (no `.github/workflows/` prefix), and npm does **not** validate any
of it when you save — a typo only surfaces as a failed release. A package can
have only one trusted publisher at a time.

`package.json`'s `repository.url` must also match the GitHub repository exactly;
it is already `git+https://github.com/Webb-Ventures/autorouter.git`.

### 3. Lock out tokens

Once a tagged release has published successfully, set **Settings → Publishing
access → "Require two-factor authentication and disallow tokens"**. OIDC keeps
working; this only closes the token path. Then revoke the automation token used
for the bootstrap publish, if you made one.

### 4. MCP registry

Nothing to configure. `mcp-publisher login github-oidc` authenticates from the
repository's own GitHub identity, which is why `server.json`'s name must stay
under `io.github.Webb-Ventures/`. The registry matches this namespace
case-sensitively against the GitHub organization returned by OIDC.

### What the workflow relies on

- `permissions: id-token: write` — the OIDC token is the credential for both npm
  and the MCP registry.
- **Node 24** — trusted publishing needs >= 22.14.0.
- **npm >= 11.5.1** — the first version that can exchange an OIDC token.
  `setup-node` ships whatever npm came with that Node release, which is often
  older, so the workflow runs `npm install -g npm@latest` and then asserts the
  version. Skipping that assert is how you get an `ENEEDAUTH` or `E404` that
  points nowhere near the real cause.
- **GitHub-hosted runners only** — self-hosted runners cannot use trusted publishing.
- No `--provenance` flag and no `publishConfig.provenance`: provenance is
  generated automatically on a trusted publish from a public repo. (Setting it
  explicitly would also break a local `npm publish`, which is what step 1 needs.)

## Cutting a release

Open a pull request from `staging` into `main` and merge it with a **merge commit**. That is
the whole release. The `release-pr` skill (`.agents/skills/release-pr`) opens it, with a table
of the pull requests it ships:

```sh
gh pr create --base main --head staging --title "release v0.3.17: …"
```

Squashing it would put the release on `main` as a new commit `staging` doesn't have, and the
next release would list all of its changes again.

### The version

`publish.yml` chooses it (`.github/scripts/release-version.mjs`):

1. `package.json`'s own version, when it is ahead of the newest tag;
2. otherwise the newest tag bumped: a patch, or what the merged pull request's label
   `release:minor` or `release:major` says.

So a patch release needs nothing. For any other, set the version on `staging` first, through a
pull request (the `release-tag` skill does this, and the changelog heading with it):

```sh
node .github/scripts/set-release-version.mjs 0.4.0
```

That writes all three version-bearing files, which CI checks agree:

| file | field |
|---|---|
| `package.json` | `version` |
| `server.json` | `version` **and** `packages[0].version` |
| `src/cli.ts` | `const VERSION` |

For a version the workflow chose itself, it writes the same files in the runner's checkout
before it publishes, and commits them on the tag: `vX.Y.Z` is one `chore(release)` commit on
top of the `main` it released. `main` never gets that commit, so its `package.json` usually
shows an older version than npm does.

### Hotfixes

A pull request straight into `main` is a release too. Merge `main` back into `staging`
afterwards, or the next release brings the bug back.

## What a merge to main does

That push starts two workflows:

- **`publish.yml`**: npm (`latest`), the MCP registry, the tag and the GitHub release. It waits
  for CI to pass on the commit, and builds, *before* publishing anything, because npm versions
  and git tags are immutable once out. **It asks for no approval**: the merge is the decision.
- **`deploy.yml`**: the production Pulumi stack and the page at autorouter.dev, when the site,
  its infrastructure or the lockfile changed. It waits for a reviewer. The release pull request
  gets the stack's plan as a comment before anything is merged (`infra/pulumi/README.md`,
  "Deploying from CI").

Neither starts from `staging`, a pull request or a tag, and every job checks that it is on
`main`, so a run started by hand from another branch does nothing.

**The tests don't run again.** CI records each source tree that passes every check, and skips
its tests on a tree that already has (`.github/scripts/ci-gate.mjs`). A release holds what
`staging` held, which its pull requests tested, so the release pull request and the merge
usually test nothing. A tree nobody tested, such as a hotfix's merge or a pull request merged
after `staging` moved on, gets every test, and publishing and deploying wait for them. To run
them anyway: Actions → CI → Run workflow.

**A `main` with nothing new publishes nothing.** `publish.yml` first asks
`.github/scripts/release-gate.mjs` whether `main` holds anything the latest release doesn't.
If its commit is already part of a release, or its files are those of the latest one, the run
ends green having published nothing.

Up to v0.3.16, releases went out from `release/vX.Y.Z` branches, with `main` in the place
`staging` has now. Those branches are kept because their tags point into them; pushing to one
runs the workflows as they were on it, so don't.

## Pre-releases from staging

Changes land on `staging` by pull request. Every push to it that changes the package (a merged
pull request, usually) publishes a pre-release build to npm:

```sh
npx autorouter-mcp@dev --version       # autorouter 0.3.17-dev.57
npm install -g autorouter-mcp@dev
```

- **The version** is `<next version>-dev.<run number>`
  (`.github/scripts/prerelease-version.mjs`). The next version is the patch after the newest
  release on npm, or `package.json`'s own version when someone has set it ahead of npm for
  the coming release. The run number makes each build newer than the last, and a pre-release
  of `X.Y.Z` sorts below `X.Y.Z`, so the real release still wins.
- **The tag** is `dev`, never `latest`: `npm install autorouter-mcp` and `npx autorouter-mcp`
  keep giving the last release, and `autorouter update` never moves anyone onto a `dev` build.
- **Nothing else happens.** No commit (the version is written into the runner's checkout
  only), no git tag, no GitHub release, nothing sent to the MCP registry.
- **Only when the package changed.** A push that touches only `site/`, `infra/` or other files
  the tarball isn't built from publishes nothing; the run's summary says which it was.
- Like a release, it waits for CI to pass on the commit before publishing, and tests nothing
  itself.

It uses the same trusted publisher as a release (same workflow file, no environment), so
there is nothing more to set up on npmjs.com. That also means anyone who can push to `staging`
can publish a `dev` build, and anyone who can push to `main` a release: keep both protected
(require a pull request).

Re-running a run publishes nothing new: the version is the run's, and it is already on npm.
To take a bad build out of circulation, point the tag back at a good one
(`npm dist-tag add autorouter-mcp@<version> dev`) or deprecate it (`npm deprecate`).

The same push deploys the staging site when the site or its infrastructure changed
(`infra/pulumi/README.md`, "The staging site"). Production is not touched.

## If it fails halfway

- **Failed before `npm publish`** — nothing was published or tagged, and the version was not
  used. Re-run the failed jobs, or fix it through `staging` and release again.
- **npm succeeded, a later step failed** — on the run's page, **Re-run failed jobs**. The
  workflow sees the version is on npm, skips publishing it again when its `mcpName` and commit
  match, and goes on to the registry, the tag and the GitHub release.
- **"already on npm, published from …"** — an earlier release reached npm and never got its
  tag, and this one would take the same number for different code. Finish the earlier run
  first (above), then run this one again.
- **Registry `403 Forbidden` with a differently cased allowed namespace** — set
  `package.json#mcpName` and `server.json#name` to the exact namespace reported
  by the registry. GitHub organization casing is significant. If npm already
  accepted the version with the wrong `mcpName`, create a new release version;
  npm packages are immutable and the workflow will refuse to reuse it.
- **`ENEEDAUTH` or `E404` on `npm publish`** — almost always trusted publishing,
  not a missing token. Check, in order: the workflow filename registered on
  npmjs.com is exactly `publish.yml`; `id-token: write` is present; npm is
  >= 11.5.1 (the workflow asserts this); the runner is GitHub-hosted; and
  `repository.url` matches the repo.
- **"Package validation failed"** from the registry — the registry could not find
  `autorouter-mcp@X.Y.Z` on npm with a matching `mcpName`. The workflow already
  waits up to 5 minutes for npm to serve the new version; if it still fails,
  check `mcpName` in the published tarball (`npm view autorouter-mcp@X.Y.Z`).

## Verifying

```sh
npx autorouter-mcp@latest --version
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.Webb-Ventures/autorouter" | jq
```
