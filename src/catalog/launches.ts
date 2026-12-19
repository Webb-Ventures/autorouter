import type { ServerEntry } from "../config/types.ts";
import { isManaged } from "../util/managed.ts";
import { envIdentity } from "../util/env.ts";
import type { Capability } from "./types.ts";

/**
 * Every catalog build in this process asks downstream servers for their
 * capabilities through here, so the same server is not started over and over.
 *
 * The daemon holds a router per project folder, and a change every catalog
 * watches rebuilds all of them at once. Each used to launch every server on
 * its own, and a server that failed (or only started too slowly, as everything
 * does on a machine that is swapping) was launched again on every rebuild. On
 * hp-office that was ~30 semble processes a minute until the box stopped
 * answering. Here:
 *
 * - one launch per server at a time: concurrent builds share it;
 * - a result from the last REUSE_MS is handed to other builds instead of
 *   launching again;
 * - a server that starts processes (stdio, or a managed http one) and failed
 *   is not launched again until its backoff has passed, doubling per failure
 *   up to BACKOFF_MAX_MS; it keeps its last error meanwhile;
 * - at most MAX_LAUNCHES of those are being started at once.
 */

export const REUSE_MS = 30_000;
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 30 * 60_000;
export const MAX_LAUNCHES = 4;

type Outcome =
  | { ok: true; at: number; capabilities: Capability[] }
  | { ok: false; at: number; error: unknown; failures: number; retryAt: number };

const outcomes = new Map<string, Outcome>();
const inFlight = new Map<string, Promise<Capability[]>>();
let launching = 0;
const queue: (() => void)[] = [];

/** What is launched: the entry as it would run, and the environment it inherits. */
function keyOf(entry: ServerEntry): string {
  return JSON.stringify({ entry: { ...entry, origin: undefined, login: undefined }, env: envIdentity() });
}

/** Whether a failed launch of `entry` costs a process, and so is backed off. */
function startsProcesses(entry: ServerEntry): boolean {
  return entry.transport === "stdio" || isManaged(entry);
}

export function backoffMs(failures: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);
}

/** Thrown instead of launching a server that is backing off. */
export class BackingOff extends Error {
  constructor(
    readonly last: unknown,
    readonly failures: number,
    readonly retryInMs: number,
  ) {
    const message = last instanceof Error ? last.message : String(last);
    super(`${message} (failed ${failures}×; not retried for another ${Math.ceil(retryInMs / 1000)}s)`);
    this.name = "BackingOff";
  }
}

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (launching >= MAX_LAUNCHES) await new Promise<void>((go) => queue.push(go));
  launching++;
  try {
    return await run();
  } finally {
    launching--;
    queue.shift()?.();
  }
}

/**
 * The capabilities `entry` lists, from `run` (which connects, enumerates and
 * closes) or from a launch this process made or is making.
 *
 * `since`: results older than this are not used (the server was updated in
 * place then). `force`: the caller is asking every server again (a reindex),
 * so neither a recent result nor a backoff stands in for a launch; one already
 * running is still shared, and the launch still waits for a slot.
 */
export async function enumerateShared(
  entry: ServerEntry,
  run: () => Promise<Capability[]>,
  opts: { force?: boolean; since?: number; now?: () => number } = {},
): Promise<Capability[]> {
  const now = opts.now ?? Date.now;
  const key = keyOf(entry);
  const running = inFlight.get(key);
  if (running) return running;

  const last = outcomes.get(key);
  if (last && !opts.force && last.at >= (opts.since ?? 0)) {
    if (last.ok && now() - last.at < REUSE_MS) return last.capabilities;
    if (!last.ok && startsProcesses(entry) && now() < last.retryAt) {
      throw new BackingOff(last.error, last.failures, last.retryAt - now());
    }
  }

  const launch = (startsProcesses(entry) ? slot(run) : run()).then(
    (capabilities) => {
      outcomes.set(key, { ok: true, at: now(), capabilities });
      return capabilities;
    },
    (error) => {
      const failures = last && !last.ok ? last.failures + 1 : 1;
      outcomes.set(key, { ok: false, at: now(), error, failures, retryAt: now() + backoffMs(failures) });
      throw error;
    },
  );
  inFlight.set(key, launch);
  try {
    return await launch;
  } finally {
    if (inFlight.get(key) === launch) inFlight.delete(key);
  }
}

/** For tests: forget every recorded launch. */
export function resetLaunches(): void {
  outcomes.clear();
  inFlight.clear();
}

/** For tests and diagnostics: how many process-starting launches are running. */
export function launchesRunning(): number {
  return launching;
}
