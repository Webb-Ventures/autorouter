import { lstat, readdir, readlink, realpath, rename, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { parseFrontmatter } from "../catalog/frontmatter.ts";
import { copyTree, ensureDir, exists, readText, removePath, writeText } from "../util/fs.ts";
import { envClaudeDir, homeDir } from "../util/paths.ts";
import { sharedSkillsDir } from "./ownSkills.ts";
import { dropSources, folderHash, installFolder, recordSource, safeName, type SkillSource } from "./skillSources.ts";

/**
 * Adopting what `npx skills` (vercel-labs/skills) installed globally.
 *
 * That installer keeps one copy of each skill in `~/.agents/skills/<name>` and
 * links it into the skill folder of every agent the user picked, often a dozen
 * of them, each of which then lists the skill in every prompt. Its lock file,
 * `~/.agents/.skill-lock.json`, records where each came from: the repository,
 * the skill's path in it and the git tree hash of its folder.
 *
 * Adoption moves the skill into the router's own shared folder, keeps that
 * source so `autorouter skill update` (and serve's background check) can keep
 * it current, and takes away the copies and links the installer made, along
 * with its lock entry, so `npx skills update` does not put them back. All of
 * that is saved first under `~/.autorouter/adopted/npx-skills/<time>` and
 * `autorouter skill adopt --restore` puts it back.
 *
 * Project installs (a repo's `.agents/skills` and `skills-lock.json`) are files
 * in the repository, shared with whoever clones it, and are left alone; the
 * router already indexes those folders.
 */
export type NpxLockEntry = {
  source: string;
  sourceType: string;
  sourceUrl?: string;
  ref?: string;
  commit?: string;
  skillPath?: string;
  skillName?: string;
  skillFolderHash?: string;
  installMode?: string;
  [key: string]: unknown;
};

type NpxLock = { version?: number; skills?: Record<string, NpxLockEntry>; [key: string]: unknown };

export type NpxSkill = {
  /** Its key in the lock file, which is also its folder name. */
  name: string;
  entry: NpxLockEntry;
  /** The installer's own copy; null when none is left on disk. */
  dir: string | null;
  /** Links in agent folders that lead to that copy. */
  links: string[];
  /** Copies in agent folders with the same files (the installer's copy mode). */
  copies: string[];
  /** Whether the source is a git repository the router can update it from. */
  updatable: boolean;
};

/** The global lock file, where the installer puts it. */
export function npxLockPath(): string {
  // XDG_STATE_HOME points outside a test sandbox; there, only the home inside it counts.
  const xdg = process.env.AUTOROUTER_HOME ? undefined : process.env.XDG_STATE_HOME?.trim();
  return xdg ? join(xdg, "skills", ".skill-lock.json") : join(homeDir(), ".agents", ".skill-lock.json");
}

function canonicalDir(): string {
  return join(homeDir(), ".agents", "skills");
}

/**
 * Every global agent skill folder the installer can link into (its
 * src/agents/definitions.ts). A folder that is missing costs one failed lstat.
 */
export function agentSkillDirs(): string[] {
  const home = homeDir();
  const sandboxed = Boolean(process.env.AUTOROUTER_HOME);
  const env = (name: string, fallback: string) => {
    const v = sandboxed ? undefined : process.env[name]?.trim();
    return v && isAbsolute(v) ? v : join(home, fallback);
  };
  const configHome = env("XDG_CONFIG_HOME", ".config");
  const rel = [
    ".adal", ".aider-desk", ".astrbot/data", ".augment", ".bob", ".codeartsdoer", ".codebuddy",
    ".codeium/windsurf", ".codemaker", ".codestudio", ".codex", ".commandcode", ".config/crush",
    ".config/kimchi/harness", ".continue", ".copilot", ".cursor", ".deepagents/agent", ".factory",
    ".firebender", ".forge", ".gemini/config", ".gemini", ".iflow", ".inferencesh", ".jazz", ".junie",
    ".kilo", ".kiro", ".kode", ".lingma", ".mcpjam", ".minimax", ".moxby", ".mux", ".neovate", ".ona",
    ".openclaw", ".openhands", ".pi/agent", ".pochi", ".posit/assistant", ".qoder-cn", ".qoder", ".qwen",
    ".roo", ".rovodev", ".snowflake/cortex", ".tabnine/agent", ".terramind", ".tinycloud", ".trae-cn",
    ".trae", ".zcode", ".zencoder",
  ].map((d) => join(home, d, "skills"));
  return [
    envClaudeDir() ? join(envClaudeDir()!, "skills") : join(home, ".claude", "skills"),
    ...rel,
    join(configHome, "agents", "skills"),
    join(configHome, "devin", "skills"),
    join(configHome, "goose", "skills"),
    join(configHome, "opencode", "skills"),
    join(env("AUTOHAND_HOME", ".autohand"), "skills"),
    join(env("GROK_HOME", ".grok"), "skills"),
    join(env("HERMES_HOME", ".hermes"), "skills"),
    join(env("VIBE_HOME", ".vibe"), "skills"),
  ];
}

async function readLock(): Promise<{ file: string; text: string | null; lock: NpxLock }> {
  const file = npxLockPath();
  const text = await readText(file);
  if (!text) return { file, text, lock: { skills: {} } };
  try {
    return { file, text, lock: JSON.parse(text) as NpxLock };
  } catch {
    throw new Error(`${file} is not valid JSON, so the skills npx skills installed cannot be read.`);
  }
}

/** Git-backed source types; the rest (local folders, well-known URLs) have nothing to fetch with git. */
const GIT_TYPES = new Set(["github", "gitlab", "git"]);

/** What `npx skills` installed globally, and where its copies and links are. */
export async function findNpxSkills(): Promise<{ lockFile: string; skills: NpxSkill[] }> {
  const { file, lock } = await readLock();
  const entries = Object.entries(lock.skills ?? {});
  if (!entries.length) return { lockFile: file, skills: [] };

  // Real folder per agent dir, so a dir that is itself a link to
  // ~/.agents/skills (Codex's, often) is looked at once.
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const dir of [canonicalDir(), ...agentSkillDirs()]) {
    const real = await realpath(dir).catch(() => null);
    if (!real || seen.has(real)) continue;
    seen.add(real);
    dirs.push(dir);
  }

  const skills: NpxSkill[] = [];
  for (const [name, entry] of entries) {
    const canonical = join(canonicalDir(), name);
    let dir: string | null = (await exists(join(canonical, "SKILL.md"))) ? canonical : null;
    const realCanonical = dir ? await realpath(dir) : null;
    const links: string[] = [];
    const copies: string[] = [];
    let hash: string | null = null;
    for (const agentDir of dirs) {
      const at = join(agentDir, name);
      const info = await lstat(at).catch(() => null);
      if (!info) continue;
      const real = await realpath(at).catch(() => null);
      if (!real) continue;
      if (info.isSymbolicLink()) {
        if (realCanonical && real === realCanonical) links.push(at);
        continue;
      }
      if (realCanonical && real === realCanonical) continue; // The canonical copy itself.
      if (!info.isDirectory() || !(await exists(join(at, "SKILL.md")))) continue;
      if (!dir) {
        // Copy mode with no canonical folder: the first copy stands for it.
        dir = at;
        continue;
      }
      hash ??= await folderHash(dir);
      if ((await folderHash(at)) === hash) copies.push(at);
    }
    skills.push({
      name,
      entry,
      dir,
      links,
      copies,
      updatable: GIT_TYPES.has(entry.sourceType) && Boolean(entry.sourceUrl),
    });
  }
  return { lockFile: file, skills };
}

export type AdoptedNpxSkill = {
  name: string;
  id: string;
  path: string;
  source: string | null;
  /** The installer's copy, and the agent-folder links and copies, taken away. */
  removed: string[];
};

type Backup = {
  lockFile: string;
  skills: {
    name: string;
    entry: NpxLockEntry;
    /** Where the installer's copy was, and where it is saved. */
    dir: string | null;
    saved: string | null;
    links: { path: string; target: string }[];
    copies: string[];
    /** The router's copy, removed again by --restore. */
    folder: string;
  }[];
};

function backupRoot(): string {
  return join(homeDir(), ".autorouter", "adopted", "npx-skills");
}

/** Moves a folder, or copies it and removes the original when it is on another disk. */
async function move(from: string, to: string): Promise<void> {
  await ensureDir(dirname(to));
  try {
    await rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await copyTree(from, to);
    await removePath(from);
  }
}

export async function adoptNpxSkills(
  opts: { names?: string[]; dryRun?: boolean; force?: boolean } = {},
): Promise<{
  lockFile: string;
  adopted: AdoptedNpxSkill[];
  skipped: { name: string; reason: string }[];
  backup: string | null;
}> {
  const { lockFile, skills } = await findNpxSkills();
  const wanted = opts.names?.map((n) => n.replace(/^skill:/, ""));
  const store = sharedSkillsDir();
  const adopted: AdoptedNpxSkill[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const backup: Backup = { lockFile, skills: [] };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(backupRoot(), stamp);

  for (const name of wanted ?? []) {
    if (!skills.some((s) => s.name === name)) skipped.push({ name, reason: `npx skills has no global skill named "${name}"` });
  }

  for (const skill of skills) {
    if (wanted?.length && !wanted.includes(skill.name)) continue;
    if (!skill.dir) {
      skipped.push({ name: skill.name, reason: "in the lock file, but no copy of it is on disk" });
      continue;
    }
    const { data } = parseFrontmatter((await readText(join(skill.dir, "SKILL.md"))) ?? "");
    const skillName = typeof data.name === "string" && data.name ? data.name : skill.name;
    const folder = safeName(skillName);
    const dest = join(store, folder);
    if ((await exists(dest)) && !opts.force) {
      skipped.push({ name: skill.name, reason: `${dest} already exists; pass --force to replace it` });
      continue;
    }
    const removed = [skill.dir, ...skill.links, ...skill.copies];
    const source = skill.updatable ? skill.entry.source : null;
    adopted.push({ name: skill.name, id: `skill:${skillName}`, path: dest, source, removed });
    if (opts.dryRun) continue;

    await installFolder(skill.dir, dest);
    if (skill.updatable) {
      const path = skill.entry.skillPath ? dirname(skill.entry.skillPath) : ".";
      const record: SkillSource = {
        url: skill.entry.sourceUrl!,
        label: skill.entry.source,
        ref: skill.entry.ref ?? null,
        path: path === "." ? null : path,
        skills: [skillName],
        commit: skill.entry.commit ?? null,
        autoUpdate: true,
        addedAt: new Date().toISOString(),
        checkedAt: null,
        updatedAt: null,
        installed: {
          [skillName]: {
            folder,
            path: path === "." ? "" : path,
            tree: skill.entry.skillFolderHash ?? "",
            hash: await folderHash(dest),
          },
        },
        from: "npx-skills",
      };
      await recordSource(store, record);
    }

    // Save, then take away. Links are recorded by what they say, not where
    // they lead, so a relative link is put back relative.
    // The installer's "link" mode makes ~/.agents/skills/<name> a link to the
    // skill's own source folder, which is the user's and stays where it is:
    // only the link goes.
    const viaLink = Boolean((await lstat(skill.dir))?.isSymbolicLink());
    const linkPaths = viaLink ? [skill.dir, ...skill.links] : skill.links;
    const links = await Promise.all(linkPaths.map(async (path) => ({ path, target: await readlink(path) })));
    for (const path of linkPaths) await removePath(path);
    for (const [i, path] of skill.copies.entries()) {
      await move(path, join(backupDir, "copies", skill.name, String(i)));
    }
    const saved = viaLink ? null : join(backupDir, "skills", skill.name);
    if (saved) await move(skill.dir, saved);
    backup.skills.push({
      name: skill.name,
      entry: skill.entry,
      dir: viaLink ? null : skill.dir,
      saved,
      links,
      copies: skill.copies,
      folder,
    });
  }

  if (opts.dryRun || !backup.skills.length) return { lockFile, adopted, skipped, backup: null };

  // The lock file last, read again: the installer may have written it meanwhile.
  const { text, lock } = await readLock();
  if (text !== null) await writeText(join(backupDir, "skill-lock.json"), text);
  for (const s of backup.skills) delete lock.skills?.[s.name];
  await writeText(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  await writeText(join(backupDir, "restore.json"), `${JSON.stringify(backup, null, 2)}\n`);
  return { lockFile, adopted, skipped, backup: backupDir };
}

/**
 * Undoes the most recent adoption: puts the installer's copies, links and lock
 * entries back, and takes the router's copies away. Anything that has since
 * reappeared where it would go is left as it is, and reported.
 */
export async function restoreNpxSkills(): Promise<{
  backup: string | null;
  restored: string[];
  notes: string[];
}> {
  const root = backupRoot();
  const stamps = (await readdir(root).catch(() => [] as string[])).sort().reverse();
  let dir: string | null = null;
  for (const stamp of stamps) {
    if (await exists(join(root, stamp, "restore.json"))) {
      dir = join(root, stamp);
      break;
    }
  }
  if (!dir) return { backup: null, restored: [], notes: [] };
  const backup = JSON.parse((await readText(join(dir, "restore.json"))) ?? "{}") as Backup;
  const restored: string[] = [];
  const notes: string[] = [];
  const store = sharedSkillsDir();

  for (const skill of backup.skills ?? []) {
    if (skill.dir && skill.saved && (await exists(skill.saved))) {
      if (await exists(skill.dir)) notes.push(`${skill.dir} exists again; left it, and the saved copy in ${skill.saved}`);
      else await move(skill.saved, skill.dir);
    }
    for (const [i, path] of skill.copies.entries()) {
      const saved = join(dir, "copies", skill.name, String(i));
      if (!(await exists(saved))) continue;
      if (await exists(path)) notes.push(`${path} exists again; left it`);
      else await move(saved, path);
    }
    for (const link of skill.links) {
      if (await lstat(link.path).catch(() => null)) {
        notes.push(`${link.path} exists again; left it`);
        continue;
      }
      await ensureDir(dirname(link.path));
      await symlink(link.target, link.path);
    }
    await removePath(join(store, skill.folder));
    restored.push(skill.name);
  }
  await dropSources(store, (backup.skills ?? []).map((s) => s.folder));

  const { lock } = await readLock();
  lock.skills ??= {};
  for (const skill of backup.skills ?? []) lock.skills[skill.name] ??= skill.entry;
  if (backup.skills?.length) {
    lock.version ??= 3;
    await ensureDir(dirname(backup.lockFile));
    await writeText(backup.lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  }
  await rename(join(dir, "restore.json"), join(dir, "restored.json"));
  return { backup: dir, restored, notes };
}

/** How many skills npx skills has installed globally that the router could adopt. */
export async function countNpxSkills(): Promise<number> {
  try {
    const { skills } = await findNpxSkills();
    return skills.filter((s) => s.dir).length;
  } catch {
    return 0;
  }
}
