// What each stack registers, under Pulumi's mocks. Production is the public site and nothing
// else. Dev is the same site on its own Worker and hostname, with Cloudflare Access made first.
import * as pulumi from "@pulumi/pulumi";
import { beforeAll, expect, test } from "vitest";
import { parseEmails } from "../src/emails.ts";
import { DEV, PRODUCTION, stageOf } from "../src/names.ts";
import { loadProgram, type Program } from "./program.ts";

const ACCESS = /zeroTrustAccess/i;
const DOMAIN_TYPE = "cloudflare:index/workersCustomDomain:WorkersCustomDomain";
const base = { cloudflareAccountId: "account", cloudflareZoneId: "zone" };

let production: Program;
let dev: Program;

beforeAll(async () => {
  // One at a time: the mocks are global.
  production = await loadProgram("production", base);
  dev = await loadProgram("dev", { ...base, accessEmails: "a@example.com, b@example.com" });
}, 60_000);

const of = (p: Program, type: string) => p.registered.filter((r) => r.type === type);
const one = (p: Program, name: string) => {
  const found = p.registered.filter((r) => r.name === name);
  expect(found, name).toHaveLength(1);
  return found[0]!;
};

test("only production and dev are stacks", () => {
  expect(stageOf("production")).toBe("production");
  expect(stageOf("dev")).toBe("dev");
  expect(() => stageOf("staging")).toThrow(/unknown stack/);
  expect(() => stageOf(undefined)).toThrow(/unknown stack/);
});

test("production is the public site: its two hostnames on its Worker, and no Access", () => {
  expect(of(production, DOMAIN_TYPE).map((d) => d.inputs.hostname).sort()).toEqual([...PRODUCTION.WEB.hostnames].sort());
  for (const d of of(production, DOMAIN_TYPE)) expect(d.inputs.service).toBe(PRODUCTION.WEB.worker);
  expect(production.registered.filter((r) => ACCESS.test(r.type))).toEqual([]);
  expect(production.outputs.url).toBe("https://autorouter.dev");
  expect(Object.keys(production.outputs).filter((k) => k.startsWith("ciAccess"))).toEqual([]);
});

test("dev is one hostname on its own Worker", () => {
  const domains = of(dev, DOMAIN_TYPE);
  expect(domains.map((d) => d.inputs.hostname)).toEqual(["dev.autorouter.dev"]);
  expect(domains[0]!.inputs.service).toBe(DEV.WEB.worker);
  expect(one(dev, "web-script").inputs.scriptName).toBe("autorouter-web-dev");
  expect(dev.outputs.url).toBe("https://dev.autorouter.dev");
});

test("Access covers every dev hostname", () => {
  const app = one(dev, "gate-access");
  expect(app.inputs.type).toBe("self_hosted");
  expect(app.inputs.domain).toBe("dev.autorouter.dev");
  expect(app.inputs.destinations.map((d: { uri: string }) => d.uri)).toEqual(DEV.WEB.hostnames);
});

test("the allowed people sign in, the CI token gets through, and nobody else does", () => {
  const people = one(dev, "gate-people-policy");
  expect(people.inputs.decision).toBe("allow");
  // The list reaches Cloudflare as a Pulumi secret, so the state doesn't hold it in the clear.
  expect(Object.keys(people.inputs.includes)).toContain(pulumi.runtime.specialSigKey);
  expect(people.inputs.includes.value).toEqual([{ email: { email: "a@example.com" } }, { email: { email: "b@example.com" } }]);

  const machines = one(dev, "gate-machines-policy");
  expect(machines.inputs.decision).toBe("non_identity");
  expect(machines.inputs.includes).toEqual([{ serviceToken: { tokenId: "ci-token-id" } }]);

  // Those two policies and no other: no "everyone", no bypass.
  expect(one(dev, "gate-access").inputs.policies).toEqual([
    { id: "gate-people-policy-id", precedence: 1 },
    { id: "gate-machines-policy-id", precedence: 2 },
  ]);
  const policies = dev.registered.filter((r) => r.type.includes("zeroTrustAccessPolicy"));
  expect(policies.map((p) => p.inputs.decision).sort()).toEqual(["allow", "non_identity"]);
});

test("the dev hostname is made after its gate", () => {
  const [domain] = of(dev, DOMAIN_TYPE);
  expect(domain!.dependencies.some((urn) => urn.endsWith("::gate-access"))).toBe(true);
});

test("the workflow can read the CI token from the stack's outputs", () => {
  expect(dev.outputs.ciAccessClientId).toBe("ci-token.access");
  expect(dev.outputs.ciAccessClientSecret).toBe("ci-token-secret");
});

test("a dev stack with nobody allowed in, or a list that isn't addresses, does not come up", () => {
  expect(parseEmails(" a@example.com ,b@example.com,")).toEqual(["a@example.com", "b@example.com"]);
  expect(() => parseEmails(" , ")).toThrow(/nobody could sign in/);
  // The message counts the bad entries without repeating them: the list is a secret.
  expect(() => parseEmails("a@example.com, everyone")).toThrow("1 of 2 entries are not email addresses");
});
