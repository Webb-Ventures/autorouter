// .github/workflows/deploy.yml previews this stack on pull requests into main, and from main
// applies it and deploys the page once a reviewer approves. It has no .env: it must hand the
// scripts every name scripts/env.sh insists on. These also pin what would be expensive to get
// wrong: a deploy that skips its approval, or a pull request that can reach the deploy's secrets.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { DEV, DOMAIN } from "../src/names.ts";

const here = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

const workflow = await here("../../../.github/workflows/deploy.yml");
const ci = await here("../../../.github/workflows/ci.yml");
const env = await here("../scripts/env.sh");

/** The names env.sh refuses to run without, and the token Pulumi and wrangler use. */
const required = [...(/^for name in ([A-Z_ ]+); do$/m.exec(env)?.[1]?.split(" ") ?? []), "CLOUDFLARE_API_TOKEN"];

/** One job's block of the workflow, by its key. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

const MAIN_ONLY = "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";

test("env.sh still lists what it requires where this test can read it", () => {
  expect(required).toContain("PULUMI_CONFIG_PASSPHRASE");
  expect(required.length).toBeGreaterThanOrEqual(5);
});

test("the preview and the deploy both get every name env.sh requires, from secrets", () => {
  for (const name of required) {
    const line = `${name}: \${{ secrets.${name} }}`;
    expect(job("preview"), `preview: ${name}`).toContain(line);
    expect(job("deploy"), `deploy: ${name}`).toContain(line);
  }
});

test("pull requests into main that touch the stack are previewed", () => {
  expect(workflow).toMatch(/^ {2}pull_request:\n {4}branches: \[main\]\n {4}paths:\n {6}- "infra\/pulumi\/\*\*"$/m);
  const preview = job("preview");
  expect(preview).toContain("github.event.pull_request.base.ref == 'main'");
  // Forks get no secrets, so their pull requests are not previewed.
  expect(preview).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(preview).toContain("bash infra/pulumi/scripts/deploy.sh preview");
  expect(preview).not.toContain("deploy.sh up");
});

test("the preview never runs in the environment that can deploy", () => {
  const preview = job("preview");
  expect(preview).toMatch(/^ {4}environment: infra-preview$/m);
  expect(preview).not.toContain("production\n");
});

test("the deploy runs from main only, in the production environment, after the checks and the preview", () => {
  expect(workflow).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m);
  const deploy = job("deploy");
  expect(deploy).toContain(`if: ${MAIN_ONLY}`);
  expect(deploy).toContain("needs: [checks, preview]");
  // The approval: this environment's required reviewers.
  expect(deploy).toMatch(/^ {4}environment:\n {6}name: production\n {6}url: https:\/\/autorouter\.dev$/m);
  expect(job("checks")).toContain(`if: ${MAIN_ONLY}`);
});

test("the checks are CI's own, which the workflow may call", () => {
  expect(job("checks")).toContain("uses: ./.github/workflows/ci.yml");
  expect(ci).toMatch(/^ {2}workflow_call:$/m);
});

test("Pulumi applies before wrangler deploys", () => {
  const deploy = job("deploy");
  const apply = deploy.indexOf("bash infra/pulumi/scripts/deploy.sh up");
  const page = deploy.indexOf("pnpm --filter @autorouter/site run deploy");
  expect(apply).toBeGreaterThan(-1);
  expect(page).toBeGreaterThan(apply);
});

test("no secret is in the environment while dependencies install", () => {
  for (const name of ["preview", "deploy"]) {
    const block = job(name);
    const install = block.indexOf("pnpm install --frozen-lockfile");
    expect(install, name).toBeGreaterThan(-1);
    expect(block.slice(0, install), name).not.toContain("secrets.");
    // Nothing is set for the whole job, where the install step would see it.
    expect(block, name).not.toMatch(/^ {4}env:/m);
  }
  // For the whole workflow, only which stack: never a secret.
  expect(/^env:\n((?: {2}.*\n)+)/m.exec(workflow)?.[1]).toBe("  PULUMI_STACK: production\n");
});

test("it checks the page at the stack's own domain", () => {
  expect(job("deploy")).toContain(`https://${DOMAIN}/`);
});

// .github/workflows/dev.yml: the same for the dev stack, from the staging branch. No approval
// (as mergepond's staging); what it must never do is reach production.
const dev = await here("../../../.github/workflows/dev.yml");

/** One job's block of dev.yml, by its key. */
function devJob(name: string): string {
  const start = dev.indexOf(`\n  ${name}:\n`);
  expect(start, `dev job ${name}`).toBeGreaterThan(-1);
  const rest = dev.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

const STAGING_ONLY = "github.event_name != 'pull_request' && github.ref == 'refs/heads/staging'";

test("the dev workflow works on the dev stack and nothing else", () => {
  expect(/^env:\n((?: {2}.*\n)+)/m.exec(dev)?.[1]).toBe("  PULUMI_STACK: dev\n");
  expect(dev).not.toMatch(/PULUMI_STACK: (?!dev$)/m);
  expect(dev).not.toMatch(/environment:\s+(name: )?(production|infra-preview)/);
  expect(dev).not.toContain("refs/heads/main");
  // The page goes to the dev Worker: never the script that deploys production's.
  expect(dev).toContain("pnpm --filter @autorouter/site run deploy:dev");
  expect(dev).not.toMatch(/@autorouter\/site run deploy$/m);
});

test("dev deploys from staging only, in the dev environment, after the checks", () => {
  expect(dev).toMatch(/^ {2}push:\n {4}branches: \[staging\]$/m);
  const deploy = devJob("deploy");
  expect(deploy).toContain(`if: ${STAGING_ONLY}`);
  expect(deploy).toContain("needs: checks");
  expect(deploy).toMatch(/^ {4}environment:\n {6}name: dev\n {6}url: https:\/\/dev\.autorouter\.dev$/m);
  expect(devJob("checks")).toContain(`if: ${STAGING_ONLY}`);
  expect(devJob("checks")).toContain("uses: ./.github/workflows/ci.yml");
});

test("pull requests into staging that touch the stack get a preview of dev", () => {
  expect(dev).toMatch(/^ {2}pull_request:\n {4}branches: \[staging\]\n {4}paths:\n {6}- "infra\/pulumi\/\*\*"$/m);
  const preview = devJob("preview");
  expect(preview).toContain("github.event.pull_request.base.ref == 'staging'");
  expect(preview).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(preview).toContain("bash infra/pulumi/scripts/deploy.sh preview");
  expect(preview).not.toContain("deploy.sh up");
});

test("the dev jobs get every name env.sh requires, with no secret set while dependencies install", () => {
  for (const name of ["preview", "deploy"]) {
    const block = devJob(name);
    for (const secret of required) expect(block, `${name}: ${secret}`).toContain(`${secret}: \${{ secrets.${secret} }}`);
    const install = block.indexOf("pnpm install --frozen-lockfile");
    expect(install, name).toBeGreaterThan(-1);
    // Before the install, only the step that asks whether the stack is set up reads secrets.
    const before = block.slice(0, install).replace(/ {6}- id: ready\n[\s\S]*?(?=\n {6}- )/, "");
    expect(before, name).not.toContain("${{ secrets.");
    expect(block, name).not.toMatch(/^ {4}env:/m);
  }
});

test("dev: Access is made before the page is deployed, and the result is checked from outside", () => {
  const deploy = devJob("deploy");
  const apply = deploy.indexOf("bash infra/pulumi/scripts/deploy.sh up");
  const page = deploy.indexOf("run deploy:dev");
  const check = deploy.indexOf("bash infra/pulumi/scripts/check-dev.sh");
  expect(apply).toBeGreaterThan(-1);
  expect(page).toBeGreaterThan(apply);
  expect(check).toBeGreaterThan(page);
  // The CI token comes from the stack and is masked before the check can print anything.
  expect(deploy.indexOf("::add-mask::")).toBeGreaterThan(deploy.indexOf("ciAccessClientSecret --show-secrets"));
  expect(deploy.indexOf("::add-mask::")).toBeLessThan(check);
});

test("the check script tests the dev stack's own hostname, with and without the token", async () => {
  const script = await here("../scripts/check-dev.sh");
  expect(script).toContain(`https://${DEV.WEB.hostnames[0]}`);
  expect(script).toContain("answers 200 without the token");
  expect(script).toContain("CF-Access-Client-Id");
});
