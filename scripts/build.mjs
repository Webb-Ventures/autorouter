#!/usr/bin/env node
// Bundles the CLI and everything it imports into one file, dist/cli.js, that runs on
// Node 18 and later with nothing else installed. That file is what npm publishes.
import { build } from "esbuild";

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
