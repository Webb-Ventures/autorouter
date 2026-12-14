---
title: How autorouter finds the right tool: BM25, then a reranker
description: autorouter searches every MCP tool, skill and plugin command with a local BM25 index, then reranks the shortlist with the model you are already signed in to.
date: 2026-12-10
keywords: MCP tool search, BM25, reranking, tool selection, MCP router, find_capabilities
---

A router that hides your tools is only useful if it can find the right one when asked. autorouter does that in two stages: retrieve, then rerank.

## Stage one: BM25, always on

Every capability goes into a BM25 index that runs locally with no dependencies. Two details matter for tool names:

- The tokenizer splits camelCase and snake_case, so `get_user` is indexed as `get`, `user` and `getuser`.
- Fields are weighted: the name counts three times, keywords twice, the description once and the schema half.

This stage needs no API key and no network.

## Optional: embeddings

If you configure Voyage or OpenAI, embedding scores are normalized and fused with the lexical ones, half and half. If the provider is missing or unreachable, that is not an error: search falls back to pure lexical.

## Stage two: a model reranks the shortlist

A selector model reorders the candidates. It should be the cheapest model in whichever harness you use, so `autorouter init` asks which one when it cannot tell.

There are three ways to reach a model, tried in this order:

| Backend | How | When it is used |
| --- | --- | --- |
| `sampling` | `sampling/createMessage` back to the host | The host declares the capability. Few do, and Claude Code does not. |
| `api` | Direct HTTPS to Anthropic, OpenAI or Ollama | `selector.apiKeyEnv` names a variable that is set. |
| `cli` | `claude -p` or `codex exec`, headless | A harness command line is on your `PATH`. |

The command-line backend is the one that usually runs, because the other two usually cannot. Sampling is the protocol's own answer and almost nothing implements it. The API backend needs a key that a Claude Code subscriber has no reason to own: they signed in, they did not buy a key. Meanwhile `claude` is on the `PATH`, already authenticated. Starting it reuses that login, with nothing to configure and no second bill.

What that costs is process startup, which makes it slower than a direct request. That is why a configured API key still takes priority. Selections are remembered per query and candidate set for the life of the process, so the cost is paid once per distinct search, not once per turn.

## The reranker cannot do anything else

The harness is started as a reranker and nothing more. For Claude Code that means `--bare --tools "" --setting-sources ""` and no thinking tokens; for Codex, `--ephemeral -s read-only`. The empty tool list is about correctness before it is about speed: a selector that could edit files would be a different program.

It is also started with an empty MCP config. Inheriting the router's own wiring would load the very catalog the router exists to keep out of context.

Set `"mode": "off"` to skip reranking. You get raw index order, which is fast, free and noticeably worse.

## What gets indexed

| Kind | Source |
| --- | --- |
| Tools, prompts and resources | Every configured MCP server |
| Skills | `SKILL.md` files under your skill paths and plugin `skills/` folders |
| Commands and agents | Plugin `commands/*.md` and `agents/*.md` |

Harness configs are imported rather than copied, so servers you already registered in Claude Code, Codex, Cursor, VS Code or Antigravity are found without listing them again.

Downstream servers are not started when the router starts. The catalog is built once and saved to disk, and a server is started only when one of its capabilities is first called.

## What a result carries

A search hit comes with the tool's full description and input schema, the same detail a native tool listing has. A shortened description leaves the model guessing argument names, and a guessed argument is the difference between roughly reliable and reliable.

Where the client picks up changes to its tool list (Claude Code 2.1.232 or later, GitHub Copilot and opencode), a tool you use is promoted to a real tool. From then on the model makes an ordinary tool call: the host checks the arguments against the real schema, and the permission prompt names the real tool. Promotion waits for the first successful call, because most of what a search matches is never called.

To see how much this saves on your own setup, read [why MCP servers use so much of your context window](/blog/mcp-tool-definitions-context-cost).
