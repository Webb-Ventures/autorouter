---
title: Adopt and restore: moving servers, skills and plugins
label: Adopt and restore
description: What autorouter adopt moves out of your client's config, what it refuses to move, how to keep things where they are, and how restore undoes it.
section: Guides
order: 1
---

`adopt` is what removes tool definitions from your context. Registering the router is not enough: until the other servers leave the client's config, their schemas are still loaded on every turn.

## Preview, then adopt

```sh
autorouter adopt --target claude --dry-run   # show what would move, change nothing
autorouter adopt --target claude
```

`--target` takes `claude`, `codex`, `cursor`, `vscode` or `antigravity`. `adopt` moves that client's other MCP servers out of its config and into the router's own. The client then loads one server, and the router reaches all of them.

## Backups and restore

Every removal is backed up verbatim to `~/.autorouter/adopted/` before anything is written.

```sh
autorouter restore --target claude
```

`restore` undoes the most recent adopt for that client and puts the files back byte for byte.

## Skills and plugins on Claude Code

MCP servers are not the whole bill. Every `SKILL.md` contributes its name and description to the system prompt, and an enabled plugin contributes its skills, commands and servers just by being installed. On Claude Code, `adopt` handles those too, with the two settings the client exposes:

| What | Setting | Effect |
| --- | --- | --- |
| Skills | `skillOverrides[name] = "name-only"` | The description leaves the prompt. Claude can still invoke the skill, and `/name` still works |
| Plugins | `enabledPlugins[id] = false` | The plugin's skills, commands and servers stop loading |

The router still finds all of them. It reads `~/.claude/skills` and `installed_plugins.json` directly, which record what is installed rather than what the client has enabled. That is what makes disabling a plugin a move rather than a deletion.

Codex, Cursor and VS Code have no skill or plugin settings, and Antigravity has no setting that hides a skill while keeping it usable, so there is nothing extra to do there.

## What adopt refuses to move

Two things are refused rather than done quietly, and each is reported as a `skip` line with the reason:

- **A plugin whose MCP servers the router cannot reach.** This is usually OAuth, where the client holds the token and the router does not. Disabling the plugin would take away a server that currently works.
- **A plugin whose servers the router never learned about**, which happens if you drop `"plugins"` from `import` in the router's config.

The same rule applies to servers. Until a server that needs OAuth has a grant, `adopt` will not move it, and prints the `autorouter login` command to run instead. See [OAuth and sign-in](/docs/oauth). `--force` proceeds even if a server is unreachable.

## Keeping things where they are

| Option | What it does |
| --- | --- |
| `--dry-run` | Shows what would move and changes nothing |
| `--servers-only` | Moves servers and leaves skills and plugins alone |
| `--keep <server>` | Leaves that server registered in the client. Comma-separated for several |
| `--keep-skill <name>` | Leaves that skill's description in the prompt |
| `--keep-plugin <id>` | Leaves that plugin enabled |
| `--skill-mode <mode>` | How far a hidden skill is hidden. See [Trade-offs](/docs/trade-offs#adopting-skills-and-plugins-edits-a-shared-file) |
| `--yes` | Does not prompt |

In the router's config, `"alwaysExpose"` names capabilities that stay first-class and are never adopted.

## More than one Claude Code install

Claude Code reads everything from one config directory: `~/.claude`, or `$CLAUDE_CONFIG_DIR` when that is set. The router follows the same rule, including for the state file that holds `mcpServers`: `~/.claude.json` for the default install, `$CLAUDE_CONFIG_DIR/.claude.json` for any other.

To adopt several installs in one command, name them, or let the router find every `~/.claude*` directory that holds a `settings.json` or `.claude.json`:

```sh
autorouter adopt --target claude --all-claude-dirs --dry-run
autorouter adopt --target claude --config-dir ~/.claude-work --config-dir ~/.claude-alt
autorouter restore --target claude --all-claude-dirs
```

The keep options, `--servers-only` and `--dry-run` apply to every install named. Each install gets its own backup, and `restore` undoes each install separately, from its own latest backup.

## Servers you add afterwards

You do not need to run `adopt` again for a new server. Either register it with the router (`autorouter add`), or add it with your client's own command: a running router notices the client's config changed, moves the entry into its own config with the usual backup, and tells you on the next search. Set `"autoAdopt": false` to keep adoption manual. See [Adding and managing servers](/docs/servers).

## Upgrading from an early version

Early versions of `adopt` emptied a repo's committed `.mcp.json` and moved its servers into the router's global config. `autorouter repair` lists what was moved, from the adopt backups. `autorouter repair --apply` puts the entries back, byte for byte when the backup allows, scopes private per-project servers to their project, and adopts each repo the current way. `doctor` flags it when there is something to repair.
