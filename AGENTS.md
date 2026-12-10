---
description: pnpm and Node. Vitest for tests, esbuild for the CLI bundle. No Bun.
globs: "*.ts, *.tsx, *.html, *.css, *.js, *.jsx, package.json"
alwaysApply: false
---

pnpm is the package manager, Node the runtime. Bun is not used anywhere in this repo.

The repo is a pnpm workspace (`pnpm-workspace.yaml`) with one lockfile, `pnpm-lock.yaml`:

- the root package is the published CLI, `autorouter-mcp` (`src/`, `test/`)
- `site/` is the landing page (Next.js, served by a Cloudflare Worker), private
- `infra/pulumi` is the Cloudflare account as code, private

## Commands

- `pnpm install` to install. Never `npm install`, `yarn` or `bun install`.
- `pnpm run <script>`, or `pnpm --filter <package> run <script>` for `@autorouter/site` and `@autorouter/infra`
- `pnpm dlx <package> <command>` instead of `npx` or `bunx`
- `pnpm test` runs the CLI's tests; `pnpm -r test` runs the site's and the infrastructure's
- `pnpm run typecheck`, and `pnpm run build` to bundle the CLI into `dist/cli.js`
- `pnpm exec tsx <file.ts>` to run a TypeScript file

## Testing

Vitest, in every package.

```ts#index.test.ts
import { test, expect } from "vitest";

test("hello world", () => {
  expect(1).toBe(1);
});
```

Tests that need a child process launch it through `test/support.ts` (Node with tsx's loader).

## The published package

The root `package.json` is the published CLI's, and `scripts/build.mjs` (esbuild) bundles
`src/cli.ts` with its dependencies into the one file that ships.

- Add a dependency to the package that uses it: `pnpm add <name> --filter <package>`. Nothing `site/` or `infra/pulumi` needs may go in the root `package.json`; CI fails if it does (`.github/scripts/check-package-contents.mjs`).
- `src/` runs on Node 18 and later. Use Node's own modules (`node:fs`, `node:child_process`) through `src/util/fs.ts` and `src/util/proc.ts`; no `Bun.*` globals.
- After changing the build, run the tests against the bundle: `AUTOROUTER_TEST_CLI=dist/cli.js pnpm exec vitest run test/serve.test.ts test/roots.test.ts`.

## The site

`site/` is a Next.js app exported as static files (`output: "export"`); `site/worker` serves
them. Use `pnpm --filter @autorouter/site dev`, `build`, `preview` and `test`. Its script for
shipping is `pnpm --filter @autorouter/site run deploy` (`pnpm deploy` is a different, built-in command).
