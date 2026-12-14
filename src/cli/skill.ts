import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { parseFrontmatter } from "../catalog/frontmatter.ts";
import { copyTree, ensureDir, exists, findByName, linkTarget, linkTo, readText, removePath, writeText } from "../util/fs.ts";
import { absPath, homeDir } from "../util/paths.ts";
import { projectSkillsDir, sharedSkillsDir, skillProjectRoot } from "../workspace/ownSkills.ts";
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
};

export type AddedSkill = OwnSkill & { replaced: boolean; warning?: string };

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
  for (const file of await findByName(scope.dir, "SKILL.md")) {
    const meta = await readMeta(file);
    if (!meta) continue;
    const folder = dirname(file);
    const path = folder === scope.dir ? file : folder;
    const name = meta.name ?? basename(folder);
    const linkedTo = (await linkTarget(path)) ?? (await linkTarget(file)) ?? undefined;
    out.push({
      name,
      id: `skill:${name}`,
      description: meta.description ?? "",
      scope: scope.kind,
      path,
      file,
      ...(linkedTo ? { linkedTo } : {}),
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

export async function runSkillAdd(
  paths: string[],
  opts: { project?: string | null; link?: boolean; force?: boolean; cwd?: string } = {},
): Promise<{ scope: SkillScope; added: AddedSkill[]; failed: { source: string; reason: string }[] }> {
  const scope = await skillScope(opts.project ?? null);
  const added: AddedSkill[] = [];
  const failed: { source: string; reason: string }[] = [];

  for (const given of paths) {
    const path = absPath(given, opts.cwd);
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
  autorouter skill list [--project [dir]] [--json]
  autorouter skill remove <name...> [--project [dir]]
  autorouter skill dir [--project [dir]]`;

export async function cmdSkill(positionals: string[], flags: Flags): Promise<number> {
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
        });
        const whom = scope.kind === "shared" ? "for every project" : `for ${tilde(scope.root)} only`;
        for (const s of added) {
          const how = s.linkedTo ? ` (linked to ${tilde(s.linkedTo)})` : "";
          console.log(`${s.replaced ? "Replaced" : "Added"} ${s.id} ${whom} → ${tilde(s.path)}${how}`);
          if (s.warning) console.log(`  ${s.warning}`);
        }
        for (const f of failed) console.error(`Not added: ${f.reason}`);
        if (added.length) {
          console.log("No repo or harness config changed. Running sessions find it within a few seconds.");
        }
        return failed.length ? 1 : 0;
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
            console.log(`  ${s.id.padEnd(32)} ${oneLine(s.description, 70)}${link}`);
          }
        }
        console.log("\nAdd one: autorouter skill add <path> [--project]");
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

async function readMeta(file: string): Promise<{ name?: string; description?: string } | null> {
  const text = await readText(file);
  if (text === null) return null;
  const { data } = parseFrontmatter(text);
  return {
    name: typeof data.name === "string" && data.name ? data.name : undefined,
    description: typeof data.description === "string" && data.description ? data.description : undefined,
  };
}

/** One path segment the skill walk will not skip: no separators, no leading dot. */
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").replace(/-+$/, "") || "skill";
}

function tilde(path: string): string {
  const home = homeDir();
  return path === home ? "~" : path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
