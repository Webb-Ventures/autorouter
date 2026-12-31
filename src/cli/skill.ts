import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { parseFrontmatter } from "../catalog/frontmatter.ts";
import { copyTree, ensureDir, exists, findByName, linkTarget, linkTo, readText, removePath, writeText } from "../util/fs.ts";
import { absPath, homeDir } from "../util/paths.ts";
import { projectSkillsDir, sharedSkillsDir, skillProjectRoot } from "../workspace/ownSkills.ts";
import {
  addGitSource,
  dropSources,
  forgetSkills,
  isPinned,
  parseGitSource,
  readManifest,
  safeName,
  updateSkillSources,
  type SourceReport,
} from "../workspace/skillSources.ts";
import { adoptNpxSkills, findNpxSkills, restoreNpxSkills } from "../workspace/npxSkills.ts";
import { projectFlag } from "./project.ts";

/**
 * `autorouter skill …`: the router's own skills (workspace/ownSkills.ts).
 *
 * Everything here reads and writes under `~/.autorouter` only. That is the
 * point of the command: a skill can be shared with every project, or kept to
 * one, without a file appearing in a repo or a line in a harness's settings.
 */
export type SkillScope =
  | { kind: "shared"; dir: string }
  | { kind: "project"; dir: string; root: string };

export type OwnSkill = {
  name: string;
  id: string;
  description: string;
  scope: SkillScope["kind"];
  /** What `remove` deletes: the skill's folder, or its file when it has none. */
  path: string;
  file: string;
  /** For a linked skill, where the original is. */
  linkedTo?: string;
  /** For a skill from a git repository, which one (and the branch or tag it follows). */
  source?: string;
  /** False when that source is pinned or has auto-update off. */
  autoUpdate?: boolean;
};

export type AddedSkill = OwnSkill & {
  replaced: boolean;
  /** From a repository, and already here at its latest. */
  current?: boolean;
  warning?: string;
};

/** The shared store, or with a directory the store of the project it is in. */
export async function skillScope(project: string | null): Promise<SkillScope> {
  if (!project) return { kind: "shared", dir: sharedSkillsDir() };
  const root = await skillProjectRoot(project);
  const dir = await projectSkillsDir(project);
  if (!root || !dir) {
    throw new Error("The home directory is not a project. Leave out --project to share the skill with every project.");
  }
  return { kind: "project", dir, root };
}

export async function listOwnSkills(scope: SkillScope): Promise<OwnSkill[]> {
  const out: OwnSkill[] = [];
  const fromGit = new Map<string, { source: string; autoUpdate: boolean }>();
  for (const src of (await readManifest(scope.dir)).sources) {
    for (const skill of Object.values(src.installed)) {
      fromGit.set(skill.folder, {
        source: `${src.label}${src.path ? `/${src.path}` : ""}${src.ref ? `#${src.ref}` : ""}`,
        autoUpdate: src.autoUpdate && !isPinned(src),
      });
    }
  }
  for (const file of await findByName(scope.dir, "SKILL.md")) {
    const meta = await readMeta(file);
    if (!meta) continue;
    const folder = dirname(file);
    const path = folder === scope.dir ? file : folder;
    const name = meta.name ?? basename(folder);
    const linkedTo = (await linkTarget(path)) ?? (await linkTarget(file)) ?? undefined;
    const git = folder === scope.dir ? undefined : fromGit.get(basename(folder));
    out.push({
      name,
      id: `skill:${name}`,
      description: meta.description ?? "",
      scope: scope.kind,
      path,
      file,
      ...(linkedTo ? { linkedTo } : {}),
      ...(git ?? {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

type Source = { name: string | undefined; fallback: string; dir: string | null; file: string; description?: string };

/**
 * The skills a path names: a folder holding a SKILL.md, a folder of such
 * folders (a personal skills repo, say), or a single Markdown file.
 */
async function readSources(path: string): Promise<Source[]> {
  const info = await stat(path).catch(() => null);
  if (!info) throw new Error(`${path}: no such file or folder.`);
  const one = async (dir: string | null, file: string): Promise<Source> => {
    const meta = await readMeta(file);
    return {
      name: meta?.name,
      description: meta?.description,
      fallback: dir ? basename(dir) : basename(file).replace(/\.md$/i, ""),
      dir,
      file,
    };
  };
  if (info.isFile()) {
    if (!/\.md$/i.test(path)) {
      throw new Error(`${path} is not a skill. Give a folder holding a SKILL.md, or a Markdown file.`);
    }
    return [await one(basename(path) === "SKILL.md" ? dirname(path) : null, path)];
  }
  const files = await findByName(path, "SKILL.md", 1);
  if (!files.length) throw new Error(`${path} holds no SKILL.md, and neither does any folder directly inside it.`);
  const own = files.find((f) => dirname(f) === path);
  return own ? [await one(path, own)] : await Promise.all(files.map((f) => one(dirname(f), f)));
}

export type SkillAddOpts = {
  project?: string | null;
  link?: boolean;
  force?: boolean;
  cwd?: string;
  /** Git sources: only these skills from the repository. */
  skills?: string[];
  /** Git sources: the branch, tag or commit to follow. */
  ref?: string;
  /** Git sources: false never updates them in the background. */
  autoUpdate?: boolean;
};

/**
 * Adds skills from local paths or git repositories. An argument that exists on
 * disk is a path; otherwise it is read as a repository (parseGitSource).
 */
export async function runSkillAdd(
  paths: string[],
  opts: SkillAddOpts = {},
): Promise<{ scope: SkillScope; added: AddedSkill[]; failed: { source: string; reason: string }[] }> {
  const scope = await skillScope(opts.project ?? null);
  const added: AddedSkill[] = [];
  const failed: { source: string; reason: string }[] = [];

  for (const given of paths) {
    const path = absPath(given, opts.cwd);
    const git = (await exists(path)) ? null : parseGitSource(given);
    if (git) {
      if (opts.link) {
        failed.push({ source: given, reason: "--link needs a folder on this machine; a repository's skills are copied." });
        continue;
      }
      if (opts.ref) git.ref = opts.ref;
      if (opts.skills?.length) git.skills = [...new Set([...(git.skills ?? []), ...opts.skills])];
      try {
        const { source, report } = await addGitSource(scope.dir, git, { force: opts.force, autoUpdate: opts.autoUpdate });
        for (const name of [...report.added, ...report.updated, ...report.unchanged]) {
          const skill = source.installed[name];
          if (!skill) continue;
          const file = join(scope.dir, skill.folder, "SKILL.md");
          const meta = await readMeta(file);
          added.push({
            name,
            id: `skill:${name}`,
            description: meta?.description ?? "",
            scope: scope.kind,
            path: join(scope.dir, skill.folder),
            file,
            source: source.label,
            autoUpdate: source.autoUpdate && !isPinned(source),
            replaced: report.updated.includes(name),
            ...(report.unchanged.includes(name) ? { current: true } : {}),
            ...(meta?.description
              ? {}
              : { warning: `skill:${name} has no description in its frontmatter, so a search has only its name to match.` }),
          });
        }
        for (const k of report.kept) failed.push({ source: `${given} (${k.name})`, reason: k.reason });
        if (!added.length && !report.kept.length) {
          failed.push({ source: given, reason: `no SKILL.md found in ${git.label}${git.path ? `/${git.path}` : ""}` });
        }
      } catch (err) {
        failed.push({ source: given, reason: `${git.label}: ${err instanceof Error ? err.message : String(err)}` });
      }
      continue;
    }
    let sources: Source[];
    try {
      sources = await readSources(path);
    } catch (err) {
      failed.push({ source: given, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    for (const source of sources) {
      try {
        added.push(await place(source, scope, opts));
      } catch (err) {
        failed.push({ source: source.dir ?? source.file, reason: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return { scope, added, failed };
}

async function place(
  source: Source,
  scope: SkillScope,
  opts: { link?: boolean; force?: boolean },
): Promise<AddedSkill> {
  // The folder is named for the skill, which is also the name a skill without
  // one in its frontmatter gets (see readSkill).
  const folder = safeName(source.name ?? source.fallback);
  const name = source.name ?? folder;
  const dest = join(scope.dir, folder);

  const origin = await realpath(source.dir ?? source.file);
  const store = await realpath(scope.dir).catch(() => scope.dir);
  if (origin === store || origin.startsWith(`${store}${sep}`)) {
    throw new Error(`${source.dir ?? source.file} is already one of the router's skills here.`);
  }

  const same = (await listOwnSkills(scope)).filter((s) => s.name === name || s.path === dest);
  const taken = same.length > 0 || (await exists(dest));
  if (taken && !opts.force) {
    throw new Error(`skill:${name} is already in ${tilde(scope.dir)}. Pass --force to replace it.`);
  }
  for (const old of same) await removePath(old.path);
  // Also clears a link left pointing at a folder that has since gone.
  await removePath(dest);
  // What replaced a skill from a repository is no longer that repository's to update.
  await dropSources(scope.dir, [basename(dest), ...same.map((o) => basename(o.path))]);

  await ensureDir(scope.dir);
  if (opts.link && source.dir) {
    await linkTo(origin, dest);
  } else if (opts.link) {
    await ensureDir(dest);
    await linkTo(origin, join(dest, "SKILL.md"));
  } else if (source.dir) {
    await copyTree(origin, dest);
  } else {
    await ensureDir(dest);
    await writeText(join(dest, "SKILL.md"), (await readText(source.file)) ?? "");
  }

  return {
    name,
    id: `skill:${name}`,
    description: source.description ?? "",
    scope: scope.kind,
    path: dest,
    file: join(dest, "SKILL.md"),
    ...(opts.link ? { linkedTo: origin } : {}),
    replaced: taken,
    ...(source.description
      ? {}
      : { warning: `skill:${name} has no description in its frontmatter, so a search has only its name to match.` }),
  };
}

export async function runSkillRemove(
  names: string[],
  opts: { project?: string | null } = {},
): Promise<{ scope: SkillScope; removed: OwnSkill[]; missing: { name: string; hint?: string }[] }> {
  const scope = await skillScope(opts.project ?? null);
  const removed: OwnSkill[] = [];
  const missing: { name: string; hint?: string }[] = [];
  for (const raw of names) {
    const name = raw.replace(/^skill:/, "");
    const found = (await listOwnSkills(scope)).filter((s) => s.name === name || basename(s.path) === name);
    if (!found.length) {
      missing.push({ name, hint: await elsewhere(name, scope) });
      continue;
    }
    for (const skill of found) {
      await removePath(skill.path);
      removed.push(skill);
    }
  }
  await forgetSkills(
    scope.dir,
    removed.map((s) => basename(s.path)),
  );
  return { scope, removed, missing };
}

/** Says where a skill that is not in `scope` can be found, when the router has it at all. */
async function elsewhere(name: string, scope: SkillScope): Promise<string | undefined> {
  if (scope.kind === "project") {
    const shared = await listOwnSkills(await skillScope(null));
    return shared.some((s) => s.name === name) ? "it is a shared skill: leave out --project" : undefined;
  }
  const dir = await projectSkillsDir(process.cwd());
  if (!dir) return undefined;
  const mine = await listOwnSkills({ kind: "project", dir, root: process.cwd() });
  return mine.some((s) => s.name === name) ? "it belongs to this project: add --project" : undefined;
}

type Flags = Record<string, string | boolean | undefined>;

const SKILL_USAGE = `Usage:
  autorouter skill add <path...> [--project [dir]] [--link] [--force]
  autorouter skill add <owner/repo[/path]|git-url...> [--skill name,...] [--ref branch|tag|commit]
                       [--no-update] [--project [dir]] [--force]
  autorouter skill update [name...] [--check] [--force] [--project [dir]]
  autorouter skill adopt [name...] [--dry-run] [--force]
  autorouter skill adopt --restore
  autorouter skill list [--project [dir]] [--json]
  autorouter skill remove <name...> [--project [dir]]
  autorouter skill dir [--project [dir]]`;

/** A comma-separated flag, repeatable. */
function listFlag(flags: Flags, repeated: Record<string, string[]>, name: string): string[] {
  const values = repeated[name]?.length ? repeated[name]! : typeof flags[name] === "string" ? [flags[name] as string] : [];
  return values.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}

export async function cmdSkill(
  positionals: string[],
  flags: Flags,
  repeated: Record<string, string[]> = {},
): Promise<number> {
  const sub = positionals[0];
  let args = positionals.slice(1);
  let project = projectFlag(flags);
  // `skill add --project ./foo` reads ./foo as the project. With nothing else
  // to act on, it was the skill, and the project is this directory.
  if (!args.length && typeof flags.project === "string" && flags.project && ["add", "remove", "rm"].includes(sub ?? "")) {
    args = [flags.project];
    project = process.cwd();
  }

  try {
    switch (sub) {
      case "add": {
        if (!args.length) break;
        const { scope, added, failed } = await runSkillAdd(args, {
          project,
          link: Boolean(flags.link),
          force: Boolean(flags.force),
          skills: listFlag(flags, repeated, "skill"),
          ref: typeof flags.ref === "string" ? flags.ref : undefined,
          autoUpdate: flags["no-update"] ? false : undefined,
        });
        const whom = scope.kind === "shared" ? "for every project" : `for ${tilde(scope.root)} only`;
        for (const s of added) {
          const how = s.linkedTo
            ? ` (linked to ${tilde(s.linkedTo)})`
            : s.source
              ? ` (from ${s.source}${s.autoUpdate ? ", kept up to date" : ", not updated automatically"})`
              : "";
          const verb = s.current ? "Already have" : s.replaced ? "Replaced" : "Added";
          console.log(`${verb} ${s.id} ${whom} → ${tilde(s.path)}${how}`);
          if (s.warning) console.log(`  ${s.warning}`);
        }
        for (const f of failed) console.error(`Not added: ${f.source}: ${f.reason}`);
        if (added.length) {
          console.log("No repo or harness config changed. Running sessions find it within a few seconds.");
        }
        return failed.length ? 1 : 0;
      }

      case "update":
      case "upgrade": {
        const scope = await skillScope(project);
        const reports = (await updateSkillSources(scope.dir, {
          names: args,
          force: Boolean(flags.force),
          check: Boolean(flags.check),
        })) ?? [];
        if (!reports.length) {
          console.log(
            args.length
              ? `None of ${args.join(", ")} came from a repository in ${tilde(scope.dir)}.`
              : `No skill in ${tilde(scope.dir)} came from a repository. Add one: autorouter skill add <owner/repo>`,
          );
          return args.length ? 1 : 0;
        }
        printReports(reports, Boolean(flags.check));
        return reports.some((r) => r.error) ? 1 : 0;
      }

      case "adopt": {
        if (flags.restore) {
          const { backup, restored, notes } = await restoreNpxSkills();
          if (!backup) {
            console.log("Nothing to restore: no adoption from npx skills is on record.");
            return 0;
          }
          for (const name of restored) console.log(`Gave skill:${name} back to npx skills.`);
          for (const n of notes) console.log(`  ${n}`);
          console.log(`Restored from ${tilde(backup)}. Restart a harness to see the skills it lists again.`);
          return 0;
        }
        const dryRun = Boolean(flags["dry-run"]);
        const { lockFile, adopted, skipped, backup } = await adoptNpxSkills({
          names: args,
          dryRun,
          force: Boolean(flags.force),
        });
        if (!adopted.length && !skipped.length) {
          console.log(`npx skills has no global skills to adopt (${tilde(lockFile)} lists none).`);
          return 0;
        }
        for (const a of adopted) {
          const from = a.source ? `from ${a.source}, kept up to date` : "a copy; its source cannot be updated with git";
          console.log(`${dryRun ? "Would adopt" : "Adopted"} ${a.id} → ${tilde(a.path)} (${from})`);
          for (const r of a.removed) console.log(`  ${dryRun ? "would remove" : "removed"} ${tilde(r)}`);
        }
        for (const s of skipped) console.error(`Not adopted: ${s.name}: ${s.reason}`);
        if (dryRun) {
          if (adopted.length) console.log("\nRun again without --dry-run to adopt them.");
        } else if (backup) {
          console.log(
            `\nThe skills left ${tilde(lockFile)} and every agent's skill folder, so no harness lists them;` +
              ` every harness finds them through the router. Saved in ${tilde(backup)};` +
              " `autorouter skill adopt --restore` puts them back. Restart a harness for it to drop them.",
          );
        }
        return skipped.length && !adopted.length ? 1 : 0;
      }

      case "remove":
      case "rm": {
        if (!args.length) break;
        const { scope, removed, missing } = await runSkillRemove(args, { project });
        for (const s of removed) console.log(`Removed ${s.id} from ${tilde(scope.dir)}.`);
        for (const m of missing) {
          console.error(`No skill named "${m.name}" in ${tilde(scope.dir)}${m.hint ? ` (${m.hint})` : ""}.`);
        }
        return missing.length ? 1 : 0;
      }

      case "list":
      case "ls":
      case undefined: {
        const scopes: SkillScope[] = [await skillScope(null)];
        const here = await skillScope(project ?? process.cwd()).catch(() => null);
        if (here) scopes.push(here);
        const all = (await Promise.all(scopes.map(listOwnSkills))).flat();
        if (flags.json) {
          console.log(JSON.stringify(all, null, 2));
          return 0;
        }
        for (const scope of scopes) {
          const label = scope.kind === "shared" ? "Shared with every project" : `Only in ${tilde(scope.root)}`;
          console.log(`${label}   ${tilde(scope.dir)}`);
          const mine = all.filter((s) => s.scope === scope.kind);
          if (!mine.length) console.log("  (none)");
          for (const s of mine) {
            const link = s.linkedTo ? `   → ${tilde(s.linkedTo)}` : "";
            const from = s.source ? `   ← ${s.source}${s.autoUpdate ? "" : " (pinned)"}` : "";
            console.log(`  ${s.id.padEnd(32)} ${oneLine(s.description, 70)}${link}${from}`);
          }
        }
        if (hasNpxSkills(await findNpxSkills().catch(() => null))) {
          console.log("\nnpx skills has global skills every harness still lists: autorouter skill adopt --dry-run");
        }
        console.log("\nAdd one: autorouter skill add <path | owner/repo> [--project]");
        return 0;
      }

      case "dir":
      case "path":
        console.log((await skillScope(project)).dir);
        return 0;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  console.error(SKILL_USAGE);
  return 1;
}

function hasNpxSkills(found: Awaited<ReturnType<typeof findNpxSkills>> | null): boolean {
  return Boolean(found?.skills.some((s) => s.dir));
}

function printReports(reports: SourceReport[], check: boolean): void {
  for (const r of reports) {
    const label = `${r.label}${r.ref ? `#${r.ref}` : ""}`;
    if (r.error) {
      console.error(`${label}: could not check: ${r.error}`);
      continue;
    }
    if (check) {
      console.log(`${label}: ${r.behind ? `a newer commit (${r.latest?.slice(0, 7)}) is out` : "up to date"}`);
      continue;
    }
    const parts = [
      r.added.length ? `added ${r.added.join(", ")}` : null,
      r.updated.length ? `updated ${r.updated.join(", ")}` : null,
      r.gone.length ? `${r.gone.join(", ")} no longer in the repository (kept the copy here)` : null,
    ].filter(Boolean);
    console.log(`${label}: ${parts.length ? parts.join("; ") : "up to date"}${r.latest ? ` @ ${r.latest.slice(0, 7)}` : ""}`);
    for (const k of r.kept) console.log(`  left ${k.name}: ${k.reason}`);
  }
}

async function readMeta(file: string): Promise<{ name?: string; description?: string } | null> {
  const text = await readText(file);
  if (text === null) return null;
  const { data } = parseFrontmatter(text);
  return {
    name: typeof data.name === "string" && data.name ? data.name : undefined,
    description: typeof data.description === "string" && data.description ? data.description : undefined,
  };
}

export function tilde(path: string): string {
  const home = homeDir();
  return path === home ? "~" : path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}

export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
