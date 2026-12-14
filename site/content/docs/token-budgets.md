---
title: Token budgets and large results
label: Token budgets
description: How autorouter bounds what it adds to context: the promoted tool list, schemas in search results, slash commands, and results too large to inline.
section: Concepts
order: 3
---

A router that leaks context is a slower way of loading everything. So each surface that persists or accumulates is bounded in tokens, not in item count. Counting items looks like a bound and is not one: tool definitions vary widely in size, so the cost of "15 tools" depends on what the model happened to search for.

## The budgets

| Surface | Budget | Lasts for |
| --- | --- | --- |
| Promoted tool list | 3,000 tokens, least recently used evicted first, filled on use only | The session |
| Schemas inlined in one search | 700 tokens, spent from the top hit down | One result |
| Slash command list | Commands only, each description clamped to 120 characters | The session |
| One tool or resource result | 3,000 tokens (`spillOverTokens`); larger ones are saved | One result |

The tool promoted by the call in flight is never evicted. A tool that vanishes between being offered and being called is worse than one never offered.

## Schemas are compacted, never restructured

Wherever a schema is repeated, `$schema`, `title` and `examples` are dropped, and prose is trimmed, more aggressively the deeper it sits. Every structural field survives untouched: names, types, enums, `required`, nesting, and `additionalProperties: false`. Dropping one of those turns a valid call into a guessed one.

`describe_capability` is the exception. It returns the schema verbatim, because it exists to recover anything a budgeted result had to leave out.

## Large results

An inlined result is re-read on every later turn until the next compaction. A result over `spillOverTokens` is therefore saved, and the model gets a card it can act on:

```
[supabase/execute_sql]
~65,660 tokens — saved to a file instead of inlined.
file:   ~/.cache/autorouter/results/s-92a09d15c963/execute_sql-4043fc1a.jsonl  (2,000 rows, one JSON object per line)
fields: id:string  email:string  plan:string  created_at:string  spend_cents:int  note:null|string
sample: {"id":"cus_000001","email":"user1@example.com","plan":"pro",…}
        (2 more)
Query it, don't read it whole: Grep for values (each hit is one whole row), Read with offset/limit, or
  jq -c 'select(.plan == "pro")' <file>
No file access? call_capability({ id: "result:4043fc1a", arguments: { offset: 0 } }) pages it.
```

### What is written

- An array of objects is written as JSONL, so a search hit in the file is a whole row.
- A list envelope such as Stripe's `{object, has_more, data: […]}` saves `data` as JSONL and keeps the scalar fields on the card.
- Other JSON is pretty-printed. Text is saved as `.md` or `.txt`.
- Supabase's `<untrusted-data-…>` wrapper is unwrapped, and its warning is kept on the card.
- Images and other non-text items are never saved; they pass through.
- `structuredContent` is dropped from a saved result, since it is a second copy of the same data.

### Where it goes

Files go to a per-session directory under the cache, never inside the working tree. The directory is readable only by you (`0700`, files `0600`) and is deleted when the session ends. Directories left behind by sessions that died are swept after 24 hours. `resultsDir` moves the location.

### Clients without file tools

`"resultsMode": "auto"` saves to a file only for coding agents known to have Read or shell tools: Claude Code, Codex, Cursor, Copilot, opencode, Gemini CLI and Antigravity. Others, Claude Desktop included, get the first page inline and fetch the rest with:

```
call_capability({ id: "result:<handle>", arguments: { offset } })
```

That adds no new tool. Set `"resultsMode": "page"` yourself for an agent that runs remotely or in a sandbox that cannot see this machine's disk.

### Read prompts in Claude Code

The results directory is outside the project, so Claude Code asks before each Read. `autorouter init --target claude` offers to add `Read(~/.cache/autorouter/results/**)` to `permissions.allow`. With `--yes`, or with no terminal, it prints the rule instead of writing it.

## Changing the thresholds

```jsonc
{
  "spillOverTokens": 3000,                    // larger results are saved, not inlined
  "spillOverrides": { "mcp:linear/*": 8000 }, // per-id thresholds; 0 = never save
  "resultsMode": "auto",                      // "auto" | "file" | "page" | "off"
  "resultsDir": ""                            // default <cache>/results
}
```

See [Configuration](/docs/configuration) for where this file lives.
