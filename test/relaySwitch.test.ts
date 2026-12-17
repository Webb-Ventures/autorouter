import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { runsServe, switchEntries } from "../src/cli/relay.ts";
import { CLI, node } from "./support.ts";

const RELAY = { command: "/home/u/.autorouter/bin/autorouter-relay", args: [] as string[] };
const SERVE = { command: "/usr/bin/node", args: ["/opt/autorouter-mcp/dist/cli.js", "serve"] };

let dir: string;
let prevHome: string | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ar-relay-switch-"));
  prevHome = process.env.AUTOROUTER_HOME;
  process.env.AUTOROUTER_HOME = dir; // backups land in the sandbox
});
afterEach(async () => {
  if (prevHome === undefined) delete process.env.AUTOROUTER_HOME;
  else process.env.AUTOROUTER_HOME = prevHome;
  await rm(dir, { recursive: true, force: true });
});

describe("which entries run serve", () => {
  test.each([
    [{ command: "/usr/bin/node", args: ["/x/bin/autorouter", "serve"] }, true],
    [{ command: "/home/u/.fleet/bin/autorouter", args: ["serve"] }, true],
    [{ command: "npx", args: ["-y", "autorouter-mcp", "serve"] }, true],
    [{ command: "/usr/bin/node", args: ["/x/bin/autorouter", "daemon"] }, false],
    [{ command: "npx", args: ["-y", "other-mcp", "serve"] }, false],
    [{ url: "https://example.com/mcp" }, false],
    [RELAY, false],
  ])("%j → %s", (entry, expected) => {
    expect(runsServe(entry)).toBe(expected);
  });
});

describe("switchEntries", () => {
  test("switches a JSON entry to the relay and back, keeping its env and every other server", async () => {
    const path = join(dir, ".claude.json");
    const original = {
      numStartups: 3,
      mcpServers: {
        autorouter: { type: "stdio", ...SERVE, env: { AUTOROUTER_SELECTOR_MODEL: "haiku" } },
        other: { command: "uvx", args: ["semble"] },
      },
      projects: { "/repo": { mcpServers: { autorouter: { command: "/x/.fleet/bin/autorouter", args: ["serve"] } } } },
    };
    await writeFile(path, `${JSON.stringify(original, null, 2)}\n`);

    const files = [{ path, format: "json" as const }];
    const dry = await switchEntries({ to: "relay", target: RELAY, dryRun: true, files });
    expect(dry.switched.map((s) => s.name)).toEqual(["autorouter", "autorouter"]);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(original);

    await switchEntries({ to: "relay", target: RELAY, files });
    const after = JSON.parse(await readFile(path, "utf8"));
    expect(after.mcpServers.autorouter).toEqual({ type: "stdio", ...RELAY, env: { AUTOROUTER_SELECTOR_MODEL: "haiku" } });
    expect(after.projects["/repo"].mcpServers.autorouter).toEqual(RELAY);
    expect(after.mcpServers.other).toEqual(original.mcpServers.other);
    expect(after.numStartups).toBe(3);
    expect(await readdir(join(dir, ".autorouter", "relay-backups"))).toHaveLength(1);

    // A second run has nothing to do.
    expect((await switchEntries({ to: "relay", target: RELAY, files })).switched).toEqual([]);

    await switchEntries({ to: "serve", target: SERVE, files });
    const back = JSON.parse(await readFile(path, "utf8"));
    expect(back.mcpServers.autorouter).toEqual({ type: "stdio", ...SERVE, env: { AUTOROUTER_SELECTOR_MODEL: "haiku" } });
  });

  test("edits Codex's config.toml in place, keeping comments and other fields", async () => {
    const path = join(dir, "config.toml");
    const text = [
      'model = "gpt-5"',
      "",
      "# the router",
      "[mcp_servers.autorouter]",
      'command = "/home/u/.fleet/bin/autorouter"',
      'args = [ "serve" ]  # one per session',
      "startup_timeout_sec = 60",
      "",
      "[mcp_servers.autorouter.env]",
      'AUTOROUTER_SELECTOR_MODEL = "gpt-5-mini"',
      "",
      "[mcp_servers.semble]",
      'command = "uvx"',
      'args = ["semble"]',
      "",
    ].join("\n");
    await writeFile(path, text);
    const { switched, notes } = await switchEntries({ to: "relay", target: RELAY, files: [{ path, format: "toml" }] });
    expect(notes).toEqual([]);
    expect(switched).toHaveLength(1);
    const next = await readFile(path, "utf8");
    expect(next).toContain("# the router");
    expect(next).toContain(`command = "${RELAY.command}"\nargs = []\nstartup_timeout_sec = 60`);
    const parsed: any = parseToml(next);
    expect(parsed.mcp_servers.autorouter.env).toEqual({ AUTOROUTER_SELECTOR_MODEL: "gpt-5-mini" });
    expect(parsed.mcp_servers.semble).toEqual({ command: "uvx", args: ["semble"] });
  });

  test("leaves a JSON file with comments alone and says so", async () => {
    const path = join(dir, "mcp.json");
    const text = '{\n  // mine\n  "servers": { "autorouter": { "command": "autorouter", "args": ["serve"] } }\n}\n';
    await writeFile(path, text);
    const { switched, notes } = await switchEntries({ to: "relay", target: RELAY, files: [{ path, format: "json" }] });
    expect(switched).toEqual([]);
    expect(notes[0]).toContain("change the autorouter entry by hand");
    expect(await readFile(path, "utf8")).toBe(text);
  });
});

test.skipIf(process.platform === "win32")("autorouter relay --dry-run lists the entries and changes nothing", async () => {
  const home = join(dir, "home");
  await mkdir(home, { recursive: true });
  const claudeJson = join(home, ".claude.json");
  const text = `${JSON.stringify({ mcpServers: { autorouter: SERVE } }, null, 2)}\n`;
  await writeFile(claudeJson, text);
  const cli = node(CLI, "relay", "--dry-run");
  const { stdout } = await promisify(execFile)(cli.command, cli.args, {
    env: { ...process.env, HOME: home, AUTOROUTER_HOME: home, CLAUDE_CONFIG_DIR: "" },
  });
  expect(stdout).toContain("Would switch 1 entry to the relay");
  expect(stdout).toContain(claudeJson);
  expect(await readFile(claudeJson, "utf8")).toBe(text);
});
