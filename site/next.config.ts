import { join } from "node:path";
import type { NextConfig } from "next";

// The page is exported as static files (out/), which the Worker in worker/ serves.
// Nothing renders on a server, so there is no Next.js runtime to deploy.
const config: NextConfig = {
  output: "export",
  reactStrictMode: true,
  // The site is a package in the repo's pnpm workspace, and its dependencies are installed
  // at the workspace root, so that is the root Turbopack has to see.
  turbopack: { root: join(import.meta.dirname, "..") },
};

export default config;
