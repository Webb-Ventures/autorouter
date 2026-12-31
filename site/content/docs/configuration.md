---
title: Configuration: autorouter.json and environment variables
label: Configuration
description: Every setting in autorouter.json, where the file is looked up, the selector and embeddings blocks, and the environment variables that override them.
section: Reference
order: 1
---

The router runs with no configuration at all: it imports what your clients already have. A config file is for adding servers of its own and changing how it behaves.

## Where the file is

The first of these that exists is used:

1. `$AUTOROUTER_CONFIG`
2. `./.autorouter.json`
3. `./autorouter.json`
4. `~/.config/autorouter/config.json`
5. `~/.autorouter.json`

## A full example

```jsonc
{
  "import": ["claude", "codex", "cursor", "vscode", "antigravity", "plugins", "cmux"],
  "servers": {
    "custom": { "command": "…", "args": [] },
    // a local http server the router starts once and every session shares
    "local": { "url": "http://localhost:8000/mcp", "start": { "command": "…", "args": [], "env": {} } }
  },
  "skillPaths": [
    "~/.claude/skills", ".claude/skills", "~/.config/skills", "~/.gemini/config/skills",
    "~/.agents/skills", ".agents/skills", "~/.codex/skills", ".codex/skills"
  ],
  "exclude": ["media.generate_video"],
  "alwaysExpose": ["code-search.search"],
  "confirm": ["database.execute_statement"],
  "autoAdopt": true,
  "autoAdoptProject": true,
  "skillUpdateHours": 6,
  "allowAddServer": false,
  "watchSec": 5,
  "promptMode": "commands",
  "activation": "lazy",
  "spillOverTokens": 3000,
  "spillOverrides": { "mcp:linear/*": 8000 },
  "resultsMode": "auto",
  "resultsDir": "",
  "selector": { "mode": "auto" },
  "embeddings": { "provider": "voyage", "model": "voyage-3-lite", "apiKeyEnv": "VOYAGE_API_KEY" }
}
```

## What is indexed

| Key | What it does |
| --- | --- |
| `import` | Which sources to read servers from: the five clients, installed Claude Code `plugins`, and `cmux`. If you set it yourself, list every one you want |
| `servers` | Servers registered with the router itself. `autorouter add`, `set` and `remove` edit this. See [Adding and managing servers](/docs/servers) |
| `skillPaths` | Directories searched for `SKILL.md` files. The defaults cover Claude Code (`.claude/skills`), Codex (`.codex/skills`), the shared `.agents/skills`, Antigravity and `~/.config/skills`, each in the home directory and in the repo. Setting it replaces the defaults |
| `exclude` | Capabilities that are never surfaced at all |
| `alwaysExpose` | Capabilities that stay first-class tools and are never adopted |
| `confirm` | Capabilities whose first call is rejected and must be issued again with `confirm: true` |

## What happens automatically

| Key | Default | What it does |
| --- | --- | --- |
| `autoAdopt` | `true` | Moves a server added to a client's config behind the router |
| `autoAdoptProject` | `true` | Routes the current repo's `.mcp.json` servers and skills. See [Repo skills and servers](/docs/repo-skills-and-servers) |
| `skillUpdateHours` | `6` | How often a running session checks the repositories skills and plugins were added from (`autorouter skill add owner/repo`, `autorouter skill adopt`, `autorouter plugin install`) and updates the ones that changed. `0` turns it off |
| `allowAddServer` | `false` | Exposes the `add_server` tool to the model |
| `watchSec` | `5` | How often a running session looks for config changes. `0` means only when a request arrives |

## What reaches the prompt

| Key | Default | What it does |
| --- | --- | --- |
| `activation` | `"lazy"` | When a tool is promoted to a real tool: `"lazy"` on its first successful call, `"eager"` on every search hit, `"off"` never |
| `promptMode` | `"commands"` | Which slash commands are published: `"all"`, `"commands"` or `"none"`. See [Slash commands](/docs/slash-commands) |
| `spillOverTokens` | `3000` | Results larger than this are saved rather than inlined |
| `spillOverrides` | none | Thresholds per capability id, with `*` wildcards. `0` means never save |
| `resultsMode` | `"auto"` | How a large result comes back: `"auto"`, `"file"`, `"page"` or `"off"` |
| `resultsDir` | the cache | Where saved results go. Never inside the working tree |

[Token budgets](/docs/token-budgets) explains the result settings.

## The selector

The selector is the model that reranks a search's shortlist. [How it works](/docs/how-it-works#the-selector-model) explains the three backends.

```jsonc
"selector": {
  "mode": "auto",          // auto | sampling | cli | api | off
  "provider": "cli",
  "cliCommand": "claude",  // only needed if the binary is not under its usual name
  "model": "haiku",
  "candidates": 30,
  "maxResults": 8,
  "timeoutMs": 20000       // raised automatically to the backend's own floor
}
```

| Key | What it does |
| --- | --- |
| `mode` | Which backend to use. `"auto"` tries sampling, then an API key, then a client's CLI. `"off"` returns index order |
| `apiKeyEnv` | The name of the environment variable that holds an API key. The API backend is used only when that variable is set |
| `cliCommand` | The CLI to run, when it is not under its usual name |
| `model` | Passed through only when you set it |
| `candidates` | How many index hits the selector is shown |
| `maxResults` | How many it may return |
| `timeoutMs` | How long the selector may take. Raised automatically to the backend's own minimum |

`autorouter init` stores the model you choose as `AUTOROUTER_SELECTOR_MODEL` in the router's entry in that client's config, so each client ranks with its own cheapest model.

## Embeddings

Embeddings are optional. With a provider configured (Voyage or OpenAI), a search combines BM25 with cosine similarity, half and half. If the provider is absent or unreachable, the search uses BM25 alone and reports no error.

```jsonc
"embeddings": { "provider": "voyage", "model": "voyage-3-lite", "apiKeyEnv": "VOYAGE_API_KEY" }
```

## Environment variables

Environment variables override the file, which lets each client pin its own behaviour without a shared global config: set them in the router's entry in that client's MCP config.

| Variable | Overrides |
| --- | --- |
| `AUTOROUTER_CONFIG` | The config file's path |
| `AUTOROUTER_IMPORT` | `import` |
| `AUTOROUTER_SELECTOR_MODE` | `selector.mode` |
| `AUTOROUTER_SELECTOR_MODEL` | `selector.model` |
| `AUTOROUTER_EMBEDDINGS_PROVIDER` | `embeddings.provider` |
| `AUTOROUTER_PROMPT_MODE` | `promptMode` |
| `AUTOROUTER_ACTIVATION` | `activation` |
| `AUTOROUTER_AUTO_ADOPT` | `autoAdopt` |
| `AUTOROUTER_ALLOW_ADD_SERVER` | `allowAddServer` |
| `AUTOROUTER_WATCH_SEC` | `watchSec` |
| `AUTOROUTER_SKILL_UPDATE_HOURS` | `skillUpdateHours` |
| `AUTOROUTER_RESULTS_MODE` | `resultsMode` |
| `AUTOROUTER_SPILL_OVER_TOKENS` | `spillOverTokens` |

Four more change behaviour that has no key in the file:

| Variable | What it does |
| --- | --- |
| `AUTOROUTER_DYNAMIC` | `on`, `off` or `auto`: whether used tools are promoted, overriding what the router infers about the client |
| `AUTOROUTER_OAUTH_PORT` | The loopback port for OAuth redirects (default 33418) |
| `AUTOROUTER_ASSUME_HEADLESS` | Set to `1` to treat this machine as having no browser during `login` |
| `AUTOROUTER_HOME` | Redirects every home-relative path, for tests and containers. Under it, a `CLAUDE_CONFIG_DIR` pointing outside that home is ignored, so a test run cannot reach a real install |

The router also follows `CLAUDE_CONFIG_DIR` the way Claude Code does, and reads `CLAUDE_PROJECT_DIR` when the client does not say which repo it is in.

## Files the router writes

| Path | What it holds |
| --- | --- |
| `~/.cache/autorouter/catalog.json` | The catalog of everything indexed |
| `~/.cache/autorouter/results/` | Large results, per session, deleted when the session ends |
| `~/.autorouter/adopted/` | Backups of everything `adopt` removed |
| `~/.autorouter/oauth/<server>.json` | OAuth grants, readable only by you |
| `~/.autorouter/managed/<host>-<port>.log` | The output of a local HTTP server the router started |
