import { test, expect, describe } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { run, which } from "../src/util/proc.ts";

describe("which", () => {
  test("resolves a command on PATH to its full path", () => {
    expect(which("sh")).toMatch(/\/sh$/);
  });

  test("returns null for a command that is not installed", () => {
    expect(which("definitely-not-a-real-binary-xyz")).toBeNull();
  });

  test("accepts an explicit path, since cliCommand may be one", () => {
    expect(which("/bin/sh")).toBe("/bin/sh");
  });

  test("rejects a path that exists but is not executable", async () => {
    expect(which("/etc/hosts")).toBeNull();
  });
});

describe("run", () => {
  test("passes input on stdin and captures stdout", async () => {
    const res = await run("cat", [], { input: "candidate list" });
    expect(res.stdout).toBe("candidate list");
    expect(res.code).toBe(0);
  });

  test("reports a non-zero exit with its stderr rather than throwing", async () => {
    const res = await run("sh", ["-c", "echo boom >&2; exit 3"]);
    expect(res.code).toBe(3);
    expect(res.stderr.trim()).toBe("boom");
  });

  test("kills the child once the timeout elapses", async () => {
    const started = Date.now();
    await expect(run("sleep", ["10"], { timeoutMs: 300 })).rejects.toThrow(/timed out/);
    // The point of the timeout is that we do not wait out the full sleep.
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("rejects when the command does not exist", async () => {
    await expect(run("no-such-binary-xyz", [])).rejects.toThrow();
  });

  test("does not crash when the child exits without reading stdin", async () => {
    const res = await run("sh", ["-c", "exit 0"], { input: "x".repeat(100_000) });
    expect(res.code).toBe(0);
  });

  test("passes env through to the child", async () => {
    const res = await run("sh", ["-c", "echo $MAX_THINKING_TOKENS"], {
      env: { ...process.env, MAX_THINKING_TOKENS: "0" },
    });
    expect(res.stdout.trim()).toBe("0");
  });
});

// The published build runs on Node, launched by harnesses with npx. A Bun global in
// src/ would work for anyone running the source under Bun, then throw "Bun is not
// defined" for everyone else — so the rule is asserted here rather than left to a comment.
describe("the Node build", () => {
  test("no source file references a Bun global", async () => {
    const offenders: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
          continue;
        }
        if (!entry.name.endsWith(".ts")) continue;
        const source = await readFile(path, "utf8");
        source.split("\n").forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
          if (/\bBun\s*\./.test(code)) offenders.push(`${path}:${i + 1}`);
        });
      }
    };
    await walk("src");
    expect(offenders).toEqual([]);
  });
});

describe("descendants and reap", () => {
  test("finds a process's whole tree and stops what is left of it", async () => {
    const { spawn } = await import("node:child_process");
    const { descendants, reap } = await import("../src/util/proc.ts");
    // sh, with two children of its own that ignore SIGHUP-free exits of their parent.
    const root = spawn("sh", ["-c", "sleep 30 & sleep 30 & wait"], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 300));
    const tree = await descendants(root.pid!);
    expect(tree.length).toBe(2);

    root.kill("SIGKILL");
    await new Promise((r) => root.once("exit", r));
    // The sleeps outlive their parent; that is the leak.
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(tree.every(alive)).toBe(true);

    await reap(tree, 1000);
    await new Promise((r) => setTimeout(r, 100));
    expect(tree.some(alive)).toBe(false);
  });

  test("a process with no children has no descendants", async () => {
    const { descendants } = await import("../src/util/proc.ts");
    expect(await descendants(2 ** 22 + 12345)).toEqual([]);
  });
});
