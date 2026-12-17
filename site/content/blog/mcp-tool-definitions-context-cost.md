---
title: Why MCP servers use so much of your context window
description: Every MCP server loads its full tool list into the prompt on every turn. What that costs, how to measure it on your own setup, and what a router changes.
date: 2026-12-10
keywords: MCP context window, MCP token usage, tool definitions, Claude Code context, MCP server overhead
---

Connect a coding agent to a few MCP servers and it gets slower to reach the point. The reason is not the servers' work. It is what they put in the prompt before any work starts.

## Every server is loaded on every turn

Each MCP server you register adds its whole tool list to the system prompt: names, descriptions and JSON schemas. That happens on every request, whether or not the task uses any of those tools. Five servers and a handful of skills is routinely 20 to 30 thousand tokens of overhead that never goes away.

It also makes tool choice worse. A longer tool list does not make an agent more capable. More candidates means more wrong picks, and the tool the task needs is harder to find among the ones it does not.

## Skills and plugins are part of the bill

MCP servers are not the only source. Skills and plugins load through separate mechanisms:

- Every `SKILL.md` adds its name and description to the system prompt.
- An enabled plugin adds its own skills, commands and servers just by being installed.

So a setup that looks modest in an MCP config can still carry a large prompt.

## Measure your own setup

`autorouter doctor` adds up what your servers, skills and plugins cost when every one of them is exposed directly, and what the router's own tools cost instead. This is the report from one example setup:

```text
## Context cost
  exposing everything: ~87,524 tokens
  router surface:      ~752 tokens
  best case:           ~86,772 tokens saved (99%)

  per harness (a session only ever runs in one):
    codex   still loaded ~35,500 → saves ~51,272 (59%)
    claude, cursor, vscode: fully adopted → saves ~86,772 (99%)
```

Your figures depend on what you have installed. The numbers are reported per harness rather than summed, because a session runs in exactly one: a server still registered in Codex costs a Claude Code session nothing.

## What a session actually pays

Schemas are only part of it. Every API call re-reads everything still in the window, so the real cost is the size of the context multiplied by the number of calls. `autorouter audit` reads Claude Code's own transcripts and uses the usage figures recorded for each call:

```text
## What fills it (tokens × calls each stays in context)
   30.1%   1.44B  startup overhead (system prompt, tools, skills, CLAUDE.md)
   23.2%   1.11B  carried over through compaction (kept turns, re-attached files)
   15.4%  735.5M  Claude's thinking (kept in context)
   13.9%  666.0M  Bash output
```

It charges each block of content once for every later call that re-reads it, until the next compaction. It also replays your sessions under different `autoCompactWindow` settings and recommends one. Read the percentages as relative, not exact: costs are weighted by API price ratios as a stand-in for subscription usage.

## What a router changes

autorouter is an MCP server that exposes a handful of stable tools and puts everything else behind a search. The model asks for what it needs in plain language, gets back a few ranked candidates with their schemas attached, and calls one:

```text
find_capabilities({ query: "inspect recent deployment errors" })
  → mcp:deployments/get_logs       (tool)
  → mcp:monitoring/search_events   (tool)
  → skill:incident-triage          (skill)

describe_capability({ id: "mcp:deployments/get_logs" })
call_capability({ id: "mcp:deployments/get_logs", arguments: { lines: 50 } })
```

Where the client supports it, a tool the session actually uses is then promoted into the real tool list. The context is spent on what the session needs rather than on what it might.

## The trade-off

Routing has a cost, and it is worth stating. Until a tool is promoted, your host's permission prompt shows `call_capability` rather than the tool's own name. That is a real loss of detail. Three things offset it:

- A capability listed under `exclude` is never surfaced.
- A capability listed under `confirm` has its first call rejected with the resolved target spelled out, and the model has to ask again explicitly.
- Every result is prefixed with the server and tool that ran, so the transcript can still be audited.

If that trade suits you, [setting it up takes three commands](/blog/set-up-autorouter-claude-code).
