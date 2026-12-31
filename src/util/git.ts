import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDir, removePath } from "./fs.ts";
import { run, which } from "./proc.ts";

/**
 * The few git operations the router needs to follow a repository: what commit a
 * branch is at, a shallow checkout of it, and a folder's tree hash. Skills
 * (workspace/skillSources.ts) and plugins (workspace/pluginSources.ts) share them.
 */
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** True for a full commit hash, which never moves, as opposed to a branch or tag. */
export function isCommit(ref: string | null | undefined): boolean {
  return Boolean(ref && COMMIT.test(ref));
}

function gitEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    // A private repository with no stored credentials must fail, not wait on
    // a prompt nobody can answer (serve has no terminal).
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
}

async function git(args: string[], timeoutMs = 120_000): Promise<string> {
  if (!which("git")) throw new Error("git is not installed, and fetching from a repository needs it.");
  const result = await run("git", args, { env: gitEnv(), timeoutMs });
  if (result.code !== 0) {
    const why = (result.stderr || result.stdout).trim().split("\n").filter(Boolean).slice(-2).join(" ");
    throw new Error(why || `git ${args[0]} exited with ${result.code}`);
  }
  return result.stdout;
}

/** The commit `ref` (or the default branch) names on the remote now. */
export async function remoteCommit(url: string, ref: string | null): Promise<string> {
  if (ref && COMMIT.test(ref)) return ref;
  const out = await git(["ls-remote", url, ...(ref ? [ref] : ["HEAD"])], 60_000);
  const refs = new Map<string, string>();
  for (const line of out.split("\n")) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha && name) refs.set(name, sha);
  }
  const wanted = ref
    ? [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`, ref]
    : ["HEAD"];
  for (const name of wanted) {
    const sha = refs.get(name);
    if (sha) return sha;
  }
  throw new Error(ref ? `no branch or tag named "${ref}"` : "the repository has no default branch");
}

export type Checkout = { dir: string; commit: string };

/**
 * A shallow copy of the repository at `ref`, in a temporary folder.
 *
 * `only` checks out one folder of it, and asks the server for that folder's
 * files alone: a plugin can be a small corner of a very large repository.
 */
export async function checkout(url: string, ref: string | null, only?: string): Promise<Checkout> {
  const dir = await mkdtemp(join(tmpdir(), "autorouter-src-"));
  try {
    await git(["init", "-q", dir]);
    await git(["-C", dir, "remote", "add", "origin", url]);
    const partial = only ? ["--filter=blob:none"] : [];
    try {
      await git(["-C", dir, "fetch", "-q", "--depth", "1", "--no-tags", ...partial, "origin", ref ?? "HEAD"]);
    } catch (err) {
      // Not every server lets a client fetch a commit by its hash.
      if (!ref || !COMMIT.test(ref)) throw err;
      await git(["-C", dir, "fetch", "-q", "--no-tags", "origin"]);
    }
    const at = ref && COMMIT.test(ref) ? ref : "FETCH_HEAD";
    if (only) {
      if (!(await git(["-C", dir, "ls-tree", at, "--", only])).trim()) throw new Error(`there is no ${only} in the repository`);
      // Written by hand: `git sparse-checkout` changed its flags between versions.
      await git(["-C", dir, "config", "core.sparseCheckout", "true"]);
      await ensureDir(join(dir, ".git", "info"));
      await writeFile(join(dir, ".git", "info", "sparse-checkout"), `/${only.replace(/[\\*?[\]]/g, "\\$&")}/\n`);
    }
    await git(["-C", dir, "-c", "advice.detachedHead=false", "checkout", "-q", at]);
    const commit = (await git(["-C", dir, "rev-parse", "HEAD"])).trim();
    return { dir, commit };
  } catch (err) {
    await removePath(dir);
    throw err;
  }
}

/** Brings in the rest of a repository that was checked out with `only`. */
export async function completeCheckout(dir: string): Promise<void> {
  // Turning the setting off is not enough: the index still marks what was left out.
  await writeFile(join(dir, ".git", "info", "sparse-checkout"), "/*\n");
  await git(["-C", dir, "read-tree", "-m", "-u", "HEAD"]);
}

/** Fetches the submodules inside `path` ("" for the whole repository), when there are any. */
export async function fetchSubmodules(dir: string, path: string): Promise<void> {
  const inside = await git(["-C", dir, "ls-tree", "-r", "HEAD", ...(path ? ["--", path] : [])]);
  if (!/^160000 /m.test(inside)) return;
  // `git submodule` reads the file from the working tree, and a sparse checkout left it out.
  if (path) await writeFile(join(dir, ".gitmodules"), await git(["-C", dir, "show", "HEAD:.gitmodules"]));
  await git(["-C", dir, "submodule", "update", "-q", "--init", "--recursive", "--depth", "1", "--", path || "."]);
}

export async function treeOf(dir: string, path: string): Promise<string> {
  return (await git(["-C", dir, "rev-parse", path ? `HEAD:${path}` : "HEAD^{tree}"])).trim();
}
