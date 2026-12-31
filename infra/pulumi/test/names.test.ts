// site/wrangler.jsonc and src/names.ts must agree, and wrangler must not start making
// routes or domains itself: Pulumi owns those.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { CANONICAL_HOST } from "../../../site/worker/config.ts";
import { DEV, DOMAIN, PRODUCTION, STATE_BUCKET } from "../src/names.ts";

const WEB = PRODUCTION.WEB;

const here = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

/** JSONC without its comments. No string in wrangler.jsonc holds `//`. */
const wrangler = JSON.parse((await here("../../../site/wrangler.jsonc")).replace(/^\s*\/\/.*$/gm, "")) as Record<
  string,
  unknown
>;

test("wrangler deploys to the Worker Pulumi attaches the domains to", () => {
  expect(wrangler.name).toBe(WEB.worker);
});

const devEnv = (wrangler.env as Record<string, Record<string, unknown>>).dev!;

test("wrangler's dev environment deploys to the dev stack's Worker, and says it is dev", () => {
  expect(Object.keys(wrangler.env as object)).toEqual(["dev"]);
  expect(devEnv.name).toBe(DEV.WEB.worker);
  expect(devEnv.vars).toEqual({ STAGE: "dev" });
  expect((wrangler.vars as Record<string, unknown> | undefined)?.STAGE).toBeUndefined();
});

test("dev shares no Worker or hostname with production", () => {
  expect(DEV.WEB.worker).not.toBe(WEB.worker);
  expect(DEV.WEB.hostnames).toEqual([`staging.${DOMAIN}`]);
  for (const hostname of DEV.WEB.hostnames) expect(WEB.hostnames).not.toContain(hostname);
  expect(PRODUCTION.GATE).toBeNull();
  expect(DEV.GATE?.hostnames).toEqual(DEV.WEB.hostnames);
});

test("wrangler makes no routes or domains of its own", () => {
  for (const config of [wrangler, devEnv]) {
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
  }
  // No workers.dev address and no preview addresses, which would be a way around Access on
  // dev. Both are inherited by the dev environment, which must not turn them back on.
  expect(wrangler.workers_dev).toBe(false);
  expect(wrangler.preview_urls).toBe(false);
  expect(devEnv.workers_dev).toBeUndefined();
  expect(devEnv.preview_urls).toBeUndefined();
});

test("the Worker's canonical host is the stack's first hostname", () => {
  expect(CANONICAL_HOST).toBe(DOMAIN);
  expect(WEB.hostnames[0]).toBe(DOMAIN);
  expect(WEB.hostnames).toContain(`www.${CANONICAL_HOST}`);
});

test("the scripts point at the same state bucket", async () => {
  expect(await here("../scripts/env.sh")).toContain(`s3://${STATE_BUCKET}?`);
});
