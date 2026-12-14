---
title: Using autorouter with Codex
description: Register autorouter with the Codex CLI, move the servers in config.toml behind one search, and see how tools are called in a client that does not refetch them.
date: 2026-12-10
keywords: Codex MCP, Codex config.toml MCP servers, autorouter Codex, reduce Codex context, MCP router
---

Codex loads every MCP server in `~/.codex/config.toml` into the prompt, the same way every other client does. autorouter replaces those tool lists with a search, and Codex is one of the five clients it sets up for you.

## Set it up

```sh
npm install -g autorouter-mcp
autorouter init --target codex
autorouter adopt --target codex --dry-run
autorouter adopt --target codex
```

`init` registers the router in `~/.codex/config.toml` and adds a short block to `~/.codex/AGENTS.md`, which tells the model the router exists and that it should search before deciding a task cannot be done.

`adopt` is the step that saves context. It moves your other servers out of `config.toml` and into the router's own config, so Codex loads one server and the router still reaches all of them. `--dry-run` shows what would move first. Everything removed is backed up to `~/.autorouter/adopted/`, and `autorouter restore --target codex` puts it back byte for byte.

A server you have switched off in `config.toml` with `enabled = false` is skipped.

## How tools are called in Codex

Some clients refetch their tool list when a server says it has changed, and autorouter uses that to promote a tool the model has used into the real tool list. Codex does not act on that notification, so the router takes the other path:

1. The model calls `find_capabilities` with what it wants, in plain language.
2. The result carries each candidate's full description and input schema, not a summary.
3. The model runs the one it wants with `call_capability`.

Nothing is advertised that Codex cannot use, so the model is never told about a tool that will not appear.

The same limit shapes how a new server arrives. If you add one while a Codex session is open, the session sees it on its next search or call rather than at once. Each of the router's tools checks for changes before it answers.

## Ranking with your Codex login

After the index finds candidates, a small model reranks them. The router can reach one through the Codex CLI itself (`codex exec`), which is already signed in, so there is no API key to buy or configure.

That subprocess is cut back to a reranker: it runs ephemeral and read-only, with an empty MCP config so it does not load the servers the router exists to keep out of context. The router passes a model name only when you set one, because Codex rejects names an account's plan does not carry. Otherwise your account's default is used.

## Servers that need OAuth

A remote server's token usually belongs to the client that obtained it. Codex has no token for the router to borrow, and the router would not borrow one anyway: it holds its own grant.

```sh
autorouter login                 # which servers need a grant
autorouter login remote-server   # authorize one
```

Until a server has a grant, `adopt` leaves it where it is and prints the `login` command to run.

## Check the result

```sh
autorouter doctor
```

`doctor` reports what Codex still loads and what adoption saves. It reports per client and never sums, because a session runs in exactly one: a server still registered in Codex costs a Claude Code session nothing, and the other way round.

## What is different from Claude Code

Codex has no settings for hiding skills or disabling plugins, so `adopt` moves servers and that is the whole job. Oversized tool results are still saved to a file for the model to query rather than inlined, since Codex has the file tools to read them.

The [documentation](/docs/clients#codex) has the details for every client, and [Getting started](/docs/getting-started) walks through the setup.
