// What each stack registers, under Pulumi's mocks. Production is the public site and nothing
// else. Dev is the same site on its own Worker and hostname, with Cloudflare Access made first.
import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import { DEV, PRODUCTION, stageOf } from "../src/names.ts";
import { sharedPolicyId } from "../src/shared-policy.ts";
import { loadProgram, type Program } from "./program.ts";

const ACCESS = /zeroTrustAccess/i;
const DOMAIN_TYPE = "cloudflare:index/workersCustomDomain:WorkersCustomDomain";
const base = { cloudflareAccountId: "account", cloudflareZoneId: "zone" };

/** The account's Access policies, as mergepond's stacks leave them. */
const account = [
  { id: "mp-admins", name: "Mergepond admins (Pulumi)", decision: "allow" },
  { id: "mp-staging-admins", name: "Mergepond staging admins (Pulumi)", decision: "allow" },
  { id: "mp-staging-machines", name: "Mergepond staging machines (Pulumi)", decision: "non_identity" },
  { id: "mp-staging-bypass", name: "Mergepond staging Stripe webhook bypass (Pulumi)", decision: "bypass" },
];

let production: Program;
let dev: Program;

beforeAll(async () => {
  // One at a time: the mocks are global.
  production = await loadProgram("production", base);
  dev = await loadProgram("dev", base, account);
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
  expect(domains.map((d) => d.inputs.hostname)).toEqual(["staging.autorouter.dev"]);
  expect(domains[0]!.inputs.service).toBe(DEV.WEB.worker);
  expect(one(dev, "web-script").inputs.scriptName).toBe("autorouter-web-dev");
  expect(dev.outputs.url).toBe("https://staging.autorouter.dev");
});

test("Access covers every dev hostname", () => {
  const app = one(dev, "gate-access");
  expect(app.inputs.type).toBe("self_hosted");
  expect(app.inputs.domain).toBe("staging.autorouter.dev");
  expect(app.inputs.destinations.map((d: { uri: string }) => d.uri)).toEqual(DEV.WEB.hostnames);
});

test("mergepond's staging admins sign in, the CI token gets through, and nobody else does", () => {
  expect(DEV.GATE!.peoplePolicy).toBe("Mergepond staging admins (Pulumi)");

  const machines = one(dev, "gate-machines-policy");
  expect(machines.inputs.decision).toBe("non_identity");
  expect(machines.inputs.includes).toEqual([{ serviceToken: { tokenId: "ci-token-id" } }]);

  // Mergepond's people policy and our machines policy, and no other: no "everyone", no bypass.
  expect(one(dev, "gate-access").inputs.policies).toEqual([
    { id: "mp-staging-admins", precedence: 1 },
    { id: "gate-machines-policy-id", precedence: 2 },
  ]);
});

test("the dev stack makes no people policy of its own, and no second way in", () => {
  // The one policy it makes is for its own CI token. Mergepond's machines policy would let
  // mergepond's tokens in, and is not attached.
  const policies = dev.registered.filter((r) => r.type.includes("zeroTrustAccessPolicy"));
  expect(policies.map((p) => p.name)).toEqual(["gate-machines-policy"]);
  expect(dev.registered.filter((r) => r.type.includes("zeroTrustAccessApplication"))).toHaveLength(1);
});

test("the dev hostname is made after its gate", () => {
  const [domain] = of(dev, DOMAIN_TYPE);
  expect(domain!.dependencies.some((urn) => urn.endsWith("::gate-access"))).toBe(true);
});

test("the workflow can read the CI token from the stack's outputs", () => {
  expect(dev.outputs.ciAccessClientId).toBe("ci-token.access");
  expect(dev.outputs.ciAccessClientSecret).toBe("ci-token-secret");
});

test("the shared policy must be there once, and must make people sign in", () => {
  expect(sharedPolicyId(account, "Mergepond staging admins (Pulumi)")).toBe("mp-staging-admins");
  expect(() => sharedPolicyId([], "Mergepond staging admins (Pulumi)")).toThrow(/found 0/);
  expect(() => sharedPolicyId([...account, account[1]!], "Mergepond staging admins (Pulumi)")).toThrow(/found 2/);
  // A bypass or service-auth policy under the name would open the site, not guard it.
  expect(() => sharedPolicyId(account, "Mergepond staging Stripe webhook bypass (Pulumi)")).toThrow(/not "allow"/);
  expect(() => sharedPolicyId(account, "Mergepond staging machines (Pulumi)")).toThrow(/not "allow"/);
  expect(() => sharedPolicyId([{ name: "x", decision: "allow" }], "x")).toThrow(/no id/);
});

test("setup.sh looks for the same policy before it sets the stack up", async () => {
  const setup = await readFile(new URL("../scripts/setup.sh", import.meta.url), "utf8");
  expect(setup).toContain(`people="${DEV.GATE!.peoplePolicy}"`);
});
