import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { childEnv } from "./env.ts";

/**
 * Bun-free process helpers, for the same reason as util/fs.ts: the router is
 * bundled for the Node target so it can be launched with npx from harnesses
 * where Bun is not installed, so nothing below may use Bun.spawn / Bun.which.
 */

export type RunResult = { stdout: string; stderr: string; code: number | null };

/**
 * Run a command with `input` on stdin and capture its output.
 *
 * The prompt goes in on stdin rather than argv because candidate lists run to
 * thousands of characters and would risk the argument-length limit.
 */
export function run(
  command: string,
  args: string[],
  opts: { input?: string; env?: Record<string, string | undefined>; cwd?: string; timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      // Never left out: a daemon session's values reach the child only in a copy.
      env: (opts.env as NodeJS.ProcessEnv | undefined) ?? childEnv(),
      cwd: opts.cwd,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer =
      opts.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
            // `close` waits for the pipes, and a grandchild that inherited them
            // keeps them open after the child is dead. Settle now and let go of
            // the streams, or the timeout is only as good as the slowest
            // descendant.
            child.stdout.destroy();
            child.stderr.destroy();
            done(() => reject(new Error(`${command} timed out after ${opts.timeoutMs}ms`)));
          }, opts.timeoutMs);

    function done(fn: () => void) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => (stdout += c));
    child.stderr.on("data", (c: string) => (stderr += c));

    child.on("error", (err) => done(() => reject(err)));
    child.on("close", (code) =>
      done(() =>
        timedOut
          ? reject(new Error(`${command} timed out after ${opts.timeoutMs}ms`))
          : resolve({ stdout, stderr, code }),
      ),
    );

    // A command that exits before reading its input (a bad flag, say) closes the
    // pipe under us; that surfaces as the non-zero exit, not as an EPIPE crash.
    child.stdin.on("error", () => {});
    if (opts.input !== undefined) child.stdin.write(opts.input);
    child.stdin.end();
  });
}

/**
 * Run a command with its output going straight to the terminal.
 *
 * The opposite trade from run(): nothing is captured, so the caller learns only
 * the exit code, but the user watches it happen. That is the right way round
 * for a package-manager install, which can take a minute and prints progress
 * the whole time — buffering it would look like a hang and then dump the log
 * after it no longer matters.
 */
export function runStreaming(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      cwd: opts.cwd,
      env: opts.env ?? childEnv(),
      // Package managers on Windows are .cmd shims, which spawn cannot execute
      // without a shell.
      shell: process.platform === "win32",
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code));
  });
}

/**
 * Whether a command exists on PATH, without paying to start it.
 *
 * Node has no built-in equivalent of Bun.which, and shelling out to `which`
 * would cost the process startup this check exists to avoid.
 */
export function which(command: string): string | null {
  const isWindows = process.platform === "win32";
  const exts = isWindows
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
    : [""];

  const candidates = isAbsolute(command) || command.includes("/") || command.includes("\\")
    ? [command]
    : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));

  for (const candidate of candidates) {
    for (const ext of exts) {
      const path = candidate + ext;
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch {
        // Not here, or not executable; keep looking.
      }
    }
  }
  return null;
}

/**
 * Every live process descended from `pid`, children before grandchildren.
 *
 * Has to be asked while `pid` is still running: once it exits, its children
 * are reparented to init and nothing links them back to it. Empty on Windows,
 * where there is no `ps` (and no reparenting to init to cause the problem).
 */
export async function descendants(pid: number): Promise<number[]> {
  if (process.platform === "win32") return [];
  let stdout: string;
  try {
    ({ stdout } = await run("ps", ["-A", "-o", "pid=", "-o", "ppid="], { timeoutMs: 5000 }));
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of stdout.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!child || parent === undefined || Number.isNaN(parent)) continue;
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  }
  const out: number[] = [];
  const queue = [pid];
  const seen = new Set(queue);
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // EPERM: it exists but is not ours, so not one we started either.
    return false;
  }
}

/**
 * Stops whichever of `pids` are still running: SIGTERM, then SIGKILL for any
 * still there after `graceMs`.
 */
export async function reap(pids: number[], graceMs = 2000): Promise<void> {
  let left = pids.filter(alive);
  if (!left.length) return;
  for (const pid of left) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    left = left.filter(alive);
    if (!left.length) return;
  }
  for (const pid of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}
