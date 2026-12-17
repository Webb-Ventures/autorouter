#!/usr/bin/env node
// Reads the plan `pulumi preview --save-plan` wrote, for .github/workflows/infra.yml. The apply
// is held to that file (`pulumi up --plan`), so what these print is what would run.
//
//   node infra-plan.mjs delta   <plan>                       has_changes, for the apply's `if`
//   node infra-plan.mjs summary <plan>                       a table, for the run's summary
//   node infra-plan.mjs guard   <plan> <expected.json> <stack>
//   node infra-plan.mjs export  <plan.json> <changes.json>   what the plan changes, and no more
//   node infra-plan.mjs comment <dir> <expected.json> <stack> <out.md>
//
// A saved plan holds each resource's id in the clear, and the Worker's id here is made of the
// Cloudflare account id, which this public repository keeps secret. So the plan itself is only
// uploaded encrypted, and `export` writes what may be read by anyone: each changed resource's
// URN and what happens to it. <plan> is either file; `comment` reads the exported one.
//
// `delta` fails open (an unreadable plan counts as a change: a needless apply costs an approval,
// a skipped one leaves the stack behind its branch). `guard` fails closed: a plan that can't be
// read is not permission to delete. `summary` and `comment` never fail a run.
//
// Node's own modules only: the comment job runs this with nothing installed.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Steps that mean the resource is replaced, whatever else is in the list. */
const REPLACE = ["replace", "create-replacement", "delete-replaced", "read-replacement", "import-replacement", "discard-replaced"];
const MARK = { create: "+", update: "~", replace: "+-", delete: "-", import: "=" };
/** GitHub refuses a comment over 65,536 characters. */
const COMMENT_LIMIT = 60000;

/** One word for what a resource's steps do to it. An op this doesn't know still counts as a change. */
function opOf(steps) {
  const all = Array.isArray(steps) ? steps : [];
  if (all.some((step) => REPLACE.includes(step))) return "replace";
  if (all.includes("delete") || all.includes("discard")) return "delete";
  for (const op of ["create", "import", "update"]) if (all.includes(op)) return op;
  return all.find((step) => step !== "same") ?? "same";
}

/** A row's type and name, from its URN. */
function row(urn, op) {
  const [, , type = "", name = urn] = urn.split("::");
  return { urn, type: type.split("$").at(-1), name, op };
}

/**
 * Every resource a plan changes: [{ urn, type, name, op }]. Takes the plan Pulumi saved or the
 * file `export` wrote from it, and throws on anything else.
 */
function changes(path) {
  const file = JSON.parse(readFileSync(path, "utf8"));
  if (Array.isArray(file?.changes)) {
    return file.changes.map((change) => {
      if (typeof change?.urn !== "string" || typeof change.op !== "string") throw new Error("not a list of changes");
      return row(change.urn, change.op);
    });
  }
  const resources = file?.resourcePlans;
  if (!resources || typeof resources !== "object" || Array.isArray(resources)) {
    throw new Error("not a Pulumi plan: no resourcePlans");
  }
  return Object.entries(resources)
    .map(([urn, resource]) => row(urn, opOf(resource?.steps)))
    .filter((change) => change.op !== "same")
    .sort((a, b) => a.urn.localeCompare(b.urn));
}

/**
 * Deletes and replaces the plan makes that expected-deletions.json doesn't list for the stack,
 * entries the plan doesn't use, and entries that are malformed. An entry is
 * { urn, op: "delete" | "replace", why }.
 */
function guard(rows, expectedPath, stack) {
  const entries = JSON.parse(readFileSync(expectedPath, "utf8"))?.[stack] ?? [];
  if (!Array.isArray(entries)) throw new Error(`expected-deletions.json: "${stack}" must be a list`);
  const invalid = entries.filter(
    (entry) => !entry?.urn || !["delete", "replace"].includes(entry.op) || typeof entry.why !== "string" || !entry.why.trim(),
  );
  // A provider is configuration in state, not something in Cloudflare: an SDK names its default
  // provider for its version, so a lockfile bump deletes the old one. Never listed.
  const destructive = rows.filter(
    (change) => (change.op === "delete" || change.op === "replace") && !change.type.startsWith("pulumi:providers:"),
  );
  const listed = (change) => entries.some((entry) => entry?.urn === change.urn && entry.op === change.op);
  return {
    unexpected: destructive.filter((change) => !listed(change)),
    unused: entries.filter((entry) => !destructive.some((change) => change.urn === entry?.urn && change.op === entry.op)),
    invalid,
  };
}

function table(rows) {
  if (rows.length === 0) return "No changes: the stack already matches this commit.";
  const counts = {};
  for (const change of rows) counts[change.op] = (counts[change.op] ?? 0) + 1;
  const order = [...Object.keys(MARK), ...Object.keys(counts)].filter((op, at, all) => op in counts && all.indexOf(op) === at);
  const totals = order.map((op) => `${counts[op]} to ${op}`).join(", ");
  const lines = rows.map((change) => `| \`${MARK[change.op] ?? "?"}\` ${change.op} | \`${change.name}\` | \`${change.type}\` |`);
  return [`**${totals}**`, "", "| | Resource | Type |", "| --- | --- | --- |", ...lines].join("\n");
}

function refusals({ unexpected, invalid }) {
  return [
    ...unexpected.map((change) => `The plan would ${change.op} \`${change.urn}\`, which infra/pulumi/expected-deletions.json does not list.`),
    ...invalid.map((entry) => `expected-deletions.json: an entry needs a urn, an op of "delete" or "replace", and a why: ${JSON.stringify(entry)}`),
  ];
}

const [mode, ...args] = process.argv.slice(2);

if (mode === "delta") {
  let hasChanges = true;
  try {
    hasChanges = changes(args[0]).length > 0;
  } catch (error) {
    console.log(`::warning::The plan could not be read (${error.message}), so it counts as a change.`);
  }
  console.log(`has_changes=${hasChanges}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `has_changes=${hasChanges}\n`);
} else if (mode === "summary") {
  let body;
  try {
    body = table(changes(args[0]));
  } catch (error) {
    body = `The plan could not be read: ${error.message}`;
  }
  console.log(body);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Infra plan / ${process.env.PULUMI_STACK ?? "stack"}\n\n${body}\n\n`);
  }
} else if (mode === "guard") {
  const [planPath, expectedPath, stack] = args;
  let result;
  try {
    result = guard(changes(planPath), expectedPath, stack);
  } catch (error) {
    console.log(`::error::The delete guard could not read the plan or expected-deletions.json: ${error.message}`);
    process.exit(1);
  }
  for (const entry of result.unused) {
    console.log(`::warning::expected-deletions.json lists a ${entry.op} of ${entry.urn} that this plan does not make: remove it once it has applied.`);
  }
  const refused = refusals(result);
  for (const line of refused) console.log(`::error::${line}`);
  if (refused.length > 0) {
    console.log('Add { "urn", "op", "why" } under the stack in infra/pulumi/expected-deletions.json if it is meant.');
    process.exit(1);
  }
  console.log("No delete or replace that expected-deletions.json does not list.");
} else if (mode === "export") {
  const [planPath, out] = args;
  const rows = changes(planPath).map(({ urn, op }) => ({ urn, op }));
  writeFileSync(out, `${JSON.stringify({ changes: rows }, null, 2)}\n`);
} else if (mode === "comment") {
  const [dir, expectedPath, stack, out] = args;
  const { COMMIT = "", RUN_URL = "", PREVIEW_RESULT = "" } = process.env;
  const changesPath = join(dir, "changes.json");
  const textPath = join(dir, "preview.txt");
  const parts = [`<!-- infra-plan:${stack} -->`, `### Infra plan / ${stack}`, ""];
  const at = `at ${COMMIT.slice(0, 7)} ([run](${RUN_URL}))`;
  parts.push(
    PREVIEW_RESULT === "success" ? `What \`pulumi up\` would change ${at}:` : `**The preview failed** ${at}. Nothing can apply from it.`,
    "",
  );
  if (existsSync(changesPath)) {
    try {
      const rows = changes(changesPath);
      parts.push(table(rows), "");
      const refused = refusals(guard(rows, expectedPath, stack));
      if (refused.length > 0) parts.push("**Refused by the delete guard:**", "", ...refused.map((line) => `- ${line}`), "");
    } catch (error) {
      parts.push(`The plan could not be read: ${error.message}`, "");
    }
  }
  const text = existsSync(textPath) ? readFileSync(textPath, "utf8").trimEnd() : "";
  if (text) {
    const room = COMMENT_LIMIT - parts.join("\n").length;
    const shown = text.length > room ? `… (the start is cut: the run has all of it)\n${text.slice(-room)}` : text;
    parts.push("<details><summary>The full diff</summary>", "", "```", shown, "```", "", "</details>");
  } else {
    parts.push("The preview wrote nothing: see the run.");
  }
  writeFileSync(out, `${parts.join("\n")}\n`);
} else {
  console.error("usage: infra-plan.mjs delta|summary|guard|export|comment ...");
  process.exit(2);
}
