---
title: Set up autorouter with Claude Code in three commands
description: Install autorouter, register it with Claude Code, and move your MCP servers, skills and plugins behind one search. Every change is backed up and can be undone.
date: 2026-12-10
keywords: autorouter setup, Claude Code MCP, autorouter adopt, MCP router install, reduce Claude Code context
---

autorouter is an MCP server that keeps a handful of tools in your prompt and puts every other server, skill and plugin behind a search. Moving an existing Claude Code setup behind it is a one-time job.

## The three commands

```sh
npm install -g autorouter-mcp
autorouter init --target claude
autorouter adopt --target claude
```

`init` registers the router with Claude Code. `adopt` moves what you already have behind it. The same commands work for the other clients: `--target` takes `claude`, `codex`, `cursor`, `vscode` or `antigravity`.

## Do not skip adopt

Registering the router next to your existing servers makes things worse, not better: their schemas are still loaded, and the router adds four more tools. `adopt` moves the other servers out of the harness config and into the router's own. The harness then loads one server, and the router still reaches all of them.

## What adopt does with skills and plugins

On Claude Code, `adopt` also handles skills and plugins, using the two settings the harness provides:

| What | Setting | Effect |
| --- | --- | --- |
| Skills | `skillOverrides[name] = "name-only"` | The description leaves the prompt. Claude can still invoke the skill, and `/name` still works. |
| Plugins | `enabledPlugins[id] = false` | The plugin's skills, commands and servers stop loading. |

The router still finds all of them, because it reads what is installed rather than what the harness has enabled. Disabling a plugin is a move, not a deletion.

Two things are refused rather than done quietly. A plugin whose MCP servers the router cannot reach stays enabled, since disabling it would take away a server that currently works. So does a plugin whose servers the router never learned about. Both are reported as `skip` lines with the reason.

## Preview first, and keep what you want

- `--dry-run` shows the change without writing anything.
- `--servers-only` moves servers and leaves skills and plugins alone.
- `--keep-skill` and `--keep-plugin` leave individual ones as they are.

## Check the result

```sh
autorouter doctor
```

`doctor` reports what your setup costs with everything exposed, what the router's own tools cost, and what each harness still loads. It also lists anything not yet adopted, with the command to adopt it.

## Undo it

Every removal is backed up verbatim to `~/.autorouter/adopted/` before anything is written.

```sh
autorouter restore --target claude
```

That puts the config back byte for byte. One thing to know: adopting skills and plugins edits `~/.claude/settings.json`, a file you may also edit by hand. The whole file is backed up and restored with the rest.

## Adding a server later

New servers do not need `adopt`. Register them with the router directly and they never enter the prompt:

```sh
autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp
```

A router that is already running picks up the new server within a few seconds, so there is no need to restart the session.

## Keeping it up to date

```sh
autorouter update
```

This upgrades in place with the package manager that installed it. Restart your client afterwards so it starts the new build.

For what happens when the model searches, read [how autorouter finds the right tool](/blog/how-autorouter-finds-the-right-tool).
