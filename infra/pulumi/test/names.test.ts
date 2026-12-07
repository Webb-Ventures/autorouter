// site/wrangler.jsonc and src/names.ts must agree, and wrangler must not start making
// routes or domains itself: Pulumi owns those.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { CANONICAL_HOST } from "../../../site/worker/config.ts";
import { DOMAIN, STATE_BUCKET, WEB } from "../src/names.ts";

const here = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

/** JSONC without its comments. No string in wrangler.jsonc holds `//`. */
const wrangler = JSON.parse((await here("../../../site/wrangler.jsonc")).replace(/^\s*\/\/.*$/gm, "")) as Record<
  string,
  unknown
>;

test("wrangler deploys to the Worker Pulumi attaches the domains to", () => {
  expect(wrangler.name).toBe(WEB.worker);
});

test("wrangler makes no routes or domains of its own", () => {
  expect(wrangler.routes).toBeUndefined();
  expect(wrangler.route).toBeUndefined();
  expect(wrangler.workers_dev).toBe(false);
});

test("the Worker's canonical host is the stack's first hostname", () => {
  expect(CANONICAL_HOST).toBe(DOMAIN);
  expect(WEB.hostnames[0]).toBe(DOMAIN);
  expect(WEB.hostnames).toContain(`www.${CANONICAL_HOST}`);
});

test("the scripts point at the same state bucket", async () => {
  expect(await here("../scripts/env.sh")).toContain(`s3://${STATE_BUCKET}?`);
});
