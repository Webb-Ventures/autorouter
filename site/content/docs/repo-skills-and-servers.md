---
title: Repo skills and servers in Claude Code
label: Repo skills and servers
description: How autorouter picks up a repository's .mcp.json servers and .claude/skills, keeps them scoped to that repo, and decides which servers it may launch.
section: Guides
order: 2
---

Open Claude Code in a repository, or anywhere inside one, and the router picks up that repo's `.mcp.json` servers and `.claude/skills`. They are scoped to that repo, so they never show up in another project, and Claude Code stops loading them up front.

## Which repo

The router asks the client for its roots (`roots/list`). Claude Code answers with its launch directory and any `--add-dir` directories, and announces changes. Failing that, the router uses `CLAUDE_PROJECT_DIR`, then its own working directory.

## Which skills

`.claude/skills` in the working directory and each parent up to the git root, the way Claude Code reads them, plus every nested `<subdir>/.claude/skills` below the root. Claude Code only loads those nested skills once it touches a file in that subdirectory. The router can search a monorepo's per-app skills from the top.

## How they leave context

Only through the repo's own private file, `.claude/settings.local.json`:

- `disabledMcpjsonServers` for the routed servers
- `skillOverrides` set to `"name-only"` for the skills, so Claude can still invoke them by name and `/name` still works

If the router creates that file, it adds it to `.git/info/exclude`. Nothing committed is ever edited, and values you set yourself, even `"on"`, are left alone.

Entries that earlier versions wrote as `"user-invocable-only"`, which blocks the Skill tool, are moved to `"name-only"` the next time the repo is picked up.

## Which servers the router may launch

`.mcp.json` is checked in, so anyone who can commit to the repo can change it. The router only launches a server from it that Claude Code would run:

- the folder must be trusted, and
- the server must be HTTP, or approved. Approval comes from Claude Code (`enabledMcpjsonServers`) or from `autorouter approve <name>`, which pins the exact command.

Trust and approvals hold for every git worktree of the same repository. Anything unapproved stays with Claude Code, which asks about it as usual.

Two keys are never honoured from a repo's `.mcp.json`: `start`, which would have the router launch a process for an HTTP entry, and `login`, which names a sign-in command. Both are read from the router's own config only.

## Doing it by hand

```sh
autorouter adopt --project [dir]     # the same thing, by hand (--dry-run to preview)
autorouter restore --project [dir]   # take back exactly what that added
autorouter approve playwright        # let the router launch a .mcp.json stdio server
```

`autorouter approve` with no name approves every unapproved stdio server in the repo's `.mcp.json`.

To stop the router doing this automatically, set `"autoAdoptProject": false` in its config and use the commands above.
