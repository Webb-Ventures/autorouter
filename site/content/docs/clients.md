---
title: Supported clients: Claude Code, Codex, Cursor, VS Code, Antigravity
label: Supported clients
description: What autorouter does in each coding agent: which config it reads and writes, whether used tools are promoted, and what adopt can move.
section: Start
order: 2
---

`autorouter init` and `autorouter adopt` take a `--target` for five clients. The router behaves the same in all of them where it can, and differs where the client does.

## At a glance

| Client | `--target` | Servers are read from | Used tools are promoted | `adopt` moves |
| --- | --- | --- | --- | --- |
| Claude Code | `claude` | `~/.claude.json`, the repo's `.mcp.json`, installed plugins | Yes, from version 2.1.232 | Servers, skills, plugins |
| Codex | `codex` | `~/.codex/config.toml` | No | Servers |
| Cursor | `cursor` | `~/.cursor/mcp.json` | No, by default | Servers |
| VS Code | `vscode` | `~/.vscode/mcp.json` | Yes, for GitHub Copilot | Servers |
| Antigravity | `antigravity` | `~/.gemini/config/mcp_config.json` | No | Servers |

Every client's config is imported rather than copied, so a server you have not adopted yet is still searchable. Servers a client has switched off (`disabled: true`, or Codex's `enabled = false`) are skipped.

## Promotion and the proxy path

There are two ways a tool reaches the model.

Where the client refetches its tool list when told to (`notifications/tools/list_changed`), a tool the model **uses** is promoted into the real tool list. From then on the model makes an ordinary tool call: the client validates the arguments against the real schema, the permission prompt names the real tool, and the router is no longer in the path of the call.

Where the client does not refetch, the router proxies. The search result carries the tool's full description and input schema, and the model runs it with `call_capability`. Nothing is advertised that the client cannot use.

The router decides which path to take from the client's name and version when it connects. It promotes for Claude Code 2.1.232 or later, GitHub Copilot and opencode. It proxies for Codex, Gemini CLI, Antigravity, Claude Desktop and the Vercel AI SDK, and for any client it does not recognise, since a tool that is promoted and never appears leaves the model stuck. To override the decision, set `AUTOROUTER_DYNAMIC` to `on`, `off` or `auto` in the router's environment.

Promotion waits for the first successful call by default. [How it works](/docs/how-it-works#promotion) explains why, and [Configuration](/docs/configuration) has the `activation` setting that changes it.

## Claude Code

Claude Code is where the router can do the most, because it is the one client that exposes settings for skills and plugins.

- `adopt` hides skill descriptions (`skillOverrides`) and disables plugins (`enabledPlugins`), and the router keeps serving both. See [Adopt and restore](/docs/adopting).
- Opened in a repository, the router picks up that repo's `.mcp.json` servers and `.claude/skills`, scoped to that repo. See [Repo skills and servers](/docs/repo-skills-and-servers).
- Plugin commands and subagents come back as slash commands. See [Slash commands](/docs/slash-commands).
- `autorouter audit` reads Claude Code's transcripts to show what a session really pays for. See [Measuring context cost](/docs/context-cost).
- Claude Code passes the router's own instructions to the model, so `init` writes no guidance file.

The router follows Claude Code's own rule for where its files are: `~/.claude`, or `$CLAUDE_CONFIG_DIR` when that is set. A router launched by `CLAUDE_CONFIG_DIR=~/.claude-work claude` indexes that install's skills and servers and keeps its own catalog. `adopt` and `restore` can act on several installs at once; see [Adopt and restore](/docs/adopting#more-than-one-claude-code-install).

A tool registered in the middle of a turn may not be callable until the next turn on Claude Code, so `call_capability` always remains as the same-turn fallback and returns an identical result.

## Codex

`init` registers the router in `~/.codex/config.toml` and adds its guidance to `~/.codex/AGENTS.md`.

Codex does not act on `tools/list_changed`, so tools run through `call_capability`, and a server added while a session is open shows up on the session's next search rather than at once. Its skills are indexed, so every client can search them: `~/.codex/skills` and `~/.agents/skills`, and a repo's `.codex/skills` and `.agents/skills`. `adopt` changes no skill or plugin setting in Codex, so adopting servers is the whole job.

When the router ranks results with the Codex CLI, it passes a model name only if you set one: Codex rejects names an account's plan does not carry, so the account's default is used otherwise.

## Cursor

`init` registers the router in `~/.cursor/mcp.json` and writes a rule, `.cursor/rules/autorouter.mdc`, in the directory you run it from.

Cursor is not among the clients the router knows to refetch tools, so it gets the proxy path unless you set `AUTOROUTER_DYNAMIC=on`. Cursor has no skill or plugin settings for `adopt` to change.

## VS Code

`init` registers the router in `~/.vscode/mcp.json` and adds its guidance to `.github/copilot-instructions.md` in the directory you run it from.

GitHub Copilot honours `tools/list_changed`, so a tool it uses is promoted, and a server added while a session is open appears without anyone searching first.

The router recognises Copilot by the name the client gives when it connects. If your tools keep running through `call_capability` after their first use, the client was not recognised: set `AUTOROUTER_DYNAMIC=on` in the router's entry in `mcp.json`.

## Antigravity

`--target antigravity` covers the `agy` CLI, the IDE and the app, which share one config.

| What | Where |
| --- | --- |
| Servers | `~/.gemini/config/mcp_config.json`, and the older `~/.gemini/antigravity/mcp_config.json` |
| The router's guidance | `~/.gemini/GEMINI.md`, the rules file loaded in every workspace |
| Skills, indexed | `~/.gemini/config/skills` and each workspace's `.agents/skills` |

`adopt` moves every other server out of `mcp_config.json`, and a server added later with `agy mcp add` is moved the same way on the next search. `serverUrl`, which is how `agy mcp add` writes a remote server, is read as `url`. A server switched off with `agy mcp disable` is skipped.

Three limits are Antigravity's own:

- **Its skills stay listed.** The router indexes them so any client can search them, but Antigravity has no per-skill switch, so it keeps listing their names and descriptions itself.
- **Servers inside a plugin are not imported.** A plugin's `mcp_config.json` fills its `${X}` placeholders from values Antigravity holds, which the router cannot read. Antigravity keeps running those.
- **`agy` is not used to rank results.** It cannot be started without its MCP servers or without saving a conversation, so ranking with it would start the router again on every search. Under Antigravity the router uses sampling where offered, then an API key or another client's CLI, then index order.

If you set `import` in the router's config yourself, add `"antigravity"` to it. The default has it.

## Other MCP clients

The router is an ordinary MCP server over stdio (`autorouter serve`, which is also what runs when no command is given), so a client `init` has no target for can run it from its own MCP config. It will get the proxy path unless it is one the router knows to promote for.

Oversized results are saved to a file only for coding agents known to have file tools. Others, Claude Desktop included, get the first page inline and fetch the rest through `call_capability`. See [Token budgets](/docs/token-budgets#large-results).
