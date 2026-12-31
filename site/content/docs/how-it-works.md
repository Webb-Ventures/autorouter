---
title: How autorouter works
label: How it works
description: The four tools the model sees, what the router indexes, how a search is ranked, and when a tool is promoted into the real tool list.
section: Concepts
order: 1
---

Every MCP server you register puts its whole tool list into the prompt on every turn: names, descriptions and JSON schemas. The cost is paid whether or not the task touches any of them, and more candidates also means more wrong picks. autorouter replaces those lists with a search.

## What the model sees

A handful of stable tools:

| Tool | What it does |
| --- | --- |
| `find_capabilities` | Searches everything the router has indexed, from a request in plain language, and returns a few ranked candidates with their schemas |
| `describe_capability` | Returns one capability's schema or instructions in full |
| `call_capability` | Runs a capability by its id |
| `activate_capabilities` | Pins a tool into the real tool list, or unpins it. Only advertised to clients that can use it |

A search, and the call that follows it:

```
find_capabilities({ query: "inspect recent deployment errors" })
  → mcp:deployments/get_logs       (tool)
  → mcp:monitoring/search_events   (tool)
  → skill:incident-triage          (skill)

describe_capability({ id: "mcp:deployments/get_logs" })
call_capability({ id: "mcp:deployments/get_logs", arguments: { lines: 50 } })
```

A search result carries each tool's full description and input schema, not a summary. A truncated description leaves the model guessing argument names, and a guessed argument is the difference between roughly reliable and reliable.

## What it indexes

| Kind | Source |
| --- | --- |
| `tool`, `prompt`, `resource` | Every configured MCP server |
| `skill` | Every `SKILL.md` under your skill paths and in plugin `skills/` directories |
| `command`, `agent` | Plugin `commands/*.md` and `agents/*.md` |

Client configs are imported rather than duplicated: Claude Code's `~/.claude.json` and the repo's `.mcp.json`, `~/.codex/config.toml`, `~/.cursor/mcp.json`, `~/.vscode/mcp.json`, Antigravity's `~/.gemini/config/mcp_config.json`, and installed Claude Code plugins. The router can also [install plugins itself](/docs/cli#the-router-s-own-plugins). While the cmux terminal is running, its Computer Use server is picked up too. A command that would only open a desktop app, rather than start an MCP server, is never launched.

## Servers start when they are needed

Downstream servers are not started when the router starts. The catalog is built once and saved to `~/.cache/autorouter/catalog.json`, and a server is started only when one of its capabilities is first called.

## How a search is ranked

Retrieve, then rerank.

1. **BM25** over every capability. It is always on and has no dependencies. The tokenizer splits camelCase and snake_case (`get_user` becomes `get`, `user` and `getuser`) and weights the fields: name ×3, keywords ×2, description ×1, schema ×0.5.
2. **Embeddings**, if you configure them (Voyage or OpenAI). Scores are normalised and combined as half BM25, half cosine similarity. A provider that is absent or unreachable is not an error: the search falls back to BM25 alone.
3. **A selector model** reranks the shortlist.

## The selector model

The selector should be the cheapest model in whichever client you are using. There are three ways to reach one, tried in this order under `"mode": "auto"`:

| Backend | How | When it is used |
| --- | --- | --- |
| `sampling` | `sampling/createMessage` back to the client | The client declares the capability. Few do, and Claude Code does not |
| `api` | HTTPS to Anthropic, OpenAI or Ollama | `selector.apiKeyEnv` names a variable that is set |
| `cli` | `claude -p` or `codex exec`, headless | One of those CLIs is on `PATH` |

The CLI backend is the one that usually runs. Sampling is the protocol's own answer and almost nothing implements it. The API backend needs a key that someone with a Claude Code subscription has no reason to own. The client's CLI, meanwhile, is already signed in, so the router reuses that login with nothing to configure and no second bill.

What that costs is process startup, which makes a CLI selector slower than a direct request. That is why a configured API key still comes first. A ranking is remembered per query and candidate set for the life of the process, so the cost is paid once per distinct search.

The CLI is run as a reranker and nothing else: with no tools, no settings, no thinking budget and an empty MCP config (`--bare --tools "" --setting-sources ""` and `--strict-mcp-config` for Claude Code; `--ephemeral -s read-only` and `mcp_servers={}` for Codex). The empty tool list is a matter of correctness before it is a saving: a selector that could edit files would be a different program. The empty MCP config keeps the selector from loading the catalog the router exists to keep out of context, or from starting the router again.

`"mode": "off"` skips reranking and returns index order, which is fast, free and noticeably worse. [Configuration](/docs/configuration#the-selector) has every selector setting.

## Promotion

Where the client refetches its tool list on `notifications/tools/list_changed`, a tool the model uses is promoted to a real, first-class tool. From then on the model makes an ordinary call: the client validates arguments against the real schema, the permission prompt names the real tool rather than `call_capability`, and the router is not in the path at all. It becomes a loader that decides what is in the tool list, rather than a middleman on every call.

Promotion waits for the first successful call (`"activation": "lazy"`), because a promoted tool is permanent context and a search hit is not evidence of need: most of what a search matches is never called. `"eager"` promotes every hit, and `"off"` routes everything through `call_capability` and carries no tool definitions at all.

Where the client does not refetch, the schema travels in the search result and the call goes through `call_capability`. [Supported clients](/docs/clients#promotion-and-the-proxy-path) lists which clients do which.

## Search and run in one step

`find_capabilities({ query, arguments, auto: true })` runs the top hit in the same request, saving a round trip, but only when the hit is unambiguous:

- it is a tool, and
- it leads the runner-up by at least 0.25 of the normalised index score, or, when the selector ranked the hits, its confidence is at least 0.7 and 0.25 ahead of the next, and
- the arguments fit its schema (required properties, basic types, enums, and no unknown keys where the schema forbids them), and
- it is not behind a `confirm` gate. Auto never bypasses confirmation.

Otherwise it returns the normal search result with one line saying why it did not run.
