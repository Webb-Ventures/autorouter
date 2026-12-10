---
title: Measuring context cost with doctor and audit
label: Measuring context cost
description: Use autorouter doctor to see what your tool definitions cost per client, and autorouter audit to see what filled your Claude Code sessions.
section: Concepts
order: 2
---

Two commands measure two different things. `doctor` counts the definitions your client loads before you type anything. `audit` reads what your sessions actually paid for, call by call.

## doctor: what is loaded up front

```sh
autorouter doctor
```

```
## Context cost
  exposing everything: ~87,524 tokens
  router surface:      ~752 tokens
  best case:           ~86,772 tokens saved (99%)

  per harness (a session only ever runs in one):
    codex   still loaded ~35,500 → saves ~51,272 (59%)
    claude, cursor, vscode: fully adopted → saves ~86,772 (99%)

## Not yet adopted
  codex
    servers: project-tools, docs-search, issue-tracker
    → autorouter adopt --target codex
```

That is an example report. Reading it:

- **Exposing everything** is what the definitions cost if every server, skill and plugin is loaded directly.
- **Router surface** is what the router's own tools cost.
- **Still loaded** is what adoption would remove. It is reported per client and never summed, because a session runs in exactly one: a server still registered in Codex costs a Claude Code session nothing.
- **Not yet adopted** names what is left and prints the command that moves it.

Where there is more than one Claude Code install, `doctor` lists each, says whether the router is registered in it, and shows what each still loads.

## What doctor reports but cannot move

Some things cost context and are outside what `adopt` can change. `doctor` reports them and suggests what to do. It never edits them.

- **Hooks.** `SessionStart` hooks whose output lands in context, with the median size measured from your transcripts. A hook with an empty matcher runs again after every compaction, `/clear` and resume.
- **Stale tool references.** Lines in `~/.claude/CLAUDE.md`, `CLAUDE.md` or `AGENTS.md` that name a tool as `mcp__<server>__<tool>` when that server now sits behind the router. The model looks for a tool that is not there.
- **Injected servers.** Servers a launcher passes on the command line (`claude --mcp-config …`). These are in no config file, so `adopt` cannot move them. `doctor` flags them when the router imports a copy as well.

## audit: what a session actually pays

Schemas are only part of the bill. Every API call re-reads everything still in the window, so the real cost is context size multiplied by the number of calls. `autorouter audit` reads Claude Code's transcripts (`~/.claude/projects/*/*.jsonl`) and uses the usage figures recorded for each call.

```sh
autorouter audit --days 14
```

```
## Context bill
  avg context per call   181k
  input processed        4.79B (96% cache reads)
  compactions            269 (median 317k before → 90k after)

## What fills it (tokens × calls each stays in context)
   30.1%   1.44B  startup overhead (system prompt, tools, skills, CLAUDE.md)
   23.2%   1.11B  carried over through compaction (kept turns, re-attached files)
   15.4%  735.5M  Claude's thinking (kept in context)
   13.9%  666.0M  Bash output
   ...

## Compaction window (replay, API-equivalent cost)
  autoCompactWindow: 350000 (~/.claude/settings.json)
     window    change  compactions  avg context
       140k    -26.9%          834         102k
       170k    -25.9%          559         116k  ← recommended
       350k      0.0%          173         196k  ← current
```

### How to read it

- **What fills it** charges each block of content once for every later call that re-reads it, until the next compaction. A large result read early in a long session costs far more than its size suggests.
- **Compaction window** replays your own sessions under each `autoCompactWindow`, calibrated against the compactions in your transcripts.
- Costs are weighted by API price ratios (cache read ×0.1, cache write ×1.25, output ×5) as a stand-in for subscription usage. Read the percentages as relative, not exact.
- Among windows within 1.5 points of the cheapest, `audit` recommends the largest, because every compaction loses some detail.

### Options

| Option | What it does |
| --- | --- |
| `--days N` | Only transcripts modified in the last N days. The default is 14; `all` reads everything |
| `--project DIR` | Only sessions started in that directory |
| `--json` | Prints the full report as JSON |

`audit` reads Claude Code's transcripts, so it has nothing to report for the other clients.

## What to do with the numbers

- Servers, skills or plugins still loaded: [adopt them](/docs/adopting).
- Tool results dominating the bill: the router already saves oversized results to a file instead of inlining them. See [Token budgets](/docs/token-budgets#large-results).
- Startup overhead dominating after adoption: look at what `doctor` lists under hooks and at the size of your `CLAUDE.md`.
