#!/usr/bin/env node
// Bundles the CLI and everything it imports into one file, dist/cli.js, that runs on
// Node 18 and later with nothing else installed. That file is what npm publishes.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  // Some dependencies are CommonJS and call require() for Node's own modules. An ES
  // module has no require, so the bundle makes one. (src/cli.ts's `#!` line stays first.)
  banner: {
    js: 'import { createRequire as __autorouterCreateRequire } from "node:module";\nconst require = __autorouterCreateRequire(import.meta.url);',
  },
  legalComments: "none",
  logLevel: "info",
});

// The relay (relay/, Go): what a harness runs per session in place of a whole
// `serve`, handing the session to one shared daemon. One static build per
// platform goes into dist/relay/<platform>-<arch>/, named as Node names them,
// and `autorouter init` installs the one for the machine it runs on. Windows
// has none and keeps `serve`.
//
// Without Go on PATH (or $GO) the CLI is still built and the relay skipped,
// with a warning; init then registers `serve`. A publish sets
// AUTOROUTER_REQUIRE_RELAY so a package never ships without it.
const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const go = process.env.GO || "go";
let haveGo = true;
try {
  execFileSync(go, ["version"], { stdio: "ignore" });
} catch {
  haveGo = false;
}
if (!haveGo) {
  const message = `relay not built: no Go toolchain (${go}); \`autorouter init\` will register \`serve\` instead`;
  if (process.env.AUTOROUTER_REQUIRE_RELAY) {
    console.error(`error: ${message}`);
    process.exit(1);
  }
  console.warn(`warning: ${message}`);
} else {
  rmSync(`${root}dist/relay`, { recursive: true, force: true });
  const targets = [
    ["linux", "x64", "linux", "amd64"],
    ["linux", "arm64", "linux", "arm64"],
    ["darwin", "x64", "darwin", "amd64"],
    ["darwin", "arm64", "darwin", "arm64"],
  ];
  for (const [platform, arch, goos, goarch] of targets) {
    const outDir = `${root}dist/relay/${platform}-${arch}`;
    mkdirSync(outDir, { recursive: true });
    execFileSync(
      go,
      ["build", "-trimpath", "-ldflags", `-s -w -X main.version=${pkg.version}`, "-o", `${outDir}/autorouter-relay`, "."],
      { cwd: `${root}relay`, stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch } },
    );
  }
  console.log(`relay: ${targets.length} platforms in dist/relay`);
}
