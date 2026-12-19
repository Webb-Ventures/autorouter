import { describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { childEnv, envIdentity, installSessionEnv, sessionEnvFrom, withSessionEnv } from "../src/util/env.ts";
import { run } from "../src/util/proc.ts";

describe("a daemon session's environment", () => {
  installSessionEnv();

  test("process.env shows the session's values, and its unset ones as unset", () => {
    process.env.CODEX_HOME = "/daemon/codex";
    try {
      withSessionEnv({ CLAUDE_CONFIG_DIR: "/home/u/.claude-bts", AUTOROUTER_SELECTOR_MODEL: "haiku" }, () => {
        expect(process.env.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-bts");
        expect(process.env.AUTOROUTER_SELECTOR_MODEL).toBe("haiku");
        expect(process.env.CODEX_HOME).toBeUndefined();
        expect("CODEX_HOME" in process.env).toBe(false);
        // The daemon's own variables are untouched.
        expect(process.env.PATH).toBeTruthy();
        expect({ ...process.env }.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-bts");
      });
      expect(process.env.CODEX_HOME).toBe("/daemon/codex");
      expect(process.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    } finally {
      delete process.env.CODEX_HOME;
    }
  });

  const printConfigDir = ["-e", "process.stdout.write(process.env.CLAUDE_CONFIG_DIR ?? '')"];

  test("a child process started in a session inherits the session's values", async () => {
    // run() with no env of its own: the case Node 24.24 started answering with
    // the daemon's original environment.
    const seen = await withSessionEnv({ CLAUDE_CONFIG_DIR: "/x" }, () => run(process.execPath, printConfigDir));
    expect(seen.stdout).toBe("/x");
  });

  test("childEnv() carries the session's values to any spawn", () => {
    const seen = withSessionEnv({ CLAUDE_CONFIG_DIR: "/z" }, () =>
      execFileSync(process.execPath, printConfigDir, { encoding: "utf8", env: childEnv() }),
    );
    expect(seen).toBe("/z");
  });

  test("the state follows async work the session starts", async () => {
    const seen = await withSessionEnv({ CLAUDE_CONFIG_DIR: "/y" }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      return [process.env.CLAUDE_CONFIG_DIR, envIdentity()];
    });
    expect(seen[0]).toBe("/y");
    expect(seen[1]).not.toBe("");
    expect(envIdentity()).toBe("");
  });

  test("only session variables are taken from a hello", () => {
    expect(
      sessionEnvFrom({ CLAUDE_CONFIG_DIR: "/c", AUTOROUTER_HOME: "/elsewhere", PATH: "/evil", AUTOROUTER_DYNAMIC: 1 }),
    ).toEqual({ CLAUDE_CONFIG_DIR: "/c" });
  });
});
