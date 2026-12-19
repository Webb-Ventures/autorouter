import { beforeEach, describe, expect, test } from "vitest";
import type { ServerEntry } from "../src/config/types.ts";
import type { Capability } from "../src/catalog/types.ts";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  BackingOff,
  MAX_LAUNCHES,
  REUSE_MS,
  backoffMs,
  enumerateShared,
  launchesRunning,
  resetLaunches,
} from "../src/catalog/launches.ts";
import { withSessionEnv } from "../src/util/env.ts";

/**
 * hp-office: every project folder's router launched every server on each
 * rebuild, and a server that failed (or was only slow to start under memory
 * pressure) was launched again on the next one, every couple of seconds.
 */

const stdio = (name = "semble"): ServerEntry =>
  ({ name, transport: "stdio", command: "uvx", args: ["semble"], origin: "test" }) as ServerEntry;
const http = (name = "remote"): ServerEntry =>
  ({ name, transport: "http", url: "https://example.invalid/mcp", origin: "test" }) as ServerEntry;

const caps = (n: number): Capability[] => [{ id: `mcp:x/${n}` } as Capability];

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

beforeEach(() => resetLaunches());

describe("shared launches", () => {
  test("concurrent builds for the same server share one launch", async () => {
    let runs = 0;
    let finish!: (c: Capability[]) => void;
    const run = () => {
      runs++;
      return new Promise<Capability[]>((done) => (finish = done));
    };
    const a = enumerateShared(stdio(), run);
    const b = enumerateShared(stdio(), run);
    await Promise.resolve();
    finish(caps(1));
    expect(await a).toEqual(caps(1));
    expect(await b).toEqual(caps(1));
    expect(runs).toBe(1);
  });

  test("a recent listing is reused, an old one is not", async () => {
    const t = clock();
    let runs = 0;
    const run = async () => caps(++runs);
    await enumerateShared(stdio(), run, { now: t.now });
    t.advance(REUSE_MS - 1);
    expect(await enumerateShared(stdio(), run, { now: t.now })).toEqual(caps(1));
    t.advance(2);
    expect(await enumerateShared(stdio(), run, { now: t.now })).toEqual(caps(2));
    expect(runs).toBe(2);
  });

  test("a listing from before the server was updated is not reused", async () => {
    const t = clock();
    let runs = 0;
    const run = async () => caps(++runs);
    await enumerateShared(stdio(), run, { now: t.now });
    t.advance(10);
    expect(await enumerateShared(stdio(), run, { now: t.now, since: t.now() - 5 })).toEqual(caps(2));
  });

  test("a failed server is backed off, longer each time, up to a cap", async () => {
    const t = clock();
    let runs = 0;
    const run = async (): Promise<Capability[]> => {
      runs++;
      throw new Error("connect timed out after 30000ms");
    };
    await expect(enumerateShared(stdio(), run, { now: t.now })).rejects.toThrow("timed out");
    expect(runs).toBe(1);

    // Every rebuild inside the backoff gets the last error without a launch.
    for (let i = 0; i < 20; i++) {
      t.advance(1_000);
      const err = await enumerateShared(stdio(), run, { now: t.now }).catch((e) => e);
      expect(err).toBeInstanceOf(BackingOff);
      expect((err as Error).message).toContain("connect timed out");
    }
    expect(runs).toBe(1);

    t.advance(BACKOFF_BASE_MS);
    await expect(enumerateShared(stdio(), run, { now: t.now })).rejects.toThrow("timed out");
    expect(runs).toBe(2);
    // The second failure waits twice as long.
    t.advance(BACKOFF_BASE_MS + 1);
    await expect(enumerateShared(stdio(), run, { now: t.now })).rejects.toBeInstanceOf(BackingOff);
    t.advance(BACKOFF_BASE_MS);
    await expect(enumerateShared(stdio(), run, { now: t.now })).rejects.toThrow("timed out");
    expect(runs).toBe(3);

    expect(backoffMs(1)).toBe(BACKOFF_BASE_MS);
    expect(backoffMs(2)).toBe(2 * BACKOFF_BASE_MS);
    expect(backoffMs(50)).toBe(BACKOFF_MAX_MS);
  });

  test("a success clears the backoff", async () => {
    const t = clock();
    let fail = true;
    let runs = 0;
    const run = async () => {
      runs++;
      if (fail) throw new Error("boom");
      return caps(runs);
    };
    await enumerateShared(stdio(), run, { now: t.now }).catch(() => {});
    t.advance(BACKOFF_BASE_MS);
    fail = false;
    await enumerateShared(stdio(), run, { now: t.now });
    fail = true;
    t.advance(REUSE_MS);
    await enumerateShared(stdio(), run, { now: t.now }).catch(() => {});
    // One failure since the success: the base delay, not double.
    t.advance(BACKOFF_BASE_MS);
    await enumerateShared(stdio(), run, { now: t.now }).catch(() => {});
    expect(runs).toBe(4);
  });

  test("a reindex launches a backed-off server anyway", async () => {
    let runs = 0;
    const run = async (): Promise<Capability[]> => {
      runs++;
      throw new Error("boom");
    };
    await enumerateShared(stdio(), run).catch(() => {});
    await enumerateShared(stdio(), run, { force: true }).catch(() => {});
    expect(runs).toBe(2);
  });

  test("a remote server that failed costs no process, so it is not backed off", async () => {
    let runs = 0;
    const run = async (): Promise<Capability[]> => {
      runs++;
      throw new Error("401");
    };
    await enumerateShared(http(), run).catch(() => {});
    await enumerateShared(http(), run).catch(() => {});
    expect(runs).toBe(2);
  });

  test(`at most ${MAX_LAUNCHES} servers are being started at once`, async () => {
    let peak = 0;
    const gates: (() => void)[] = [];
    const run = () =>
      new Promise<Capability[]>((done) => {
        peak = Math.max(peak, launchesRunning());
        gates.push(() => done(caps(1)));
      });
    const all = Array.from({ length: 10 }, (_, i) => enumerateShared(stdio(`s${i}`), run));
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 0));
      gates.shift()?.();
    }
    await Promise.all(all);
    expect(peak).toBe(MAX_LAUNCHES);
  });

  test("sessions with different environments do not share a launch", async () => {
    let runs = 0;
    const run = async () => caps(++runs);
    await withSessionEnv({ CLAUDE_CONFIG_DIR: "/a" }, () => enumerateShared(stdio(), run));
    await withSessionEnv({ CLAUDE_CONFIG_DIR: "/b" }, () => enumerateShared(stdio(), run));
    await withSessionEnv({ CLAUDE_CONFIG_DIR: "/a" }, () => enumerateShared(stdio(), run));
    expect(runs).toBe(2);
  });
});
