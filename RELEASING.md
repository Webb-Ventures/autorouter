# Releasing

Publishing is driven entirely by a release branch. Pushing `release/vX.Y.Z` runs
[`.github/workflows/publish.yml`](.github/workflows/publish.yml), which publishes
the branch version into `package.json` and the matching release metadata, commits
that update to the branch, publishes to npm and the
[MCP registry](https://registry.modelcontextprotocol.io), creates the matching
`vX.Y.Z` tag, and cuts a GitHub release. The tag is only created after both
registries accept the release, so a failed publish never tags an unpublished
commit.

Nothing is released from `main`. Merging to `main` publishes a pre-release build to npm
under the `dev` tag and deploys the dev site, and that is all: `latest` on npm, the MCP
registry, the tag, the GitHub release and [autorouter.dev](https://autorouter.dev) change only
when `main` is merged into a release branch. See [Pre-releases from main](#pre-releases-from-main)
and [What a release branch does](#what-a-release-branch-does).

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

The version comes from the release branch name. The workflow writes it to all
three version-bearing files and commits the result before publishing:

| file | field |
|---|---|
| `package.json` | `version` |
| `server.json` | `version` **and** `packages[0].version` |
| `src/cli.ts` | `const VERSION` |

```sh
VERSION=0.2.0

# 1. move the Unreleased section of CHANGELOG.md under a new heading

# 2. check locally
pnpm test && pnpm run typecheck && pnpm run build

# 3. commit, create the release branch, and push it
git commit -am "Release v$VERSION"
git switch -c "release/v$VERSION"
git push -u origin "release/v$VERSION"
```

The workflow derives the version from the branch name, synchronizes the three
version declarations, and pushes a `chore(release)` commit when they changed. It
then checks the result and runs the tests and build *before* publishing anything,
because npm versions and git tags are immutable once out.

Any later push to the same release branch starts the workflow again. Once its tag
exists, it must still point to that branch's commit; the workflow refuses to move
an existing release tag.

## What a release branch does

The push that releases is `main` arriving on `release/vX.Y.Z`: either the branch pushed from
`main`'s head as above, or a pull request from `main` into a release branch that already
exists, merged. The pull request is the better of the two when the site's infrastructure
changed, because it gets the production stack's plan as a comment before anything is merged
(`infra/pulumi/README.md`, "Deploying from CI").

That push starts two workflows:

- **`publish.yml`**: npm (`latest`), the MCP registry, the tag and the GitHub release.
- **`deploy.yml`**: the production Pulumi stack and the page at autorouter.dev, when the site,
  its infrastructure or the lockfile changed. It waits for a reviewer.

Neither starts from `main`, a pull request or a tag, and every job of `deploy.yml` checks that
it is on a release branch, so a run started by hand from another branch does nothing.

**A release branch with nothing new releases nothing.** Both workflows first ask
`.github/scripts/release-gate.mjs` whether the branch holds anything the latest release
doesn't. It doesn't when its commit is already part of an earlier release, or when its files
are those of the latest one: a branch made by hand at an old commit, or one opened at the
last release with `main` not merged in yet. The run then ends green, having published and
deployed nothing, so old code can't go out as a new version.

A release branch can be opened without starting anything by giving its first commit a message
containing `[skip ci]`; merging `main` into it is then the first push that runs.

The `chore(release)` version commit is pushed by `publish.yml` with the workflow's own token,
and GitHub starts no workflow for a push made with that token. So it neither publishes again
nor deploys the site a second time.

## Pre-releases from main

Changes land on `main` by pull request. Every push to it that changes the package (a merged pull
request, usually) runs the same `publish.yml` and publishes a pre-release build to npm:

```sh
npx autorouter-mcp@dev --version       # autorouter 0.3.9-dev.57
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
- It runs the same typecheck, tests, build and built-CLI tests as a release before publishing.

It uses the same trusted publisher as a release (same workflow file, no environment), so
there is nothing more to set up on npmjs.com. That also means anyone who can push to `main`
can publish a `dev` build: keep the branch protected (require a pull request).

Re-running a run publishes nothing new: the version is the run's, and it is already on npm.
To take a bad build out of circulation, point the tag back at a good one
(`npm dist-tag add autorouter-mcp@<version> dev`) or deprecate it (`npm deprecate`).

The same push deploys the dev site, `dev.autorouter.dev`, when the site or its infrastructure
changed (`infra/pulumi/README.md`, "The dev site"). Production is not touched.

## If it fails halfway

- **Failed before `npm publish`** — fix the release branch and push it again.
  Nothing was published or tagged.
- **npm succeeded, the registry step failed** — do not bump the npm version. Fix
  the release branch and push again, or run **Actions → Publish → Run workflow**
  with the same tag. The workflow detects the existing npm version and skips
  publishing it again when its `mcpName` matches; `mcp-publisher` can then retry
  the registry release.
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
