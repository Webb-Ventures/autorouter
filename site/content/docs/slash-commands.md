---
title: Slash commands through the router
label: Slash commands
description: How autorouter republishes plugin commands and subagents as slash commands, why skills are left out by default, and how to change that.
section: Guides
order: 5
---

Adopting a plugin into the router would otherwise cost you its slash commands. Claude Code reads `commands/*.md` off disk, and nothing over MCP can add to that list. What Claude Code does surface as slash commands are MCP prompts, so the router republishes the catalog's plugin commands and subagents as prompts:

```
/mcp__autorouter__find <what you want to do>
/mcp__autorouter__plugin_name_command_name
```

`find` searches the catalog from the prompt line. Every other name is prefixed with the plugin that owns it, so two plugins that each ship a `setup` command both stay reachable, rather than one silently shadowing the other.

## Commands behave as they did

Bodies are substituted the way the native loader substitutes them: `$ARGUMENTS` for everything you typed, and `$1` to `$9` by position. A command file written for Claude Code behaves the same through the router. `argument-hint` in the file's frontmatter is passed through as the argument's description.

## Skills are not republished by default

The prompt list is permanent context. The client fetches it once and carries it for the whole session, and skills are the bulk of it: one plugin that ships 141 of them costs about 11.5k tokens on every turn, which is more than adopting that plugin saves.

The alias is also mostly redundant. `adopt` hides a local skill as `name-only`, which leaves its native `/name` and Skill-tool invocation working, and a plugin's skills are surfaced by the client on demand rather than injected. Skills stay fully searchable either way.

## Choosing what is published

Set `promptMode` in the router's config, or `AUTOROUTER_PROMPT_MODE` in its environment:

| `promptMode` | What is published |
| --- | --- |
| `"commands"` (default) | `find`, plugin commands and subagents |
| `"all"` | The same, plus `/mcp__autorouter__skill_name` for every skill |
| `"none"` | Only `find` |

Each published description is clamped to 120 characters. See [Token budgets](/docs/token-budgets).

## Why tools are not slash commands

A prompt returns text for the model to act on. It cannot return a tool result, so a slash command for `database_write` would look callable and do nothing. Tools reach the model through search instead.
