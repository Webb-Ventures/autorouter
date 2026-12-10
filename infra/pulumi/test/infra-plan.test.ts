// .github/scripts/infra-plan.mjs reads the plan `pulumi preview --save-plan` wrote, and decides
// two things for infra.yml: whether there is anything to apply, and whether the plan deletes or
// replaces something expected-deletions.json does not list. Run as the workflow runs it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = fileURLToPath(new URL("../../../.github/scripts/infra-plan.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "infra-plan-"));

const urn = (name: string) => `urn:pulumi:dev::autorouter::cloudflare:index/workersCustomDomain:WorkersCustomDomain::${name}`;

/** A plan as Pulumi saves it: each resource's steps, by URN. */
function plan(steps: Record<string, string[]>): string {
  const path = join(dir, `plan-${Math.random().toString(36).slice(2)}.json`);
  const resourcePlans = Object.fromEntries(Object.entries(steps).map(([name, list]) => [urn(name), { steps: list }]));
  writeFileSync(path, JSON.stringify({ manifest: {}, config: {}, resourcePlans }));
  return path;
}

function file(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, COMMIT: "0123456789abcdef", RUN_URL: "https://example.test/run", PREVIEW_RESULT: "success" },
  });
  return { status: result.status, out: result.stdout + result.stderr };
}

const NOTHING = file("nothing.json", JSON.stringify({ production: [], dev: [] }));

test("a plan of sames has nothing to apply; anything else has", () => {
  expect(run("delta", plan({ a: ["same"], b: ["same"] })).out).toContain("has_changes=false");
  expect(run("delta", plan({ a: ["same"], b: ["update"] })).out).toContain("has_changes=true");
  expect(run("delta", plan({ a: ["create"] })).out).toContain("has_changes=true");
  // A step this doesn't know is a change, not a same.
  expect(run("delta", plan({ a: ["some-new-op"] })).out).toContain("has_changes=true");
});

test("a plan that can't be read counts as a change, and doesn't fail the step", () => {
  for (const path of [join(dir, "missing.json"), file("junk.json", "not json"), file("empty.json", "{}")]) {
    const result = run("delta", path);
    expect(result.status, path).toBe(0);
    expect(result.out, path).toContain("has_changes=true");
  }
});

test("creates and updates pass the guard", () => {
  const result = run("guard", plan({ a: ["create"], b: ["update"], c: ["same"] }), NOTHING, "dev");
  expect(result.status).toBe(0);
});

test("a delete or a replace nobody listed is refused, by URN", () => {
  const deleted = run("guard", plan({ gone: ["delete"] }), NOTHING, "dev");
  expect(deleted.status).toBe(1);
  expect(deleted.out).toContain(`::error::The plan would delete \`${urn("gone")}\``);
  const replaced = run("guard", plan({ moved: ["create-replacement", "replace", "delete-replaced"] }), NOTHING, "dev");
  expect(replaced.status).toBe(1);
  expect(replaced.out).toContain(`would replace \`${urn("moved")}\``);
});

test("a provider's delete is a lockfile bump, not a loss: it needs an apply and no entry", () => {
  const path = join(dir, "provider.json");
  const old = "urn:pulumi:dev::autorouter::pulumi:providers:cloudflare::default_6_24_0";
  writeFileSync(path, JSON.stringify({ resourcePlans: { [old]: { steps: ["delete"] }, [`${old}1`]: { steps: ["create"] } } }));
  expect(run("guard", path, NOTHING, "dev").status).toBe(0);
  expect(run("delta", path).out).toContain("has_changes=true");
});

test("a listed delete passes, for its own stack and its own op only", () => {
  const entry = { urn: urn("gone"), op: "delete", why: "the hostname is retired" };
  const listed = file("listed.json", JSON.stringify({ production: [], dev: [entry] }));
  expect(run("guard", plan({ gone: ["delete"] }), listed, "dev").status).toBe(0);
  expect(run("guard", plan({ gone: ["delete"] }), listed, "production").status).toBe(1);
  expect(run("guard", plan({ gone: ["replace"] }), listed, "dev").status).toBe(1);
  // Left behind after it applied: a warning, not a failure.
  const unused = run("guard", plan({ gone: ["same"] }), listed, "dev");
  expect(unused.status).toBe(0);
  expect(unused.out).toContain("::warning::");
});

test("an entry with no reason is refused", () => {
  const listed = file("no-why.json", JSON.stringify({ dev: [{ urn: urn("gone"), op: "delete", why: " " }] }));
  expect(run("guard", plan({ gone: ["delete"] }), listed, "dev").status).toBe(1);
});

test("the guard fails closed on a plan or a list it can't read", () => {
  expect(run("guard", join(dir, "missing.json"), NOTHING, "dev").status).toBe(1);
  expect(run("guard", file("no-plans.json", "{}"), NOTHING, "dev").status).toBe(1);
  expect(run("guard", plan({ a: ["same"] }), join(dir, "missing-list.json"), "dev").status).toBe(1);
});

test("the committed list is one the guard can read, with both stacks", () => {
  const committed = fileURLToPath(new URL("../expected-deletions.json", import.meta.url));
  expect(Object.keys(JSON.parse(readFileSync(committed, "utf8")))).toEqual(["production", "dev"]);
  expect(run("guard", plan({ a: ["same"] }), committed, "production").status).toBe(0);
  expect(run("guard", plan({ a: ["same"] }), committed, "dev").status).toBe(0);
});

test("the export holds each change's URN and op and nothing else of the plan", () => {
  // A saved plan carries ids and state; none of it may reach what a pull request's comment reads.
  const path = join(dir, "with-state.json");
  const resourcePlans = {
    [urn("a")]: { steps: ["update"], state: { id: "ACCOUNT-ID/worker" }, goal: { inputDiff: { updates: { zoneId: "ZONE-ID" } } }, seed: "x" },
    [urn("b")]: { steps: ["same"], state: { id: "ACCOUNT-ID/other" } },
  };
  writeFileSync(path, JSON.stringify({ manifest: {}, config: { secret: "CONFIG" }, resourcePlans }));
  const out = join(dir, "changes.json");
  expect(run("export", path, out).status).toBe(0);
  const text = readFileSync(out, "utf8");
  expect(JSON.parse(text)).toEqual({ changes: [{ urn: urn("a"), op: "update" }] });
  for (const leaked of ["ACCOUNT-ID", "ZONE-ID", "CONFIG"]) expect(text).not.toContain(leaked);
  // Every other mode reads the export as it reads the plan.
  expect(run("delta", out).out).toContain("has_changes=true");
  expect(run("guard", out, NOTHING, "dev").status).toBe(0);
  expect(run("summary", out).out).toContain("1 to update");
});

test("the summary never fails, whatever it is given", () => {
  const table = run("summary", plan({ a: ["create"], b: ["same"], gone: ["delete"] }));
  expect(table.status).toBe(0);
  expect(table.out).toContain("1 to create, 1 to delete");
  expect(table.out).not.toContain("`b`");
  expect(run("summary", plan({ a: ["same"] })).out).toContain("No changes");
  expect(run("summary", join(dir, "missing.json")).status).toBe(0);
});

test("the comment opens with the stack's marker and carries the table, the refusal and the diff", () => {
  const plans = mkdtempSync(join(dir, "artifact-"));
  expect(run("export", plan({ a: ["update"], gone: ["delete"], kept: ["same"] }), join(plans, "changes.json")).status).toBe(0);
  writeFileSync(join(plans, "preview.txt"), "~ a: (update)\n- gone: (delete)\n");
  const out = join(dir, "comment.md");
  expect(run("comment", plans, NOTHING, "dev", out).status).toBe(0);
  const body = readFileSync(out, "utf8");
  expect(body.startsWith("<!-- infra-plan:dev -->\n### Infra plan / dev\n")).toBe(true);
  expect(body).toContain("at 0123456 ([run](https://example.test/run))");
  expect(body).toContain("1 to update, 1 to delete");
  expect(body).toContain("**Refused by the delete guard:**");
  expect(body).toContain("- gone: (delete)");
});

test("a preview that left nothing behind still gets a comment, and a long diff is cut to fit", () => {
  const out = join(dir, "comment-empty.md");
  expect(run("comment", mkdtempSync(join(dir, "none-")), NOTHING, "production", out).status).toBe(0);
  expect(readFileSync(out, "utf8")).toContain("The preview wrote nothing");

  const plans = mkdtempSync(join(dir, "long-"));
  writeFileSync(join(plans, "preview.txt"), `${"x".repeat(200_000)}\nthe end\n`);
  expect(run("comment", plans, NOTHING, "production", out).status).toBe(0);
  const body = readFileSync(out, "utf8");
  expect(body.length).toBeLessThan(65_536);
  expect(body).toContain("the end");
});
