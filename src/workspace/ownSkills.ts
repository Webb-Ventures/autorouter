import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { homeDir } from "../util/paths.ts";
import { gitRoot, isHome } from "./root.ts";
import { mainCheckout } from "./trust.ts";

/**
 * The router's own skills: ones it indexes that live in no repository and in no
 * harness's folder.
 *
 * A skill in `~/.claude/skills` is Claude Code's, loaded into its prompt until
 * `adopt` hides it; one in `<repo>/.claude/skills` is a file in the repo. These
 * are neither. They sit under `~/.autorouter`, where only the router reads
 * them, so adding one changes no harness config and no working tree:
 *
 *   ~/.autorouter/skills/<name>/SKILL.md                  every project
 *   ~/.autorouter/project-skills/<key>/<name>/SKILL.md    one project
 */
export function sharedSkillsDir(): string {
  return join(homeDir(), ".autorouter", "skills");
}

/**
 * The project `dir` belongs to: its git root, or `dir` itself outside a repo.
 * A linked worktree is the same project as its main checkout, as it is for
 * project servers and approvals. Null in the home directory, which is no
 * project.
 */
export async function skillProjectRoot(dir: string): Promise<string | null> {
  const top = (await gitRoot(dir)) ?? resolve(dir);
  const main = await mainCheckout(top);
  if (isHome(main)) return null;
  // The harness and a shell can name one folder two ways (/tmp, /private/tmp).
  return await realpath(main).catch(() => main);
}

/** Where the skills private to `dir`'s project live; null in the home directory. */
export async function projectSkillsDir(dir: string): Promise<string | null> {
  const root = await skillProjectRoot(dir);
  return root ? join(homeDir(), ".autorouter", "project-skills", projectKey(root)) : null;
}

/**
 * A folder name for a project path: its last segment, to be readable in a
 * listing, and a digest of the whole path, since two projects can share one.
 */
export function projectKey(root: string): string {
  const name = basename(root).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "") || "project";
  return `${name}-${createHash("sha256").update(root).digest("hex").slice(0, 10)}`;
}
