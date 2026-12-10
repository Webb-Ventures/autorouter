---
title: What fills a Claude Code session: reading autorouter audit
description: autorouter audit reads your Claude Code transcripts and shows what your context was spent on, call by call, and which compaction window would cost least.
date: 2026-12-10
keywords: Claude Code context usage, Claude Code token usage, autoCompactWindow, Claude Code compaction, autorouter audit
---

Tool definitions are the cost everyone counts, because they are there before you type anything. They are only part of the bill. Every API call re-reads everything still in the window, so what a session really pays is the size of its context multiplied by the number of calls.

`autorouter audit` measures that from your own sessions. It reads Claude Code's transcripts in `~/.claude/projects` and uses the usage figures recorded for each call.

```sh
autorouter audit --days 14
```

## The bill

```
## Context bill
  avg context per call   181k
  input processed        4.79B (96% cache reads)
  compactions            269 (median 317k before → 90k after)
```

This is the README's example report, and yours will differ. The first line is the number to watch: the average size of the context every call re-read.

## What fills it

```
## What fills it (tokens × calls each stays in context)
   30.1%   1.44B  startup overhead (system prompt, tools, skills, CLAUDE.md)
   23.2%   1.11B  carried over through compaction (kept turns, re-attached files)
   15.4%  735.5M  Claude's thinking (kept in context)
   13.9%  666.0M  Bash output
```

Each block of content is charged once for every later call that re-reads it, until the next compaction. That is why the percentages can surprise you: a large command output read early in a long session is paid for again on every call that follows.

In this example, startup overhead is the largest share. That is the part autorouter addresses directly, by moving servers, skill descriptions and plugins out of the prompt:

```sh
autorouter adopt --target claude --dry-run
autorouter doctor
```

## The compaction window

```
## Compaction window (replay, API-equivalent cost)
  autoCompactWindow: 350000 (~/.claude/settings.json)
     window    change  compactions  avg context
       140k    -26.9%          834         102k
       170k    -25.9%          559         116k  ← recommended
       350k      0.0%          173         196k  ← current
```

This table replays your own sessions under each `autoCompactWindow`, calibrated against the compactions in your transcripts. A smaller window compacts more often and keeps the average context lower.

`audit` does not simply recommend the cheapest row. Among windows within 1.5 points of the cheapest, it recommends the largest, because every compaction loses some detail.

## How far to trust the numbers

Costs are weighted by API price ratios (cache reads at 0.1, cache writes at 1.25, output at 5) as a stand-in for subscription usage. Read the percentages as relative, not exact.

## Narrowing it down

| Option | What it does |
| --- | --- |
| `--days N` | Only transcripts from the last N days. The default is 14, and `all` reads everything |
| `--project DIR` | Only sessions started in that directory |
| `--json` | The full report as JSON |

## What audit cannot move

`autorouter doctor` reports a few costs that no command moves for you: `SessionStart` hooks whose output lands in context, lines in `CLAUDE.md` that name a tool that now sits behind the router, and servers a launcher passes on the command line. It reports and suggests, and edits nothing.

[Measuring context cost](/docs/context-cost) in the documentation covers both commands in full.
