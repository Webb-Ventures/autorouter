---
title: Using autorouter with Google Antigravity
description: autorouter's init and adopt cover Antigravity, including the agy CLI, the IDE and the app. What moves behind the router, and three limits that are Antigravity's own.
date: 2026-12-10
keywords: Antigravity MCP, Google Antigravity, agy mcp, MCP router, autorouter antigravity
---

Antigravity is a supported target for autorouter, alongside Claude Code, Codex, Cursor and VS Code. One target covers the `agy` command line, the IDE and the app, because the three share one config.

## Set it up

```sh
npm install -g autorouter-mcp
autorouter init --target antigravity
autorouter adopt --target antigravity
```

`init` registers the router and writes a short primer that tells the model how to use it. `adopt` moves every other server out of Antigravity's config and behind the router's search. As with every target, the change is backed up first and `autorouter restore --target antigravity` puts it back.

## Where things live

| What | Where |
| --- | --- |
| Servers | `~/.gemini/config/mcp_config.json`, and the older `~/.gemini/antigravity/mcp_config.json` |
| The router's primer | `~/.gemini/GEMINI.md`, the rules file loaded in every workspace |
| Skills, indexed | `~/.gemini/config/skills` and each workspace's `.agents/skills` |

A server you add later with `agy mcp add` is moved behind the router on the next search. `serverUrl`, which is how `agy mcp add` writes a remote server, is read as `url`. A server switched off with `agy mcp disable` is skipped.

## How tools are called

Under Antigravity, tools run through `call_capability`. Antigravity is not known to refetch its tool list when a server announces a change, so nothing is promoted into the tool list. If your version does refetch, setting `AUTOROUTER_DYNAMIC=on` turns promotion on.

The search result still carries each tool's full description and input schema, so the model has what it needs to make the call.

## Three limits, all Antigravity's

- **Its skills stay listed.** The router indexes them so any host can search them, but Antigravity has no per-skill switch, so it keeps listing their names and descriptions itself.
- **Servers inside a plugin are not imported.** A plugin's `mcp_config.json` fills its placeholders from values Antigravity holds, which the router cannot read. Antigravity keeps running those servers itself.
- **`agy` is not used to rerank.** It cannot be started without its MCP servers or without saving a conversation, so ranking with it would start the router again on every search. Under Antigravity the reranker uses sampling where it is offered, then an API key or another harness's command line, then index order.

If you set `import` in the router's config yourself, add `"antigravity"` to it. The default already has it.

New to the router? Start with [why MCP servers use so much of your context window](/blog/mcp-tool-definitions-context-cost).
