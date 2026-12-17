import { chmod, copyFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDir, exists, readText, writeText } from "./fs.ts";
import { homeDir } from "./paths.ts";
import { run } from "./proc.ts";

/**
 * The relay: a few MB of Go (relay/) that a harness runs as autorouter's MCP
 * server in place of a whole `serve`, and that hands the session to the one
 * shared daemon (src/daemon).
 *
 * The npm package carries a build per platform under dist/relay/. It is
 * copied to ~/.autorouter/bin, a path that survives a Node upgrade or a
 * reinstall moving the package, with relay.json beside it saying how to run
 * this CLI. The relay reads that to start the daemon, or `serve` when it
 * cannot use one.
 */

export const RELAY_NAME = "autorouter-relay";

/** Where the relay a harness runs is installed. */
export function relayDir(): string {
  return join(homeDir(), ".autorouter", "bin");
}

/** The directory a daemon's sockets go in: beside bin/, as the relay computes it. */
export function relayRunDir(): string {
  return join(homeDir(), ".autorouter", "run");
}

/** "linux-x64" and the like, as the build names its folders; null where there is no relay. */
export function relayPlatform(): string | null {
  if (process.platform !== "linux" && process.platform !== "darwin") return null;
  if (process.arch !== "x64" && process.arch !== "arm64") return null;
  return `${process.platform}-${process.arch}`;
}

/** The relay build shipped with this copy of the CLI, if there is one for this platform. */
export async function packagedRelay(): Promise<string | null> {
  const platform = relayPlatform();
  if (!platform) return null;
  const here = dirname(fileURLToPath(import.meta.url));
  // The bundle is dist/cli.js; from source this file is src/util/relay.ts.
  for (const dist of [here, join(here, "..", "..", "dist")]) {
    const candidate = join(dist, "relay", platform, RELAY_NAME);
    if (await exists(candidate)) return candidate;
  }
  return null;
}

/** How the relay runs this CLI: this Node, and this script (with tsx's loader from source). */
export function cliLaunch(): { node: string; args: string[] } {
  const script = process.argv[1] ?? "";
  const fromSource = script.endsWith(".ts");
  return { node: process.execPath, args: [...(fromSource ? process.execArgv : []), script] };
}

/**
 * Copies the packaged relay to ~/.autorouter/bin and records how to run this
 * CLI. Returns the installed relay, or null when this platform has none.
 * Replaces the file by rename, so a relay already running is not disturbed.
 */
export async function installRelay(version: string): Promise<string | null> {
  const source = await packagedRelay();
  if (!source) return null;
  const dir = relayDir();
  await ensureDir(dir);
  const target = join(dir, RELAY_NAME);
  await copyRelay(source, target);

  const config = JSON.stringify({ ...cliLaunch(), version }, null, 2) + "\n";
  const configPath = join(dir, "relay.json");
  if ((await readText(configPath)) !== config) await writeText(configPath, config);
  return target;
}

async function copyRelay(source: string, target: string): Promise<void> {
  const staging = `${target}.${process.pid}.tmp`;
  await copyFile(source, staging);
  await chmod(staging, 0o755);
  await rename(staging, target);
}

/**
 * Replaces an installed relay from another release with this one's. Leaves
 * relay.json alone: what it says is how the relay finds its daemon, and only
 * `init` decides that. A relay reporting "dev" was built by hand and put there
 * on purpose, so it stays.
 */
export async function refreshRelay(version: string): Promise<void> {
  const source = await packagedRelay();
  const target = join(relayDir(), RELAY_NAME);
  if (!source || !(await exists(target))) return;
  const installed = (await run(target, ["--version"], { timeoutMs: 5000 })).stdout.trim();
  if (installed === "dev" || installed === version) return;
  await copyRelay(source, target);
}
