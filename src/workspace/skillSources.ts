import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, readdir, readFile, rename, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { parseFrontmatter } from "../catalog/frontmatter.ts";
import { copyTree, ensureDir, exists, findByName, readText, removePath, writeText } from "../util/fs.ts";
import { run, which } from "../util/proc.ts";

/**
 * Skills that came from a git repository, and the record that keeps them
 * current.
 *
 * A skill added from GitHub (`autorouter skill add owner/repo`) or adopted from
 * `npx skills` is copied into one of the router's own skill folders
 * (workspace/ownSkills.ts) like any other, and that folder's `.sources.json`
 * remembers where it came from: the repository, the branch or tag followed,
 * the commit installed and each skill folder's git tree hash. Checking for an
 * update is then one `git ls-remote`; only a moved branch costs a shallow
 * fetch, and only a skill whose tree hash moved is rewritten.
 *
 * The file starts with a dot, so the skill walk (findByName) never reads it.
 */
export type GitSourceSpec = {
  url: string;
  /** How the source is shown: `owner/repo` for GitHub, else the URL. */
  label: string;
  /** Branch, tag or commit; null follows the remote's default branch. */
  ref: string | null;
  /** The folder in the repository to look for skills under; null is its root. */
  path: string | null;
  /** Only these skills (by name); null takes every skill found. */
  skills: string[] | null;
};

export type InstalledSkill = {
  /** The folder it was copied to, in the scope's skill folder. */
  folder: string;
  /** Its folder in the repository. */
  path: string;
  /** Git tree hash of that folder at the commit installed; "" when unknown. */
  tree: string;
  /** Digest of the copy as written (folderHash), to tell a local edit from an upstream one. */
  hash: string;
};

export type SkillSource = GitSourceSpec & {
  /** Skills of a whole-repo source the user removed, so an update does not bring them back. */
  exclude?: string[];
  commit: string | null;
  autoUpdate: boolean;
  addedAt: string;
  checkedAt: string | null;
  updatedAt: string | null;
  /** By skill name. */
  installed: Record<string, InstalledSkill>;
  /** Set for skills adopted from `npx skills`. */
  from?: "npx-skills";
};

type Manifest = { version: 1; sources: SkillSource[] };

export type SourceReport = {
  label: string;
  ref: string | null;
  added: string[];
  updated: string[];
  unchanged: string[];
  /** Skills an update left alone, and why. */
  kept: { name: string; reason: string }[];
  /** Skills no longer in the repository; their copy stays. */
  gone: string[];
  /** A commit newer than the one installed (check mode, or the commit moved to). */
  latest?: string;
  behind?: boolean;
  error?: string;
};

export function manifestPath(scopeDir: string): string {
  return join(scopeDir, ".sources.json");
}

export async function readManifest(scopeDir: string): Promise<Manifest> {
  const text = await readText(manifestPath(scopeDir));
  if (!text) return { version: 1, sources: [] };
  try {
    const data = JSON.parse(text) as Partial<Manifest>;
    return { version: 1, sources: Array.isArray(data.sources) ? data.sources : [] };
  } catch {
    return { version: 1, sources: [] };
  }
}

async function writeManifest(scopeDir: string, manifest: Manifest): Promise<void> {
  await ensureDir(scopeDir);
  await writeText(manifestPath(scopeDir), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The source a skill folder in `scopeDir` came from, if it came from one. */
export async function sourceOf(scopeDir: string, folder: string): Promise<{ source: SkillSource; name: string } | null> {
  for (const source of (await readManifest(scopeDir)).sources) {
    for (const [name, skill] of Object.entries(source.installed)) {
      if (skill.folder === folder) return { source, name };
    }
  }
  return null;
}

const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Reads what `skill add` was given as a git source, or null when it is not one.
 *
 *   owner/repo                      a GitHub repository (as `npx skills add` takes it)
 *   owner/repo/path/to/skills       a folder in it
 *   owner/repo@skill                one skill from it
 *   github:owner/repo               the same, unambiguously
 *   https://github.com/o/r/tree/<ref>/<path>   a link copied from the browser
 *   https://host/any.git, git@host:o/r.git, file:///path/repo   any git remote
 *
 * A trailing `#ref` picks a branch, tag or commit. The caller tries the
 * argument as a local path first: a folder named `owner/repo` wins.
 */
export function parseGitSource(input: string): GitSourceSpec | null {
  let s = input.trim();
  let ref: string | null = null;
  const hash = s.lastIndexOf("#");
  if (hash > 0) {
    ref = s.slice(hash + 1) || null;
    s = s.slice(0, hash);
  }

  const github = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/(tree|blob)\/([^/]+)(?:\/(.*))?)?\/?$/.exec(s);
  if (github) {
    const [, owner, repo, kind, urlRef, rest] = github;
    let path = rest ? rest.replace(/\/+$/, "") : null;
    if (kind === "blob" && path && /(^|\/)SKILL\.md$/i.test(path)) path = dirname(path) === "." ? null : dirname(path);
    return {
      url: `https://github.com/${owner}/${repo}.git`,
      label: `${owner}/${repo}`,
      ref: ref ?? urlRef ?? null,
      path: path || null,
      skills: null,
    };
  }
  if (/^(https?|ssh|git|file):\/\//.test(s) || /^[\w.-]+@[\w.-]+:/.test(s)) {
    return { url: s, label: s.replace(/^[a-z]+:\/\//, "").replace(/\.git$/, ""), ref, path: null, skills: null };
  }

  const short = s.replace(/^(github|gh):/, "");
  if (/^[.~/]/.test(short) || short.includes("\\")) return null;
  const parts = short.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  let [owner, repo] = parts as [string, string];
  let skills: string[] | null = null;
  const at = repo.indexOf("@");
  if (at > 0) {
    skills = [repo.slice(at + 1)];
    repo = repo.slice(0, at);
  }
  repo = repo.replace(/\.git$/, "");
  if (!SEGMENT.test(owner) || !SEGMENT.test(repo) || !parts.slice(2).every((p) => SEGMENT.test(p))) return null;
  return {
    url: `https://github.com/${owner}/${repo}.git`,
    label: `${owner}/${repo}`,
    ref,
    path: parts.length > 2 ? parts.slice(2).join("/") : null,
    skills,
  };
}

export function isPinned(source: Pick<SkillSource, "ref">): boolean {
  return Boolean(source.ref && COMMIT.test(source.ref));
}

const sameSource = (a: GitSourceSpec, b: GitSourceSpec) =>
  a.url === b.url && (a.ref ?? null) === (b.ref ?? null) && (a.path ?? null) === (b.path ?? null);

// ── git ────────────────────────────────────────────────────────────────────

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
  if (!which("git")) throw new Error("git is not installed, and fetching skills from a repository needs it.");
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

type Checkout = { dir: string; commit: string };

/** A shallow copy of the repository at `ref`, in a temporary folder. */
async function checkout(url: string, ref: string | null): Promise<Checkout> {
  const dir = await mkdtemp(join(tmpdir(), "autorouter-skill-src-"));
  try {
    await git(["init", "-q", dir]);
    try {
      await git(["-C", dir, "fetch", "-q", "--depth", "1", "--no-tags", url, ref ?? "HEAD"]);
    } catch (err) {
      // Not every server lets a client fetch a commit by its hash.
      if (!ref || !COMMIT.test(ref)) throw err;
      await git(["-C", dir, "fetch", "-q", "--no-tags", url]);
    }
    await git(["-C", dir, "-c", "advice.detachedHead=false", "checkout", "-q", ref && COMMIT.test(ref) ? ref : "FETCH_HEAD"]);
    const commit = (await git(["-C", dir, "rev-parse", "HEAD"])).trim();
    return { dir, commit };
  } catch (err) {
    await removePath(dir);
    throw err;
  }
}

async function treeOf(dir: string, path: string): Promise<string> {
  return (await git(["-C", dir, "rev-parse", path ? `HEAD:${path}` : "HEAD^{tree}"])).trim();
}

// ── files ──────────────────────────────────────────────────────────────────

/**
 * A digest of a folder's files: paths and contents, links followed, `.git` and
 * `node_modules` left out as copyTree leaves them. Equal for a folder and its
 * copy, so it tells whether an installed skill was edited since.
 */
export async function folderHash(dir: string): Promise<string> {
  const files: string[] = [];
  const walk = async (at: string) => {
    for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = join(at, entry.name);
      const info = await stat(full).catch(() => null);
      if (info?.isDirectory()) await walk(full);
      else if (info?.isFile()) files.push(full);
    }
  };
  await walk(dir);
  files.sort();
  const digest = createHash("sha256");
  for (const file of files) {
    digest.update(relative(dir, file).split(sep).join("/"));
    digest.update("\0");
    digest.update(await readFile(file));
    digest.update("\0");
  }
  return digest.digest("hex");
}

/**
 * Puts a copy of `from` at `dest`, replacing what is there, without a moment
 * where a session could read half of it: the copy is made beside it under
 * `.staging` (which the skill walk skips) and renamed into place.
 */
export async function installFolder(from: string, dest: string): Promise<void> {
  const staging = join(dirname(dest), ".staging");
  const tag = `${basename(dest)}-${process.pid}-${Date.now()}`;
  const next = join(staging, `${tag}.new`);
  const old = join(staging, `${tag}.old`);
  await ensureDir(staging);
  await copyTree(from, next);
  const there = await lstat(dest).catch(() => null);
  if (there) await rename(dest, old);
  await rename(next, dest);
  await removePath(old);
  await removePath(staging).catch(() => {});
  // A directory's mtime moves only when its own entries change; the skill
  // file's moves with the copy. Touch the folder too, so a running session's
  // watch sees the skill change even when only a script beside it did.
  const now = new Date();
  await utimes(dest, now, now).catch(() => {});
}

/** One path segment the skill walk will not skip: no separators, no leading dot. */
export function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").replace(/-+$/, "") || "skill";
}

type Found = { name: string; path: string; dir: string };

/** Hidden folders a repository keeps skills in, which findByName would skip. */
const HIDDEN_SKILL_DIRS = [".claude/skills", ".agents/skills", ".codex/skills", ".github/skills"];

/** The skills under `path` in a checkout. */
async function skillsIn(root: string, path: string | null): Promise<Found[]> {
  const base = join(root, path ?? "");
  const rel = (dir: string) => relative(root, dir).split(sep).join("/");
  if (!(await stat(base).catch(() => null))?.isDirectory()) {
    throw new Error(`${path} is not a folder in the repository`);
  }
  const files = [...(await exists(join(base, "SKILL.md")) ? [join(base, "SKILL.md")] : [])];
  if (!files.length) {
    files.push(...(await findByName(base, "SKILL.md", 5)));
    for (const hidden of HIDDEN_SKILL_DIRS) files.push(...(await findByName(join(base, hidden), "SKILL.md", 3)));
  }
  const dirs = [...new Set(files.map(dirname))].sort();
  // A skill that ships example skills inside it is one skill.
  const outer = dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(`${o}${sep}`)));
  const found: Found[] = [];
  for (const dir of outer) {
    const { data } = parseFrontmatter((await readText(join(dir, "SKILL.md"))) ?? "");
    const name = typeof data.name === "string" && data.name ? data.name : basename(dir);
    if (!found.some((f) => f.name === name)) found.push({ name, path: rel(dir), dir });
  }
  return found;
}

// ── locking ────────────────────────────────────────────────────────────────

/**
 * One writer per skill folder at a time. Every session's `serve` checks for
 * updates, and two of them rewriting one folder at once would race.
 * `wait: false` gives up at once (the background check: another process is
 * already doing it); otherwise it waits up to a minute.
 */
async function withLock<T>(scopeDir: string, wait: boolean, fn: () => Promise<T>): Promise<T | null> {
  await ensureDir(scopeDir);
  const file = join(scopeDir, ".sources.lock");
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const handle = await open(file, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const info = await stat(file).catch(() => null);
      // A lock left by a process that died mid-update.
      if (info && Date.now() - info.mtimeMs > 10 * 60_000) {
        await removePath(file);
        continue;
      }
      if (!wait) return null;
      if (Date.now() > deadline) throw new Error(`another autorouter process is updating ${scopeDir}; try again shortly`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    return await fn();
  } finally {
    await removePath(file);
  }
}

// ── add and update ─────────────────────────────────────────────────────────

type SyncContext = {
  scopeDir: string;
  force: boolean;
  check: boolean;
  /** Ls-remote results and checkouts, shared by the sources of one repository. */
  remotes: Map<string, Promise<string>>;
  checkouts: Map<string, Promise<Checkout>>;
  /** Folders in the scope that belong to some source, for telling a clash from an update. */
  owners: Map<string, SkillSource>;
};

const repoKey = (s: GitSourceSpec) => `${s.url}#${s.ref ?? ""}`;

function newReport(source: SkillSource): SourceReport {
  return { label: source.label, ref: source.ref, added: [], updated: [], unchanged: [], kept: [], gone: [] };
}

async function syncSource(source: SkillSource, ctx: SyncContext): Promise<SourceReport> {
  const report = newReport(source);
  const key = repoKey(source);
  if (!ctx.remotes.has(key)) ctx.remotes.set(key, remoteCommit(source.url, source.ref));
  const latest = await ctx.remotes.get(key)!;
  source.checkedAt = new Date().toISOString();
  report.latest = latest;
  report.behind = latest !== source.commit;

  const present = await Promise.all(
    Object.values(source.installed).map((s) => exists(join(ctx.scopeDir, s.folder, "SKILL.md"))),
  );
  const complete = present.every(Boolean) && (source.skills ?? []).every((n) => n in source.installed);
  if (ctx.check || (!ctx.force && !report.behind && complete)) {
    report.unchanged = Object.keys(source.installed);
    return report;
  }

  if (!ctx.checkouts.has(key)) ctx.checkouts.set(key, checkout(source.url, source.ref));
  const co = await ctx.checkouts.get(key)!;
  const all = await skillsIn(co.dir, source.path);
  const exclude = new Set(source.exclude ?? []);
  const wanted = source.skills
    ? all.filter((f) => source.skills!.includes(f.name))
    : all.filter((f) => !exclude.has(f.name));
  for (const name of source.skills ?? []) {
    if (!all.some((f) => f.name === name) && !(name in source.installed)) {
      report.kept.push({ name, reason: `no skill named "${name}" in ${source.label}${source.path ? `/${source.path}` : ""}` });
    }
  }

  for (const found of wanted) {
    const prev = source.installed[found.name];
    const folder = prev?.folder ?? safeName(found.name);
    const dest = join(ctx.scopeDir, folder);
    const tree = await treeOf(co.dir, found.path);
    const there = await exists(join(dest, "SKILL.md"));
    if (prev && there && prev.tree === tree && !ctx.force) {
      // Same content, or an npx-skills record that had no commit yet.
      prev.path = found.path;
      report.unchanged.push(found.name);
      continue;
    }
    if (prev && there && !ctx.force && prev.hash && (await folderHash(dest)) !== prev.hash) {
      report.kept.push({
        name: found.name,
        reason: `changed here since it was installed; \`autorouter skill update ${found.name} --force\` replaces it with ${source.label}'s`,
      });
      continue;
    }
    const owner = ctx.owners.get(folder);
    const clash = !prev && (owner ? owner !== source : await exists(dest));
    if (clash && !ctx.force) {
      report.kept.push({
        name: found.name,
        reason: `a skill is already in ${dest}${owner ? ` (from ${owner.label})` : ""}; pass --force to replace it`,
      });
      continue;
    }
    if (owner && owner !== source) delete owner.installed[found.name];
    await installFolder(found.dir, dest);
    source.installed[found.name] = { folder, path: found.path, tree, hash: await folderHash(dest) };
    ctx.owners.set(folder, source);
    (prev ? report.updated : report.added).push(found.name);
  }

  for (const name of Object.keys(source.installed)) {
    if (wanted.some((f) => f.name === name)) continue;
    if (all.some((f) => f.name === name)) continue; // Excluded since: left alone.
    report.gone.push(name);
    delete source.installed[name];
  }

  source.commit = co.commit;
  report.latest = co.commit;
  if (report.added.length || report.updated.length) source.updatedAt = new Date().toISOString();
  return report;
}

async function withContext<T>(
  scopeDir: string,
  manifest: Manifest,
  opts: { force?: boolean; check?: boolean },
  fn: (ctx: SyncContext) => Promise<T>,
): Promise<T> {
  const owners = new Map<string, SkillSource>();
  for (const source of manifest.sources) {
    for (const skill of Object.values(source.installed)) owners.set(skill.folder, source);
  }
  const ctx: SyncContext = {
    scopeDir,
    force: Boolean(opts.force),
    check: Boolean(opts.check),
    remotes: new Map(),
    checkouts: new Map(),
    owners,
  };
  try {
    return await fn(ctx);
  } finally {
    for (const pending of ctx.checkouts.values()) {
      await pending.then((co) => removePath(co.dir)).catch(() => {});
    }
  }
}

/**
 * Adds the skills a git source names to `scopeDir`, and records the source so
 * `updateSkillSources` can keep them current. Adding a source already recorded
 * widens it (another skill from the same repository) rather than duplicating it.
 */
export async function addGitSource(
  scopeDir: string,
  spec: GitSourceSpec,
  opts: { force?: boolean; autoUpdate?: boolean } = {},
): Promise<{ source: SkillSource; report: SourceReport }> {
  const result = await withLock(scopeDir, true, async () => {
    const manifest = await readManifest(scopeDir);
    let source = manifest.sources.find((s) => sameSource(s, spec));
    const fresh = !source;
    if (!source) {
      source = {
        ...spec,
        commit: null,
        autoUpdate: opts.autoUpdate ?? !isPinned(spec),
        addedAt: new Date().toISOString(),
        checkedAt: null,
        updatedAt: null,
        installed: {},
      };
      manifest.sources.push(source);
    } else {
      if (spec.skills === null) source.skills = null;
      else if (source.skills) source.skills = [...new Set([...source.skills, ...spec.skills])];
      if (source.exclude) source.exclude = source.exclude.filter((n) => !(spec.skills ?? []).includes(n));
      if (spec.skills === null) delete source.exclude;
      if (opts.autoUpdate !== undefined) source.autoUpdate = opts.autoUpdate;
    }
    const report = await withContext(scopeDir, manifest, { force: opts.force }, (ctx) =>
      syncSource(source!, { ...ctx, force: Boolean(opts.force) }),
    );
    if (fresh && !Object.keys(source.installed).length) {
      manifest.sources = manifest.sources.filter((s) => s !== source);
    }
    await writeManifest(scopeDir, manifest);
    return { source, report };
  });
  return result!;
}

/**
 * Checks each recorded source for a new commit and brings its skills up to it.
 *
 * `names` limits it to the sources those skills came from (or whose label
 * matches). `dueMs` is the background check: only sources that follow a
 * branch, have auto-update on and were last checked that long ago, and it
 * gives up at once when another process holds the folder. `check` only
 * reports what is behind.
 */
export async function updateSkillSources(
  scopeDir: string,
  opts: { names?: string[]; force?: boolean; check?: boolean; dueMs?: number } = {},
): Promise<SourceReport[] | null> {
  if (!(await exists(manifestPath(scopeDir)))) return [];
  const wanted = opts.names?.map((n) => n.replace(/^skill:/, ""));
  const selected = (manifest: Awaited<ReturnType<typeof readManifest>>) => {
    const now = Date.now();
    return manifest.sources.filter((s) => {
      if (wanted?.length) {
        return wanted.some((n) => n in s.installed || n === s.label || Object.values(s.installed).some((i) => i.folder === n));
      }
      if (opts.dueMs === undefined) return true;
      if (!s.autoUpdate || isPinned(s)) return false;
      return !s.checkedAt || now - Date.parse(s.checkedAt) >= opts.dueMs;
    });
  };
  // The background check asks first, without the lock. Taking it creates and
  // removes a file in the skill folder, which every running catalog watches:
  // each session's idle check used to set off a rebuild in every router.
  if (opts.dueMs !== undefined && !selected(await readManifest(scopeDir)).length) return [];
  return await withLock(scopeDir, opts.dueMs === undefined, async () => {
    const manifest = await readManifest(scopeDir);
    const sources = selected(manifest);
    if (!sources.length) return [];
    const reports = await withContext(scopeDir, manifest, opts, async (ctx) => {
      const out: SourceReport[] = [];
      for (const source of sources) {
        try {
          out.push(await syncSource(source, ctx));
        } catch (err) {
          out.push({ ...newReport(source), error: err instanceof Error ? err.message : String(err) });
        }
      }
      return out;
    });
    await writeManifest(scopeDir, manifest);
    return reports;
  });
}

/**
 * Forgets skills removed from `scopeDir`, so an update does not put them back:
 * a source that named them stops naming them, and a whole-repo source
 * excludes them. A source left with nothing is dropped.
 */
export async function forgetSkills(scopeDir: string, folders: string[]): Promise<void> {
  if (!folders.length || !(await exists(manifestPath(scopeDir)))) return;
  await withLock(scopeDir, true, async () => {
    const manifest = await readManifest(scopeDir);
    for (const source of manifest.sources) {
      for (const [name, skill] of Object.entries(source.installed)) {
        if (!folders.includes(skill.folder)) continue;
        delete source.installed[name];
        if (source.skills) source.skills = source.skills.filter((n) => n !== name);
        else source.exclude = [...new Set([...(source.exclude ?? []), name])];
      }
    }
    manifest.sources = manifest.sources.filter(
      (s) => Object.keys(s.installed).length || (s.skills === null && !s.exclude?.length),
    );
    await writeManifest(scopeDir, manifest);
  });
}

/** Records a source for skills already copied into `scopeDir` (adoption from npx skills). */
export async function recordSource(scopeDir: string, source: SkillSource): Promise<void> {
  await withLock(scopeDir, true, async () => {
    const manifest = await readManifest(scopeDir);
    const same = manifest.sources.find((s) => sameSource(s, source));
    if (same) {
      Object.assign(same.installed, source.installed);
      if (same.skills && source.skills) same.skills = [...new Set([...same.skills, ...source.skills])];
      else same.skills = null;
    } else {
      manifest.sources.push(source);
    }
    await writeManifest(scopeDir, manifest);
  });
}

/** Removes the record of the skills in `folders` entirely, as if they were never added. */
export async function dropSources(scopeDir: string, folders: string[]): Promise<void> {
  if (!folders.length || !(await exists(manifestPath(scopeDir)))) return;
  await withLock(scopeDir, true, async () => {
    const manifest = await readManifest(scopeDir);
    for (const source of manifest.sources) {
      for (const [name, skill] of Object.entries(source.installed)) {
        if (folders.includes(skill.folder)) delete source.installed[name];
      }
    }
    manifest.sources = manifest.sources.filter((s) => Object.keys(s.installed).length);
    await writeManifest(scopeDir, manifest);
  });
}
