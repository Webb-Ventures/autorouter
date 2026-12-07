# Contributing

Thanks for taking a look. Bug reports, small fixes and new harness adapters are
all welcome.

## Setup

```sh
pnpm install
pnpm test
pnpm run typecheck
pnpm run doctor                # what your machine's catalog actually looks like
```

You need Node 22 or later and [pnpm](https://pnpm.io). Tests run on Vitest, the source
runs through tsx, and `scripts/build.mjs` bundles it with esbuild into the one file that
is published. That file has to run on Node 18 with nothing else installed, so that
`npx autorouter-mcp` works everywhere — if you touch the build, check it, and run the
tests that launch the real router against it:

```sh
pnpm run build
node dist/cli.js --version
AUTOROUTER_TEST_CLI=dist/cli.js pnpm exec vitest run test/serve.test.ts test/roots.test.ts
```

The repo is a pnpm workspace. `site/` (the landing page) and `infra/pulumi` are private
packages in it with their own dependencies; `pnpm -r test` runs their tests.

**Nothing under `src/` may use a Bun global.** `Bun.spawn`, `Bun.which`,
`Bun.file` and friends work for anyone running the source under Bun, then throw
`Bun is not defined` on Node, which is what everyone else runs. Use
`src/util/fs.ts` and `src/util/proc.ts` instead, and add to them rather than
reaching for a runtime's own API. A test in `test/proc.test.ts` enforces this.

## Branches

Open pull requests against `staging`. A merge there publishes a pre-release build to npm
(`autorouter-mcp@dev`), so a change can be tried before it is released, and deploys the dev
site (`dev.autorouter.dev`, behind Cloudflare Access) when the site or its infrastructure
changed. `staging` is merged into `main` by pull request; that merge deploys
[autorouter.dev](https://autorouter.dev) when the site or its infrastructure changed, after a
reviewer approves. Releases are cut from `main` on a `release/vX.Y.Z` branch. [RELEASING.md](RELEASING.md) has the details.

## Before opening a PR

```sh
pnpm test
pnpm run typecheck
```

CI runs both on Ubuntu and macOS, plus `npm pack --dry-run` and a metadata check
that keeps `package.json`, `server.json` and `src/cli.ts`'s `VERSION` in sync.

## Things worth knowing

- **Nothing is spawned at startup.** The catalog is built once and cached to
  `~/.cache/autorouter/catalog.json`; downstream servers are cold-started on
  first call. If you add a provider, keep that property — startup cost is the
  whole reason this tool exists.
- **`AUTOROUTER_HOME` redirects every home-relative path.** Tests rely on it, so
  read paths through the config layer rather than touching `os.homedir()`
  directly, or you will write into the developer's real config during a test run.
- **`adopt` edits files people also edit by hand** (`~/.claude.json`,
  `~/.claude/settings.json`, `~/.codex/config.toml`). Every write is backed up
  verbatim to `~/.autorouter/adopted/` first and `restore` must be able to put it
  back byte for byte. A change that cannot be restored exactly is a bug. This
  matters more since auto-adopt: those same writes now happen unattended from a
  running `serve` process, so the backup is the only thing standing between a
  bug here and someone's config.
- **Auto-adopt moves servers only.** It never disables a plugin or hides a
  skill — a server entry is a relocation the user can undo, while turning off a
  plugin changes what their harness does. Keep `extras: false` on that path.
- **A running router must see config changes.** `resolveConfig` reports every
  file it read in `sources`, and the catalog fingerprints all of them, so a
  server added by any route appears without a restart. `refresh()` re-resolves
  the config and re-seeds the connection pool for the same reason; indexing a
  server the pool cannot dispatch to is the failure this prevents.
- **Refuse rather than silently degrade.** `adopt` leaves a server registered
  when the router cannot reach it, because moving it would delete a working
  capability. Prefer a `skip` line with a reason over a quiet best-effort.
- **The selector runs with no tools** (`--tools ""`, `mcp_servers={}`). That is a
  correctness property, not an optimization: a reranker that could edit files
  would be a different program.

## Adding a harness adapter

Adapters live in `src/config/adapters/`. One needs to: read the harness's server
config, write an entry for the router (`init`), move the other entries into the
router's own config with a restorable backup (`adopt`/`restore`), and report what
it found (`doctor`). `src/config/adapters/cursor.ts` is the smallest complete
example.

## Reporting a bug

`autorouter doctor --json` output is the most useful thing to attach — it shows
which servers are reachable, what the catalog contains, and where the context is
actually going. Redact any tokens before pasting.

## Security

Please do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## Licence

Contributions are accepted under the MIT licence of this project.
