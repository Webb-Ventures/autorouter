// .github/workflows/infra.yml previews a stack and applies it from that preview's plan;
// dev.yml (main, dev) and deploy.yml (release/v*, production) call it and then deploy the page.
// Production is touched from a release branch and nowhere else.
// None has a .env: each Pulumi step must be handed every name scripts/env.sh insists on. These
// also pin what would be expensive to get wrong: an apply that isn't held to its plan or skips
// its environment, or a pull request that can reach the secrets that change Cloudflare.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { DEV, DOMAIN } from "../src/names.ts";

const here = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

const infra = await here("../../../.github/workflows/infra.yml");
const deploy = await here("../../../.github/workflows/deploy.yml");
const dev = await here("../../../.github/workflows/dev.yml");
const ci = await here("../../../.github/workflows/ci.yml");
const env = await here("../scripts/env.sh");

/** The names env.sh refuses to run without, and the token Pulumi and wrangler use. */
const required = [...(/^for name in ([A-Z_ ]+); do$/m.exec(env)?.[1]?.split(" ") ?? []), "CLOUDFLARE_API_TOKEN"];

/** One job's block of a workflow, by its key. */
function job(workflow: string, name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** One step of a job, from its `- name:` line to the next step. */
function step(block: string, name: string): string {
  const start = block.indexOf(`      - name: ${name}\n`);
  expect(start, `step ${name}`).toBeGreaterThan(-1);
  const rest = block.slice(start + 1);
  const next = rest.search(/\n {6}- /);
  return next === -1 ? rest : rest.slice(0, next);
}

/** The stack a run is about: the input, or on a pull request what its base branch says. */
const STACK = "inputs.stack || (startsWith(github.base_ref, 'release/') && 'production' || 'dev')";

/** What every job that changes production asks of the branch. */
const RELEASE_ONLY = "startsWith(github.ref, 'refs/heads/release/v')";

test("env.sh still lists what it requires where this test can read it", () => {
  expect(required).toContain("PULUMI_CONFIG_PASSPHRASE");
  expect(required.length).toBeGreaterThanOrEqual(5);
});

// infra.yml

test("every step that runs Pulumi gets every name env.sh requires, from secrets", () => {
  for (const [name, steps] of [
    ["preview", ["Login to the state backend", "Preview"]],
    ["apply", ["Login to the state backend", "Up"]],
  ] as const) {
    for (const title of steps) {
      const block = step(job(infra, name), title);
      expect(block, `${name}: ${title}`).toContain("bash infra/pulumi/scripts/run.sh pulumi ");
      for (const secret of required) {
        expect(block, `${name}: ${title}: ${secret}`).toContain(`${secret}: \${{ secrets.${secret} }}`);
      }
    }
  }
});

test("no secret is in the environment while dependencies install", () => {
  for (const [workflow, name] of [
    [infra, "checks"],
    [infra, "preview"],
    [infra, "apply"],
    [deploy, "deploy"],
    [dev, "deploy"],
    [dev, "verify"],
  ] as const) {
    const block = job(workflow, name);
    const install = block.indexOf("pnpm install --frozen-lockfile");
    expect(install, name).toBeGreaterThan(-1);
    expect(block.slice(0, install), name).not.toContain("${{ secrets.");
    // Nothing is set for the whole job, where the install step would see it.
    expect(block, name).not.toMatch(/^ {4}env:/m);
  }
  // For a whole workflow, only which stack and how Pulumi behaves: never a secret.
  expect(/^env:\n((?: {2}.*\n)+)/m.exec(infra)?.[1]).not.toContain("${{ secrets.");
  expect(deploy).not.toMatch(/^env:/m);
  expect(dev).not.toMatch(/^env:/m);
});

test("pull requests into main preview dev and into a release branch preview production, never from a fork", () => {
  expect(infra).toMatch(/^ {2}pull_request:\n {4}branches: \[main, "release\/v\*"\]\n {4}paths:\n {6}- "infra\/pulumi\/\*\*"$/m);
  expect(infra).toContain(`  PULUMI_STACK: \${{ ${STACK} }}\n`);
  const preview = job(infra, "preview");
  expect(preview).toContain("vars.INFRA_PREVIEW_ON_PULL_REQUEST == 'true'");
  expect(preview).toContain("github.event.pull_request.head.repo.full_name == github.repository");
});

test("the preview is read-only: its own environment, a saved plan, and never an apply", () => {
  // Without its comments, which say what it leaves out.
  const preview = job(infra, "preview").replace(/^\s*#.*\n/gm, "");
  expect(preview).toContain(`    environment: infra-\${{ ${STACK} }}-ro\n`);
  expect(preview).not.toContain("-rw");
  expect(preview).toContain("--save-plan plan.json");
  expect(preview).not.toContain("--show-secrets");
  expect(preview).not.toContain("pulumi up");
  expect(preview).not.toContain("pull-requests: write");
  // The guard reads the same plan the apply is held to, before the apply can need this job.
  expect(preview).toContain("infra-plan.mjs guard infra/pulumi/plan.json");
});

test("the plan is never uploaded in the clear: this repository's artifacts are public", () => {
  const preview = job(infra, "preview");
  // A saved plan holds resource ids, and the Worker's id is made of the account id.
  const uploaded = /path: \|\n((?: {12}.*\n)+)/.exec(preview)?.[1]?.trim().split(/\s+/);
  expect(uploaded).toEqual(["infra/pulumi/plan.json.enc", "infra/pulumi/changes.json", "infra/pulumi/preview.txt"]);
  const seal = step(preview, "Seal the plan");
  expect(seal).toContain("infra-plan.mjs export plan.json changes.json");
  expect(seal).toContain("-in plan.json -out plan.json.enc");
  // What the comment carries has anything shaped like an account or zone id taken out.
  expect(step(preview, "Preview")).toContain("sed -u -E 's/[0-9a-f]{32}/[id]/g' | tee infra/pulumi/preview.txt");
  // The apply decrypts what the preview sealed, the same way, before `up --plan` reads it.
  const apply = job(infra, "apply");
  const opened = step(apply, "Require a plan");
  expect(opened).toContain("-in plan.json.enc -out plan.json");
  for (const flags of ["-aes-256-cbc -pbkdf2 -iter 600000", "-pass env:PULUMI_CONFIG_PASSPHRASE"]) {
    expect(seal).toContain(flags);
    expect(opened).toContain(flags);
  }
  expect(apply.indexOf("Require a plan")).toBeLessThan(apply.indexOf("- name: Up"));
});

test("the comment job writes to the pull request and holds no secret or environment", async () => {
  const comment = job(infra, "comment");
  expect(comment).toContain("github.event_name == 'pull_request'");
  expect(comment).toContain("pull-requests: write");
  expect(comment).not.toContain("${{ secrets.");
  expect(comment).not.toMatch(/^ {4}environment:/m);
  expect(comment).not.toContain("pnpm install");
  // One comment per stack, found again by its marker.
  expect(comment).toContain('marker="<!-- infra-plan:${PULUMI_STACK} -->"');
  expect(await here("../../../.github/scripts/infra-plan.mjs")).toContain("`<!-- infra-plan:${stack} -->`");
});

test("the apply is held to the preview's plan, in the stack's -rw environment, from its own branch", () => {
  const apply = job(infra, "apply");
  expect(apply).toContain("    needs: preview\n");
  expect(apply).toContain("github.event_name != 'pull_request' && inputs.apply");
  // Production from a release branch, dev from main, and neither from anywhere else.
  expect(apply).toContain(`((inputs.stack == 'production' && ${RELEASE_ONLY})`);
  expect(apply).toContain("|| (inputs.stack == 'dev' && github.ref == 'refs/heads/main'))");
  expect(apply).not.toMatch(/inputs\.stack == 'production' && github\.ref == 'refs\/heads\/main'/);
  expect(apply).toContain("needs.preview.result == 'success' && needs.preview.outputs.has_changes != 'false'");
  expect(apply).toContain("    environment: infra-${{ inputs.stack }}-rw\n");
  expect(apply).toContain("name: plan-${{ inputs.stack }}");
  expect(step(apply, "Up")).toContain('pulumi up --stack "${PULUMI_STACK}" --plan plan.json');
  // The only `up` in any workflow.
  for (const workflow of [deploy, dev]) expect(workflow).not.toMatch(/pulumi up|deploy\.sh up/);
  expect(infra.match(/pulumi up --stack/g)).toHaveLength(1);
});

test("one apply at a time on a stack, never cancelled; a pull request's preview may be", () => {
  expect(job(infra, "apply")).toMatch(/concurrency:\n {6}group: infra-\$\{\{ inputs\.stack \}\}\n {6}cancel-in-progress: false/);
  const preview = job(infra, "preview");
  expect(preview).toContain("format('infra-{0}', inputs.stack)");
  expect(preview).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
});

test("the pushes are deploy.yml's and dev.yml's: infra.yml is called, dispatched or a pull request", () => {
  expect(infra).not.toMatch(/^ {2}push:/m);
  expect(infra).toMatch(/^ {2}workflow_call:$/m);
  expect(infra).toMatch(/^ {2}workflow_dispatch:$/m);
  expect(infra).toMatch(/^ {8}options: \[production, dev\]$/m);
});

// deploy.yml

test("production deploys from a release branch only: checks, then the stack, then the page once approved", () => {
  expect(deploy).toMatch(/^ {2}push:\n {4}branches: \["release\/v\*"\]$/m);
  expect(deploy).not.toMatch(/^ {2}pull_request/m);
  // Nothing of production's starts from main, by trigger or by any job's own check.
  expect(deploy).not.toContain("refs/heads/main");
  expect(deploy).not.toMatch(/branches:.*\bmain\b/);
  // Every job there is, so one added later is held to the same check.
  const jobs = [...deploy.slice(deploy.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z][\w-]*):\n/gm)].map((found) => found[1]!);
  expect(jobs).toEqual(["gate", "checks", "infra", "deploy"]);
  for (const name of jobs) expect(job(deploy, name), name).toContain(`    if: ${RELEASE_ONLY}`);
  const stack = job(deploy, "infra");
  expect(stack).toContain("    needs: checks\n");
  expect(stack).toContain("uses: ./.github/workflows/infra.yml");
  expect(stack).toMatch(/with:\n {6}stack: production\n {6}apply: true\n/);
  expect(stack).toContain("secrets: inherit");
  const page = job(deploy, "deploy");
  // Pulumi applies before wrangler deploys.
  expect(page).toContain("needs: [checks, infra]");
  // The approval: this environment's required reviewers.
  expect(page).toMatch(/^ {4}environment:\n {6}name: production\n {6}url: https:\/\/autorouter\.dev$/m);
  expect(page).toContain("pnpm --filter @autorouter/site run deploy\n");
  expect(page).toContain(`https://${DOMAIN}/`);
});

test("a release branch with nothing newer than the last release deploys nothing", () => {
  const gate = job(deploy, "gate");
  // The answer is read from the history, so all of it is checked out.
  expect(gate).toContain("fetch-depth: 0");
  expect(gate).toContain('node .github/scripts/release-gate.mjs --own "${GITHUB_REF_NAME#release/}"');
  expect(gate).not.toContain("${{ secrets.");
  // The checks need the gate and everything else needs the checks, so a "no" skips them all.
  const checks = job(deploy, "checks");
  expect(checks).toContain("    needs: gate\n");
  expect(checks).toContain(`if: ${RELEASE_ONLY} && needs.gate.outputs.newer == 'true'`);
  expect(job(deploy, "infra")).toContain("    needs: checks\n");
});

test("the checks are CI's own, which the workflows may call", () => {
  expect(job(deploy, "checks")).toContain("uses: ./.github/workflows/ci.yml");
  expect(job(dev, "checks")).toContain("uses: ./.github/workflows/ci.yml");
  expect(ci).toMatch(/^ {2}workflow_call:$/m);
});

// dev.yml: the same for the dev stack, from main. No approval; what it must never do is reach
// production.

test("the dev workflow works on the dev stack and nothing else", () => {
  expect(dev).toMatch(/with:\n {6}stack: dev\n {6}apply: true\n/);
  expect(dev).not.toMatch(/stack: (?!dev$)/m);
  expect(dev).not.toMatch(/environment:\s+(name: )?(production|infra-production)/);
  expect(dev).not.toContain("refs/heads/release");
  // The page goes to the dev Worker: never the script that deploys production's.
  expect(dev).toContain("pnpm --filter @autorouter/site run deploy:dev");
  expect(dev).not.toMatch(/@autorouter\/site run deploy$/m);
});

test("dev deploys from main only: checks, then the stack, then the page, then the check from outside", () => {
  expect(dev).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m);
  expect(dev).not.toMatch(/^ {2}pull_request/m);
  for (const name of ["checks", "infra", "deploy", "verify"]) {
    expect(job(dev, name), name).toContain("if: github.ref == 'refs/heads/main'");
  }
  expect(job(dev, "infra")).toContain("    needs: checks\n");
  expect(job(dev, "infra")).toContain("uses: ./.github/workflows/infra.yml");
  // Access is made before the page is deployed.
  const page = job(dev, "deploy");
  expect(page).toContain("needs: [checks, infra]");
  expect(page).toMatch(/^ {4}environment:\n {6}name: dev\n {6}url: https:\/\/dev\.autorouter\.dev$/m);
  expect(job(dev, "verify")).toContain("    needs: deploy\n");
});

test("dev is checked from outside with the stack's own token, read with the read-only secrets", () => {
  const verify = job(dev, "verify");
  expect(verify).toMatch(/^ {4}environment: infra-dev-ro$/m);
  for (const secret of required) expect(verify, secret).toContain(`${secret}: \${{ secrets.${secret} }}`);
  const check = verify.indexOf("bash infra/pulumi/scripts/check-dev.sh");
  expect(check).toBeGreaterThan(-1);
  // The CI token comes from the stack and is masked before the check can print anything.
  expect(verify.indexOf("::add-mask::")).toBeGreaterThan(verify.indexOf("ciAccessClientSecret --show-secrets"));
  expect(verify.indexOf("::add-mask::")).toBeLessThan(check);
});

test("the check script tests the dev stack's own hostname, with and without the token", async () => {
  const script = await here("../scripts/check-dev.sh");
  expect(script).toContain(`https://${DEV.WEB.hostnames[0]}`);
  expect(script).toContain("answers 200 without the token");
  expect(script).toContain("CF-Access-Client-Id");
});
