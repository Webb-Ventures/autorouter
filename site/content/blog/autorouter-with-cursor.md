---
title: Using autorouter with Cursor
description: Put the MCP servers in Cursor's mcp.json behind one search with autorouter: what init writes, how tools are called, and how OAuth servers are authorized.
date: 2026-12-10
keywords: Cursor MCP servers, Cursor mcp.json, autorouter Cursor, too many MCP tools Cursor, MCP router
---

Every MCP server in `~/.cursor/mcp.json` adds its tool definitions to what the model reads. autorouter keeps a handful of tools in the prompt and puts the rest behind a search.

## Set it up

```sh
npm install -g autorouter-mcp
autorouter init --target cursor
autorouter adopt --target cursor --dry-run
autorouter adopt --target cursor
```

`init` does two things. It registers the router in `~/.cursor/mcp.json`, and it writes a rule, `.cursor/rules/autorouter.mdc`, in the directory you run it from. The rule always applies, and tells the model that the router holds most of its tools and to search it before deciding something cannot be done. Run `init` from the project you work in so the rule lands there.

`adopt` moves your other servers out of `mcp.json` and into the router's own config. Skipping it makes things worse: the old servers are still loaded and the router adds four more tools. Everything `adopt` removes is backed up first, and `autorouter restore --target cursor` puts it back byte for byte.

## How tools are called in Cursor

In clients the router knows will refetch their tool list on request, a tool the model uses is promoted into the real list. Cursor is not on that list, so by default the router proxies:

1. The model calls `find_capabilities` with what it wants.
2. The result carries the full description and input schema of each candidate.
3. The model runs one with `call_capability`.

The router is cautious here on purpose. A tool that is promoted and never appears leaves the model stuck, so only clients known to refetch get promotion. If your version of Cursor does refetch, set `AUTOROUTER_DYNAMIC=on` in the router's entry in `mcp.json` to turn promotion on.

## Ranking results

A small model reranks each search's shortlist. `init` asks which model to use when it cannot infer one, and stores the answer in the router's entry in `mcp.json`.

To reach a model, the router tries three things in order: sampling through the client, where the client offers it; an API key, if you name the environment variable that holds one; and a coding agent's CLI on your `PATH` (`claude` or `codex`), which reuses a login you already have. With none of those it returns results in index order, which works and is noticeably worse.

## Servers that need OAuth

The router runs its own OAuth flow and holds its own grant, so a remote server works under Cursor without a token from anywhere else:

```sh
autorouter login                               # which servers need a grant
autorouter login remote-server --list-scopes   # see what the server offers
autorouter login remote-server --read-only     # ask only for scopes that cannot change anything
```

Choosing scopes is worth a minute. A client that registers itself may be given every scope the provider offers, and the scopes are the only restriction that still holds if a prompt injection gets the model to make a call.

## Adding servers later

Register new servers with the router rather than with Cursor, and they never enter the prompt:

```sh
autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp
```

A server you add to `mcp.json` by hand is not lost: a running router notices, moves it behind itself with a backup, and says so on the next search.

## Check the result

```sh
autorouter doctor
```

It reports what Cursor still loads and what adoption saves, per client. The [documentation](/docs/clients#cursor) covers each client, and [Adding and managing servers](/docs/servers) covers the rest of the server commands.
