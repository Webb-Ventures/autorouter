---
title: Permissions and trade-offs
label: Trade-offs
description: What routing costs you: coarser permission prompts and edits to a shared settings file. And the controls autorouter gives you in return.
section: Concepts
order: 4
---

Putting tools behind a router is not free. This page says what you give up and what the router does about it.

## Permission prompts name the router

Where a call goes through the router, your client's permission prompt sees `call_capability`, not `database.execute_statement`. That is a real loss of granularity. Three controls narrow it:

- **`exclude`** lists capabilities that are never surfaced at all.
- **`confirm`** lists capabilities whose first call is rejected with the resolved target spelled out. The model has to issue the call again with `confirm: true`. Search-and-run (`auto: true`) never bypasses this.
- **Every result is prefixed** with the resolved `server/tool`, so the transcript stays auditable.

```jsonc
{
  "exclude": ["media.generate_video"],
  "confirm": ["database.execute_statement"]
}
```

Where the client supports promotion, a tool the model has used becomes a real tool, and its later calls get the client's own permission prompt under the tool's real name. `"alwaysExpose"` goes further: a capability listed there stays first-class and is never adopted.

## Adopting skills and plugins edits a shared file

On Claude Code, adopting skills and plugins edits `~/.claude/settings.json` (or the install's own `settings.json`), a file you also edit by hand. The whole file is backed up verbatim alongside the server moves, and `restore` rewrites it byte for byte. It is still a shared file, and worth knowing about.

Hidden skills default to `name-only` for the same reason: Claude can still invoke them and `/name` keeps working, so the capability is relocated, not removed. The stricter modes cost more:

| `--skill-mode` | What changes |
| --- | --- |
| `name-only` (default) | The description leaves the prompt. Claude can still invoke the skill, and `/name` works |
| `user-invocable-only` | The name leaves too. Claude Code then refuses any Skill-tool call for it |
| `off` | `/name` is removed as well |

## A token is only as narrow as its scopes

The router holds its own OAuth grants for remote servers. A dynamically registered client may default to every scope the provider advertises, write and administrative ones included, which can leave a search tool holding a token capable of destructive actions. Scopes are the only restriction that survives a prompt injection, so choose them on purpose. [OAuth and sign-in](/docs/oauth#choosing-permissions) shows how.

## What the router will not run

- A server in a repo's `.mcp.json` is launched only if Claude Code would run it: the folder must be trusted, and the server must be HTTP or approved. See [Repo skills and servers](/docs/repo-skills-and-servers).
- A `start` block, which tells the router to launch a local HTTP server, is honoured only in the router's own config. It is ignored in client configs and in a repo's `.mcp.json`.
- The `add_server` tool, which lets the model register a server from inside a session, is off by default, and takes a second call with `confirm: true` before it writes anything.
- The model used to rank search results runs with no tools.

## Reporting a security problem

Security reports go through the repository's [SECURITY.md](https://github.com/Webb-Ventures/autorouter/blob/main/SECURITY.md), not the public issue tracker.
