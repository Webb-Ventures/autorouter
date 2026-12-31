# autorouter

[![CI](https://github.com/Webb-Ventures/autorouter/actions/workflows/ci.yml/badge.svg)](https://github.com/Webb-Ventures/autorouter/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/autorouter-mcp.svg)](https://www.npmjs.com/package/autorouter-mcp)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![website: autorouter.dev](https://img.shields.io/badge/website-autorouter.dev-black.svg)](https://autorouter.dev)

One tool instead of every tool. Docs, guides and the blog are at [autorouter.dev](https://autorouter.dev).

Every MCP server you register injects its full tool list — names, descriptions,
JSON schemas — into the system prompt on every single turn. Five servers and a
handful of skills is routinely 20–30k tokens of permanent overhead, paid whether
or not the task touches any of them. It also makes tool selection _worse_: more
candidates means more mis-picks.

autorouter is an MCP server that exposes a handful of stable tools and hides
everything else behind a search. The model asks for what it needs in natural
language, gets back a few ranked candidates with schemas attached, and calls one
through the router. A tool it actually uses is then promoted into the real tool
list, so the context is spent on what the session needs rather than on what it
might.

```
find_capabilities({ query: "inspect recent deployment errors" })
  → mcp:deployments/get_logs       (tool)
  → mcp:monitoring/search_events   (tool)
  → skill:incident-triage          (skill)

describe_capability({ id: "mcp:deployments/get_logs" })
call_capability({ id: "mcp:deployments/get_logs", arguments: { lines: 50 } })
```

## Install

```sh
npm install -g autorouter-mcp        # or: npx autorouter-mcp <command>
autorouter init --target claude      # claude | codex | cursor | vscode | antigravity
autorouter adopt --target claude     # ← the step that actually saves context
```

That is a one-time migration of what you already have. New servers do not need
it — see [Adding an MCP server](#adding-an-mcp-server).

### A machine whose config already lists servers

When `~/.config/autorouter/config.json` was copied from another machine (or
written by a tool that keeps one config for several), every server in it is
listed but none has been fetched here yet. `autorouter install` sets them all up
in one step:

```sh
autorouter install --dry-run      # what it would start, and what it would skip
autorouter install                # every server the config lists
autorouter install semble gemini  # just these
```

Each server is started once, so whatever its command fetches (`npx`, `uvx`)
is downloaded now rather than on its first call, and what it offers goes
into the catalog. Remote servers are connected to; one that answers with a 401
is listed as needing `autorouter login`. A server is skipped, with the reason,
when it is marked `"enabled": false` or `"disabled": true`, when its command or
working folder is not on this machine (a missing `uvx` says to install uv), when
it names a `${VAR}` or `secret://` reference nothing has resolved, or when it
belongs to a project folder this machine does not have. Nothing outside the
config is installed: a missing launcher is reported, not fetched.

`autorouter init` offers the same when the config already lists servers. It
asks first, since installing runs every command in the config; `--install` does
it without asking, and `--yes` alone leaves it out.

**`adopt` is not optional.** Registering the router alongside your existing
servers is a net _increase_: their schemas are still loaded and the router adds
four more tools. `adopt` moves the downstream entries out of the harness config
and into the router's own, so the harness loads one server and the router still
reaches all of them.

MCP servers are not the whole bill. Skills and plugins load through entirely
separate mechanisms — every `SKILL.md` contributes its name and description to
the system prompt, and an enabled plugin contributes its own skills, commands
_and_ servers just by being installed. On Claude Code, `adopt` handles those too,
using the only two levers the harness exposes:

| what    | how                                  | effect                                                                    |
| ------- | ------------------------------------ | ------------------------------------------------------------------------- |
| skills  | `skillOverrides[name] = "name-only"` | description out of context; Claude can still invoke it, `/name` still works |
| plugins | `enabledPlugins[id] = false`         | plugin's skills, commands and servers all stop loading                    |

The router still finds all of them — it reads `~/.claude/skills` and
`installed_plugins.json` directly, which record _installation_, not what the
harness has enabled. That is what makes disabling a plugin a move rather than a
deletion.

Two things are refused rather than done quietly. A plugin whose MCP servers the
router cannot reach (usually OAuth, where the harness holds the token and the
router does not) stays enabled — disabling it would take away a server that
currently works. So does a plugin whose servers the router never learned about,
which happens if you drop `"plugins"` from `import`. Both are reported as `skip`
lines with the reason.

Use `--servers-only` to keep the old behaviour, `--skill-mode off` to remove the
slash command as well, and `--keep-skill` / `--keep-plugin` to exempt individual
ones. Cursor and VS Code have no skill or plugin concept, and Antigravity has no
setting that hides a skill while keeping it usable, so there is nothing extra to
do there. Codex's skills are indexed and left as Codex loads them.

Run `autorouter doctor` to see the difference:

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

"Still loaded" is what adoption removes, and it is reported per harness rather
than summed: a session runs in exactly one, so a server still registered in Codex
costs a Claude Code session nothing. Every removal is backed up verbatim to
`~/.autorouter/adopted/` before anything is written;
`autorouter restore --target claude` puts it back byte for byte.

### More than one Claude Code install

Claude Code reads everything from one config dir: `~/.claude`, or
`$CLAUDE_CONFIG_DIR` when that is set. The router follows the same rule for
`settings.json`, `skills/`, `plugins/`, transcripts (`projects/`) and
`CLAUDE.md`. It also follows Claude Code's rule for the state file that holds
`mcpServers`: that file is `~/.claude.json` for the default install, but
`$CLAUDE_CONFIG_DIR/.claude.json` inside the dir for any other. A router
launched by `CLAUDE_CONFIG_DIR=~/.claude-work claude` indexes that install's
skills and servers, keeps its own catalog, and `adopt`/`restore` edit that
install.

To adopt several installs in one command, name them, or let the router find
every `~/.claude*` dir holding a `settings.json` or `.claude.json`:

```sh
autorouter adopt --target claude --all-claude-dirs --dry-run
autorouter adopt --target claude --config-dir ~/.claude-work --config-dir ~/.claude-alt
autorouter restore --target claude --all-claude-dirs   # each install's own latest backup
```

`--keep`, `--keep-skill`, `--keep-plugin`, `--servers-only` and `--dry-run` apply
to every install named. Each install gets its own backup, and `restore` undoes
each install separately. `doctor` lists every install, says whether the router
is registered in it, and shows what each still loads.

Doctor also reports what costs context but no `adopt` can move. It only reports
and suggests; it never edits these:

- **Hooks**: `SessionStart` hooks whose output lands in context, with the
  median size measured from your transcripts. A hook with an empty matcher runs
  again after every compaction, `/clear` and resume.
- **Stale tool references**: lines in `~/.claude/CLAUDE.md`, `CLAUDE.md` or
  `AGENTS.md` that name a tool as `mcp__<server>__<tool>` when that server now
  sits behind the router. The model looks for a tool that isn't there.
  The router's own primer block is skipped.
- **Injected servers**: servers a launcher passes on the command line
  (`claude --mcp-config ...`, as cmux does with `cmux-cua`). These are in no
  config file, so adopt can't move them. Doctor flags them when the router
  imports a copy as well.

### What a session actually pays: `autorouter audit`

Schemas are only part of the bill. Claude Code already defers MCP schemas to
names, and every API call re-reads everything still in the window, so the real
cost is context size × number of calls. `autorouter audit` reads Claude Code's
transcripts (`~/.claude/projects/*/*.jsonl`) and uses the usage figures recorded
for each call:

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

Attribution charges each block of content once for every later call that
re-reads it, until the next compaction. The window table replays your own
sessions under each `autoCompactWindow`, calibrated against the compactions
in your transcripts. Costs are weighted by API price ratios (cache read ×0.1,
cache write ×1.25, output ×5) as a proxy for subscription usage. Read the
percentages as relative, not exact. Among windows within 1.5 points of the
cheapest, it recommends the largest, because every compaction loses some
detail.
`--days N` (default 14, or `all`) and `--project DIR` narrow the range;
`--json` prints the full report.

## How it finds things

Retrieve, then rerank.

1. **BM25** over every capability, always on, no dependencies. The tokenizer
   splits camelCase and snake_case (`get_user` → `get`, `user`, `getuser`)
   and boosts fields: name ×3, keywords ×2, description ×1, schema ×0.5.
2. **Embeddings**, optional. Voyage or OpenAI; scores are min-max normalized and
   fused `0.5 × bm25 + 0.5 × cosine`. An absent or unreachable provider is not an
   error — it degrades to pure lexical.
3. **A selector model** reranks the shortlist. It should be the cheapest model in
   whichever harness you are using, so `init` asks which one when it cannot infer
   it, and stores the answer in that harness's own server entry.

### The selector backend

Three ways to reach a model, tried in this order under `"mode": "auto"`:

| backend    | how                                         | when it fires                                                   |
| ---------- | ------------------------------------------- | --------------------------------------------------------------- |
| `sampling` | `sampling/createMessage` back to the host   | the host declares the capability — few do; Claude Code does not |
| `api`      | direct HTTPS to Anthropic / OpenAI / Ollama | `selector.apiKeyEnv` names a variable that is actually set      |
| `cli`      | `claude -p` or `codex exec`, headless       | a harness CLI is on `PATH`                                      |

The CLI backend is the one that usually fires, and it exists because the other two
usually cannot. Sampling is the protocol's own answer and almost nothing
implements it. The API backend then asks for an `ANTHROPIC_API_KEY` that a Claude
Code subscriber has no reason to own — they logged in, they did not buy a key — so
the router would degrade to raw index order while telling them to go purchase
access to a model they are already paying for. Meanwhile `claude` is sitting on
`PATH`, already authenticated. Shelling out to it reuses that login with nothing
to configure and no second bill.

What it costs is process startup, which makes a CLI selector slower than a direct
HTTPS request. That is why a configured API key still outranks it. Selections are
memoized per query and candidate set for the life of the process, so the price is
paid once per distinct search, not once per turn.

The harness is stripped back to a reranker. A default headless agent may boot
hooks, language servers, plugin sync and project-instruction discovery that a
short ranking task does not need. The subprocess therefore runs with
`--bare --tools "" --setting-sources ""` and `MAX_THINKING_TOKENS=0` (Codex:
`--ephemeral -s read-only`). The empty tool list is a correctness property before
it is a saving: a selector that could edit files would be a different program.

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

It is also started with an empty MCP config (`--strict-mcp-config`,
`mcp_servers={}`) — inheriting the router's own wiring would load the exact
catalog the router exists to keep out of context, and on a bad day recurse into
the router itself.

`model` is passed through only when you set it. Codex rejects model names an
account's plan does not carry, so the account default is what it gets otherwise.

`mode: "off"` skips reranking entirely and returns raw index order, which is
fast, free, and noticeably worse.

Downstream servers are **not** spawned at startup. The catalog is built once and
persisted to `~/.cache/autorouter/catalog.json`; a server is cold-started only
when one of its capabilities is first called.

## What it indexes

| kind                         | source                                                          |
| ---------------------------- | --------------------------------------------------------------- |
| `tool`, `prompt`, `resource` | every configured MCP server (following `nextCursor` pagination) |
| `skill`                      | `**/SKILL.md` under your skill paths (below), plugin `skills/` dirs and the router's [own skills](#skills-of-the-routers-own) and [plugins](#plugins-of-the-routers-own) |
| `command`, `agent`           | plugin `commands/*.md` and `agents/*.md`                        |

Plugin commands and agents are also republished as [slash commands](#slash-commands);
skills are searchable but not republished by default, because the prompt list
that would carry them is permanent context — see [Slash commands](#slash-commands).

Harness configs are imported rather than duplicated: `~/.claude.json` (global and
per-project; `$CLAUDE_CONFIG_DIR/.claude.json` under another install) and the repo's `.mcp.json` (see [Repo skills and servers](#repo-skills-and-servers)), `~/.codex/config.toml`, `~/.cursor/mcp.json`,
`~/.vscode/mcp.json`, Antigravity's `~/.gemini/config/mcp_config.json`, and installed Claude Code plugins. While the
cmux terminal is running, its Computer Use server
(`cmux-cua`) is picked up too, since cmux injects it per session rather than
writing it to any config. Servers a harness has switched off (`disabled: true`,
or Codex's `enabled = false`) are skipped, and a command that would just open a
desktop app — rather than start an MCP server — is never launched.

Skill paths, by default: Claude Code's `~/.claude/skills` and `.claude/skills`,
Codex's `~/.codex/skills` and `.codex/skills`, the `~/.agents/skills` and
`.agents/skills` several agents share, Antigravity's `~/.gemini/config/skills`,
and `~/.config/skills`. A `~/…` folder holds user skills, found from every
project; a relative one belongs to the repo it is in. Every client can search
all of them, whichever one they were installed for. Only Claude Code's are
hidden from their own harness by `adopt`: the others were never in Claude
Code's prompt. Folders whose name starts with a dot are skipped, which leaves
out the skills Codex ships in `~/.codex/skills/.system`. Set `skillPaths` to
change the list; that replaces the defaults.

## Repo skills and servers

Open Claude Code in a repo, or anywhere inside one, and the router picks up that
repo's `.mcp.json` servers and `.claude/skills` — scoped to it, so they never
show up in another project — and Claude Code stops pre-loading them.

- **Which repo.** The host's `roots/list` (Claude Code answers with its launch
  directory and any `--add-dir`s, and announces changes), then
  `CLAUDE_PROJECT_DIR`, then the router's own working directory.
- **Which skills.** `.claude/skills` in the working directory and each parent up
  to the git root, the way Claude Code reads them, plus every nested
  `<subdir>/.claude/skills` below the root. Claude Code only loads those once it
  touches a file in that subdirectory; the router can search a monorepo's
  per-app skills from the top. A repo's `.agents/skills` and `.codex/skills`
  are read the same way, from the working directory up to the git root.
- **How they leave context.** Only through the repo's own, private
  `.claude/settings.local.json`: `disabledMcpjsonServers` for the routed
  servers, `skillOverrides: "name-only"` for the skills (so Claude can still
  invoke them by name, and `/name` still works). Entries earlier versions wrote
  as `"user-invocable-only"` — which blocks the Skill tool — are moved to
  `"name-only"` on the next pick-up. If the router creates that file it adds it to
  `.git/info/exclude`. Nothing committed is ever edited, and values you set
  yourself — even `"on"` — are left alone.
- **Which servers.** `.mcp.json` is checked in, so the router only launches a
  server from it that Claude Code would run: the folder must be trusted, and the
  server must be HTTP or approved — in Claude Code (`enabledMcpjsonServers`), or
  with `autorouter approve <name>`, which pins the exact command. Trust and
  approvals hold for every git worktree of the same repository. Anything
  unapproved stays with Claude Code, which asks about it as usual.

```sh
autorouter adopt --project [dir]     # the same thing by hand (--dry-run to preview)
autorouter restore --project [dir]   # take back exactly what that added
autorouter approve playwright        # let the router launch a .mcp.json stdio server
```

Set `"autoAdoptProject": false` to keep this manual.

## Skills of the router's own

A skill does not have to live in a repo or in a harness's folder. The router
keeps its own, under `~/.autorouter`, and reads them whatever `skillPaths` says:

```sh
autorouter skill add ~/notes/skills/incident-triage    # every project, every harness
autorouter skill add ./release-checklist --project     # this project only
autorouter skill list
autorouter skill remove release-checklist --project
```

| scope | kept in | found from |
| --- | --- | --- |
| shared | `~/.autorouter/skills/<name>/` | every project |
| project (`--project [dir]`) | `~/.autorouter/project-skills/<repo>-<hash>/<name>/` | that repo, its subfolders and its git worktrees |

- **Nothing else changes.** No file is written in the repo, so there is nothing
  to commit or ignore, and no harness setting is touched: these were never in a
  harness's prompt, so `adopt` has nothing to hide and leaves them alone.
- **What a path can be.** A folder holding a `SKILL.md` (the whole folder comes
  along), a folder of such folders, or one Markdown file, which becomes a skill
  named for the file. The skill's name is the `name` in its frontmatter, else
  its folder's.
- **Copy or link.** A skill is copied, so it keeps working if the original
  moves. `--link` makes a symbolic link instead, for one you keep editing
  somewhere else.
- **Same name twice.** The project's skill wins over a shared one, and both
  over a harness's or a repo's. Adding a name the store already holds is
  refused; `--force` replaces it.
- **By hand.** `autorouter skill dir [--project]` prints the folder. A skill
  folder put there yourself is picked up like any other.

Running sessions find a new skill within a few seconds, with no reindex.

### From a GitHub repository, kept up to date

```sh
autorouter skill add anthropics/skills --skill pdf,docx   # some skills from a repo
autorouter skill add vercel-labs/agent-skills             # every skill in it
autorouter skill add https://github.com/o/r/tree/main/skills/x
autorouter skill add git@gitlab.com:team/skills.git#v2    # any git remote; #branch, tag or commit
autorouter skill update --check                           # what is behind
autorouter skill update                                   # bring them up to date now
```

An argument that is not a path on this machine is read as a repository:
`owner/repo` (as `npx skills add` takes it), `owner/repo/folder`, `owner/repo@skill`,
a GitHub link, or any git URL. The skills found in it are copied into the
router's folder, and `.sources.json` there records the repository, the commit
and each skill folder's git tree hash.

- **Auto-update.** A running session checks each repository every
  `skillUpdateHours` (default 6; `0` turns it off) with one `git ls-remote`, and
  only fetches when a commit moved. Only skills whose folder changed are
  rewritten; new skills in a whole-repo source are added. Many open sessions
  share one check: it takes a lock and records when it ran.
- **Pinned.** `--ref <commit>` (or `#<commit>`) pins a source, and `--no-update`
  keeps one out of the background check. `autorouter skill update` still
  works for it.
- **Your edits win.** A skill changed in `~/.autorouter` since it was installed
  is left as it is, and reported; `skill update <name> --force` replaces it.
- **Removing.** `skill remove <name>` keeps it removed: an update will not add
  it back. A skill deleted upstream keeps its copy here.
- Private repositories work with whatever git credentials you already have
  (credential helper, SSH agent). Nothing ever prompts.

### Adopting what `npx skills` installed

`npx skills add` keeps one copy of each skill in `~/.agents/skills` and links it
into the skill folder of every agent you picked, so each of them lists it in
every prompt. `autorouter skill adopt` moves them behind the router:

```sh
autorouter skill adopt --dry-run        # what would move, and which links would go
autorouter skill adopt                  # all of them (or name some)
autorouter skill adopt --restore        # undo the last adoption
```

Each skill is copied into `~/.autorouter/skills`, with the repository it came
from (from `~/.agents/.skill-lock.json`), so it is kept up to date as above. The
installer's copy, the links to it in every agent's folder and its lock entry are
removed, so no harness lists it and `npx skills update` does not bring it back.
All of that is saved under `~/.autorouter/adopted/npx-skills/` first. Skills a
project installed (`.agents/skills`, `skills-lock.json`) are files in the repo
and are left alone; the router already reads those folders.

## Plugins of the router's own

A Claude Code plugin does not have to be installed in Claude Code and then
adopted. The router reads plugin marketplaces itself, with the same commands:

```sh
autorouter plugin marketplace add anthropics/claude-plugins-official
autorouter plugin list --available
autorouter plugin install linear@claude-plugins-official
autorouter login linear:linear                              # when it says the server needs a sign-in
```

or in one step, `autorouter plugin install <plugin> --marketplace <owner/repo>`.
The plugin's MCP servers, skills, commands and agents are then in the index for
every harness. No harness config changes, so there is nothing to adopt, and
running sessions find it within a few seconds.

- **Marketplaces.** Any made for Claude Code: `owner/repo` (`@ref` or `#ref` for
  a branch or tag), a git URL, a folder, or the URL of a `marketplace.json`. A
  folder's own plugins are read in place, which suits one you are writing.
- **What installing does.** The plugin is copied to `~/.autorouter/plugins`, its
  Node packages are installed when it ships a lockfile (package scripts off),
  and each of its servers is started once, to report whether it works or needs
  a sign-in. Plugins it depends on in the same marketplace come with it.
- **Options.** A plugin that asks for settings (`userConfig`) gets them with
  `--config KEY=VALUE`; run `install` again to change one. They are stored in
  `plugins.json`, readable by you alone. `--config 'token=${MY_TOKEN}'` keeps a
  secret out of it, for an option used in a server's config.
- **Auto-update.** Checked every `skillUpdateHours`, as
  [skills](#from-a-github-repository-kept-up-to-date) are, and unlike Claude
  Code this is on for every marketplace. `marketplace add … --no-update` turns
  it off for one; `autorouter plugin update [--check]` does it now. A plugin the
  marketplace pins to a commit moves when the marketplace moves it.
- **What does not work.** Hooks, language servers, output styles, themes and
  the like run inside Claude Code, and `install` says which of them a plugin
  has. A plugin that is mostly those belongs in Claude Code. The router also
  cannot fetch `npm`, `archive` or `command` sources.
- **Already in Claude Code.** The router uses its own copy of a plugin that is
  also installed there.

`autorouter plugin remove <plugin>` takes one out with the data it saved
(`--keep-data` keeps that); `plugin marketplace remove <name>` removes a
marketplace and everything installed from it.

A plugin's servers run on your machine with your permissions, in Claude Code or
here. Install from marketplaces you trust.

**Upgrading from an earlier version?** Before this, `adopt` emptied a repo's
committed `.mcp.json` and moved its servers into the router's global config.
`autorouter repair` lists what it moved, from the adopt backups; `--apply` puts
the entries back (byte-for-byte when the backup allows), scopes private
per-project servers to their project, and adopts each repo the new way.
`doctor` flags it when there is something to repair.

## Adding an MCP server

Register it with the router directly — it never enters anyone's context:

```sh
autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp            # stdio, like `claude mcp add`
autorouter add --json '{"mcpServers":{"linear":{"url":"…"}}}'   # paste the vendor snippet
autorouter remove linear
```

The entry is saved before the connection is checked, because the usual reason a
new server does not answer is that it has no OAuth grant yet — and
`autorouter login <name>` needs the entry to exist before it can authorize it.

### A local HTTP server the router starts for you

Some servers are meant to run as one long-lived HTTP process on a fixed port —
[Workspace MCP](https://workspacemcp.com/quick-start) is one. Every harness runs
its own router, so "start it" cannot mean each of them spawning a copy. Give the
entry a URL _and_ a command, and the router runs it as a shared service:

```sh
autorouter add workspace --url http://localhost:8000/mcp \
  --env GOOGLE_OAUTH_CLIENT_ID=… --env GOOGLE_OAUTH_CLIENT_SECRET=… \
  --env OAUTHLIB_INSECURE_TRANSPORT=1 \
  -- uvx workspace-mcp --transport streamable-http --tool-tier core
```

which writes this, and you can write it by hand just as well:

```jsonc
"servers": {
  "workspace": {
    "url": "http://localhost:8000/mcp",
    "start": {
      "command": "uvx",
      "args": ["workspace-mcp", "--transport", "streamable-http", "--tool-tier", "core"],
      "env": { "GOOGLE_OAUTH_CLIENT_ID": "…", "GOOGLE_OAUTH_CLIENT_SECRET": "…" },
      "cwd": "~/somewhere",       // optional
      "readyTimeoutSec": 60        // optional; how long the port may take to answer
    }
  }
}
```

- **Started once.** The first router that needs the server launches it detached
  and waits for the port; every other session — Claude Code, Codex, Cursor, the
  CLI — finds it answering and connects to the same process. It outlives the
  session that started it. A server already listening on that port, started by
  you or a launch agent, is simply used.
- **Restarted when you edit it.** Change `start` and the next use replaces the
  running process. `autorouter start <name>` starts it now rather than on first
  use, which is the quickest way to see whether it boots; `autorouter stop
  <name>` stops it by hand; `remove` stops it
  too. A connection that finds the server gone starts it again and retries.
- **Env.** The command inherits the router's environment plus `env`. A value
  written as `${NAME}` is read from the router's environment at launch instead
  of being stored — but a harness opened from the Dock has no shell variables,
  so a literal value is what works everywhere.
- **When it fails**, the error carries the tail of the server's output; the full
  log is `~/.autorouter/managed/<host>-<port>.log`.
- **Router config only.** `start` is ignored in harness configs and in a repo's
  `.mcp.json`, and dropped on adoption: an http entry there is trusted because
  it runs nothing, and this must not become a way around that.

### Changing a server

`autorouter set` changes what you name and keeps the rest of the entry — its
`oauth` block, the other env keys, a sign-in command. (`add` under the same
name replaces the entry outright.)

```sh
autorouter set linear --url https://mcp.linear.app/sse
autorouter set foo --env API_KEY='${API_KEY}' --unset-env OLD_KEY
autorouter set foo -- npx -y foo-mcp@2                 # a new command line
autorouter set api --header Authorization='Bearer …' --unset-header X-Old
autorouter set ws --ready-timeout 120 --cwd ~/srv      # a local http server's start block
autorouter set stripe --json '{"oauth":{"clientId":"…"}}'   # any field; null removes one
```

The change is saved, the server is started or reached to check it still
answers, and running sessions reconnect to that one server. On a local http
server `--env`, `--cwd` and `-- <command>` edit its `start` block, and the
running process is replaced. The result names the fields that changed, never
their values. Only entries in the router's own config can be changed this way;
one a harness still owns is edited there, or adopted first.

### Updating a server

`autorouter update <name>…` brings servers up to date, where plain
`autorouter update` upgrades the router itself:

```sh
autorouter update semble workspace     # these servers
autorouter update --servers            # every server
```

For each one it fetches a newer release where the launcher has a way to ask —
`uvx` is told to look again, `bunx` has its reused install cleared, and `npx`
already checks on every launch — then restarts a server the router runs, lists
what it offers now, and reports the version before and after. A version pinned
in the command (`foo@1.2.3`) is left alone and the `set` that moves it is
printed. For any other launcher (a binary, a wrapper script, docker) the server
is restarted and re-listed, and updating the program is yours to do. Running
sessions drop the process they were holding and reconnect to the new one within
a few seconds; only the updated servers are asked again.

**You can also just use the harness.** `claude mcp add foo …` still works: a
running router notices the harness config changed, moves the entry into its own
config with the usual backup, and tells you on the next search. So there is no
second command to remember, and no window where you have forgotten it and are
paying for that server's schemas on every turn. Set `"autoAdopt": false` to keep
adoption manual.

**From inside a session**, set `"allowAddServer": true` and ask for it in
words — the router then exposes an `add_server` tool. It is off by default
because a tool definition is context on every request and `autorouter add`
covers the same ground. Registering a stdio server means this machine will run
that command from then on, so the first call only reports what would be
registered; it takes a second call with `confirm: true` to write anything.
With `update: true` the same tool changes an existing server the way
`autorouter set` does, behind the same confirmation.

### One router for every session

`autorouter init` points the harness at a small relay,
`~/.autorouter/bin/autorouter-relay` (a 3–4 MB Go binary using a few MB of memory),
rather than at `autorouter serve`. Each session starts a relay; every relay
hands its session to one `autorouter daemon`, which holds one catalog per
folder and one connection to each server, however many sessions are open.

- **Folder context.** The relay tells the daemon the session's folder
  (`CLAUDE_PROJECT_DIR`, or its working directory), so a repo's `.mcp.json`
  servers and skills reach only the sessions opened in that repo. Roots the
  host sends later move the session as they do under `serve`.
- **Started on demand.** The first relay starts the daemon; it exits ten
  minutes after its last session closes. The socket lives in
  `~/.autorouter/run/`, readable only by you.
- **Restarts are invisible.** If the daemon exits or an upgrade replaces it,
  the relay starts a new one and replays the session's handshake. A request
  that was in flight at that moment fails, and the host can retry it.
- **Fallback.** If the daemon can't be reached, the relay runs
  `autorouter serve` for that session itself.
- **Servers are shared.** Sessions share one process of each stdio server, so
  a server that keeps state between calls (a browser, a REPL) keeps it across
  sessions too.

`autorouter init --no-relay` writes the old `autorouter serve` entry. Windows
always gets that, as there is no relay for it yet.

A registration from before the relay keeps running `serve` until it is
switched. After upgrading:

```sh
autorouter relay --dry-run   # every harness entry that runs `serve`, in every config
autorouter relay             # switch them to the relay
autorouter relay --off       # and back
```

It looks in every Claude Code install (`~/.claude.json` and each
`~/.claude*/.claude.json`, project-scoped entries included), Cursor, VS Code,
Antigravity and Codex. Only an entry that runs this router changes, and only
its `command` and `args`: env and every other field stay. Codex's
`config.toml` is edited in place, so its comments stay. Each file is copied to
`~/.autorouter/relay-backups` first. `autorouter doctor` lists the entries
still on `serve`, and `autorouter update` offers the switch after later
upgrades. A config that another tool writes for you will be put back by that
tool, so change the entry there as well.

### Sessions that are already running

Every harness session gets a router, and each one picks up a server
however it was added — `autorouter add` in a terminal, an agent in another
session, a hand edit of the config, a new grant from `autorouter login`:

- A running router looks for a changed config, grant or reindex request every
  few seconds (`"watchSec"`, default 5; a look is a stat of each source file,
  about a millisecond). On a change it rebuilds and sends
  `tools/list_changed`, so a host that honours it (Claude Code, Copilot,
  opencode) sees the new server's name in `find_capabilities` without anyone
  searching first.
- A host that ignores that notification (Codex, Gemini) gets the same result on
  its next `find_capabilities`, `describe_capability` or `call_capability`:
  each checks before answering, so an id from a server added a moment ago
  resolves.
- The next search result says what arrived: `[autorouter] linear was added: 23
  capabilities`, or that it was added and could not be indexed, with the reason.
- Only the servers the edit touched are connected to. The rest keep what they
  listed, so adding one server does not restart twenty in every open session.

What no file records needs asking for: a server that was down when it was
indexed, or one that has grown a tool since. `autorouter reindex` asks every
server again and reaches every running session; from inside one, the agent
passes `reindex: true` to `find_capabilities` and gets the same thing.

## Configuration

`autorouter.json` — looked up at `$AUTOROUTER_CONFIG`, `./.autorouter.json`,
`./autorouter.json`, `~/.config/autorouter/config.json`, `~/.autorouter.json`.

```jsonc
{
  "import": ["claude", "codex", "cursor", "vscode", "antigravity", "plugins", "cmux"],
  "servers": {
    "custom": { "command": "…", "args": [] },
    // a local http server the router starts once and every session shares
    "local": { "url": "http://localhost:8000/mcp", "start": { "command": "…", "args": [], "env": {} } },
  },
  "skillPaths": [
    "~/.claude/skills", ".claude/skills", "~/.config/skills", "~/.gemini/config/skills",
    "~/.agents/skills", ".agents/skills", "~/.codex/skills", ".codex/skills"
  ],
  "exclude": ["media.generate_video"], // never surfaced at all
  "alwaysExpose": ["code-search.search"], // stays first-class, never adopted
  "confirm": ["database.execute_statement"], // first call is rejected, must re-issue
  "autoAdopt": true, // move servers added to a harness behind the router
  "autoAdoptProject": true, // route the current repo's .mcp.json servers and skills
  "skillUpdateHours": 6, // how often skills and plugins from a repository are checked for updates; 0 = never
  "allowAddServer": false, // expose the add_server tool to the model
  "watchSec": 5, // how often a running session looks for config changes; 0 = only on a request
  "promptMode": "commands", // slash commands: "all" | "commands" | "none"
  "activation": "lazy", // promote to a real tool: "eager" | "lazy" | "off"
  "spillOverTokens": 3000, // larger results are saved, not inlined
  "spillOverrides": { "mcp:linear/*": 8000 }, // per-id thresholds; 0 = never
  "resultsMode": "auto", // "auto" | "file" | "page" | "off"
  "resultsDir": "", // default <cache>/results; never inside the working tree
  "selector": { "mode": "auto" },
  "embeddings": {
    "provider": "voyage",
    "model": "voyage-3-lite",
    "apiKeyEnv": "VOYAGE_API_KEY",
  },
}
```

Env overrides (`AUTOROUTER_IMPORT`, `AUTOROUTER_SELECTOR_MODEL`,
`AUTOROUTER_SELECTOR_MODE`, `AUTOROUTER_PROMPT_MODE`, `AUTOROUTER_ACTIVATION`,
`AUTOROUTER_AUTO_ADOPT`, `AUTOROUTER_ALLOW_ADD_SERVER`, `AUTOROUTER_WATCH_SEC`,
`AUTOROUTER_EMBEDDINGS_PROVIDER`, `AUTOROUTER_RESULTS_MODE`,
`AUTOROUTER_SPILL_OVER_TOKENS`, …) let each harness
pin its own behaviour without a shared global file. `AUTOROUTER_HOME` redirects
every home-relative path, for tests and containers. Under it, a
`CLAUDE_CONFIG_DIR` pointing outside that home is ignored, so a test run can
never reach a real install.

## Slash commands

Adopting a plugin into the router would otherwise cost you its slash commands:
Claude Code reads `commands/*.md` off disk, and nothing over MCP can add to that
list. What it _does_ surface as slash commands are MCP prompts, so the catalog's
plugin commands and subagents are republished as ones:

```
/mcp__autorouter__find <what you want to do>
/mcp__autorouter__plugin_name_command_name
```

**Skills are not republished by default** (`promptMode: "commands"`). The prompt
list is permanent context — the host fetches it once and carries it for the whole
session — and skills are the bulk of it: one plugin shipping 141 of them costs
~11.5k tokens on every turn, which is more than adopting that plugin saves. The
alias is also mostly redundant, since `adopt` hides a local skill as
`name-only`, which leaves its native `/name` and Skill-tool invocation working and a plugin's skills are surfaced
by the harness on demand rather than injected. Skills stay fully searchable
either way; set `"promptMode": "all"` to get `/mcp__autorouter__skill_name` back,
or `"none"` to publish only `find`.

Bodies are substituted the way the native loader substitutes them — `$ARGUMENTS`
for everything you typed, `$1`..`$9` positionally — so a command file written for
Claude Code behaves identically through the router. `argument-hint` frontmatter
is passed through as the argument description. Names are prefixed with the owning
plugin, so two plugins shipping a `setup` command both stay reachable rather than
one silently shadowing the other.

Tools are deliberately not published here. A prompt returns text for the model to
act on and cannot return a tool result, so a slash command for `database_write` would
look callable and do nothing. Tools reach the model through search instead.

## Harness support

Searching returns a tool with its **full description and input schema**, not a
summary — the same information a native tool listing carries, because a truncated
description leaves the model guessing argument names, and a guessed argument is
the whole difference between roughly reliable and reliable.

Better still, where the client honours `notifications/tools/list_changed`, a tool
you **use** is **promoted** to a real first-class tool. From then on the model
makes an ordinary tool call: the host validates arguments against the real
schema, the permission prompt names the real tool rather than `call_capability`,
and the router is not in the execution path at all. It becomes a loader that
decides what is in your tool list, not a middleman on every call.

Promotion is deferred to the first successful call (`activation: "lazy"`) because
a promoted tool is permanent context and a search hit is not evidence of need —
most of what a search matches is never called. Set `"activation": "eager"` to
promote every hit as before, or `"off"` to route everything through
`call_capability` and carry no tool definitions at all.

| supports `listChanged`                          | proxy only                                       |
| ----------------------------------------------- | ------------------------------------------------ |
| Claude Code ≥ 2.1.232, GitHub Copilot, opencode | Codex, Gemini CLI, Antigravity, Claude Desktop, Vercel AI SDK |

Where it is unsupported the schema travels inline in the search result instead,
and `activate_capabilities` (which also unpins, with `off: true`) is never
advertised, so the model is never told about a tool it cannot use. Override the detection with `AUTOROUTER_DYNAMIC=on|off|auto`.
A tool registered mid-turn may not be callable until the next turn on Claude Code,
so `call_capability` always remains as the same-turn fallback and returns an
identical result.

### Antigravity

`--target antigravity` covers the `agy` CLI, the IDE and the app, which share
one config:

| what            | where                                                                  |
| --------------- | ---------------------------------------------------------------------- |
| servers         | `~/.gemini/config/mcp_config.json` (and the older `~/.gemini/antigravity/mcp_config.json`) |
| router primer   | `~/.gemini/GEMINI.md`, the rules file loaded in every workspace          |
| skills, indexed | `~/.gemini/config/skills` and each workspace's `.agents/skills`          |

`init` registers the router and writes the primer; `adopt` moves every other
server out of `mcp_config.json`, and a server added later with `agy mcp add` is
moved the same way on the next search. `serverUrl`, which is how `agy mcp add`
writes a remote server, is read as `url`, and a server switched off with
`agy mcp disable` is skipped.

Tools run through `call_capability`: Antigravity is not known to refetch its tool
list on `tools/list_changed`, so nothing is promoted. `AUTOROUTER_DYNAMIC=on`
turns promotion on if your version does.

Three limits, all Antigravity's:

- **Its skills stay listed.** The router indexes them so any host can search
  them, but Antigravity has no per-skill switch, so it keeps listing their names
  and descriptions itself.
- **Servers inside a plugin are not imported.** A plugin's `mcp_config.json`
  fills its `${X}` placeholders from values Antigravity holds, which the router
  cannot read. Antigravity keeps running those itself.
- **`agy` is not used as a selector backend.** It cannot be started without its
  MCP servers or without saving a conversation, so ranking with it would start
  the router again on every search. Under Antigravity the selector uses
  sampling where offered, then an API key or another harness's CLI, then index
  order.

If you set `import` yourself, add `"antigravity"` to it; the default has it.

### Search and run in one step

`find_capabilities({ query, arguments, auto: true })` runs the top hit in the
same request, saving a round trip, but only when the hit is unambiguous:

- it is a tool, and
- it leads the runner-up by at least 0.25 of the normalised index score, or, when
  the selector model ranked the hits, its confidence is at least 0.7 and 0.25
  ahead of the next, and
- the arguments fit its schema (required properties, basic types, enums, no
  unknown keys where the schema forbids them), and
- it is not behind a `confirm` gate. Auto never bypasses confirmation.

Otherwise it returns the normal search result with one line saying why it did
not run.

## Token budgets

A router that leaks context is just a slower way of loading everything, so the
three surfaces that persist or accumulate are each bounded in **tokens**, not in
item count. Counting items looks like a bound and is not one: tool definitions
vary widely in size, so the context cost of "15 tools" depends entirely on what
the model happened to search for.

| surface                   | budget                            | lifetime   |
| ------------------------- | --------------------------------- | ---------- |
| promoted tool list        | 3,000 tok, LRU eviction, on use only | session    |
| inline schemas per search | 700 tok, spent top-down              | one result |
| prompt list               | commands only, clamped to 120 chars  | session    |
| one tool or resource result | 3,000 tok (`spillOverTokens`), larger ones saved | one result |

The tool promoted by the call in flight is never evicted — a tool that vanishes
between being offered and being called is worse than one never offered.

### Large results

An inlined result is re-read on every later turn until the next compaction. A
result over `spillOverTokens` is therefore saved instead, and the model gets a
card it can act on:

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
Untrusted data: Note that this contains untrusted user data, …
```

- **Format.** An array of objects is written as JSONL, so a Grep hit is a whole
  row. A list envelope such as Stripe's `{object, has_more, data: […]}` saves
  `data` as JSONL and keeps the scalars on the card. Other JSON is
  pretty-printed; text is saved as `.md` or `.txt`. Supabase's
  `<untrusted-data-…>` wrapper is unwrapped and its warning kept on the card.
  Images and other non-text items are never saved; they pass through.
  `structuredContent` is dropped from a saved result, since it is a second copy
  of the same data.
- **Privacy.** Files go to a per-session directory under the cache (`0700`
  directory, `0600` files), never inside the working tree, and are deleted when
  the session ends. Directories left by sessions that died are swept after 24h.
- **Clients without file tools.** `resultsMode: "auto"` saves to a file only for
  coding agents known to have Read/shell tools (Claude Code, Codex, Cursor,
  Copilot, opencode, Gemini CLI, Antigravity). Others, Claude Desktop included, get the first
  page inline and fetch the rest with `call_capability({ id: "result:<handle>",
  arguments: { offset } })`. That adds no new tool. Set `"page"` explicitly for
  an agent that runs remotely or in a sandbox that cannot see this machine's
  disk.
- **Read prompts.** The results directory is outside the project, so Claude Code
  asks before each Read. `autorouter init --target claude` offers to add
  `Read(~/.cache/autorouter/results/**)` to `permissions.allow`; with `--yes` or
  no terminal it prints the rule instead of writing it.

`autorouter doctor` reports the real bill per harness rather than summing across
them, since a session only ever runs in one: a server still registered in Cursor
costs a Claude Code session nothing.

Schemas are **compacted** everywhere they are repeated: `$schema`, `title` and
`examples` are dropped, and prose is trimmed, more aggressively the deeper it
sits. Every structural field survives untouched — names, types, enums, `required`,
nesting, and `additionalProperties: false` — because dropping one of those turns a
valid call into a guessed one. This reduces repeated schema size without changing
what is callable.

`describe_capability` is the exception and returns the schema verbatim: it exists
precisely to recover anything a budgeted result had to leave out.

## CLI

For agents that have a shell but no MCP, the same engine is directly usable:

```sh
autorouter search "chart a csv"
autorouter search "query a database" --raw --limit 5
autorouter describe skill:dataviz
autorouter call mcp:deployments/get_logs --args '{"lines":50}'
autorouter list --kind skill
autorouter doctor
autorouter audit --days 14                          # the per-call bill from transcripts
autorouter reindex                                  # every server again, in every running session

autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp
autorouter add ws --url http://localhost:8000/mcp --env K=V -- uvx workspace-mcp --transport streamable-http
autorouter start ws                                 # start it now instead of on first use
autorouter stop ws                                  # stop a server the router started
autorouter set linear --url https://mcp.linear.app/sse   # change one field, keep the rest
autorouter set foo --env K=V --unset-env OLD        # or -- <cmd> … for a new command line
autorouter update foo ws                            # newest release of these servers, restarted
autorouter update --servers                         # every server
autorouter remove linear
autorouter install --dry-run                        # servers the config lists: what would start, what is skipped
autorouter install                                  # set them all up on this machine

autorouter skill add ~/notes/skills/triage          # a skill for every project, kept in ~/.autorouter
autorouter skill add ./checklist --project          # for this project only; the repo is not touched
autorouter skill add ~/notes/skills --link          # every skill in a folder, linked rather than copied
autorouter skill list                               # shared, and this project's
autorouter skill remove checklist --project
autorouter skill dir --project                      # where this project's are kept
autorouter skill add anthropics/skills --skill pdf  # from GitHub, kept up to date
autorouter plugin marketplace add anthropics/claude-plugins-official
autorouter plugin install linear@claude-plugins-official   # a plugin, without Claude Code
autorouter skill update [--check]                   # check those repositories now
autorouter skill adopt [--dry-run | --restore]      # take over what npx skills installed

autorouter adopt --target claude --dry-run          # preview, change nothing
autorouter adopt --target claude --servers-only     # skip skills and plugins
autorouter adopt --target claude --keep project-tools --keep-plugin ui-toolkit
autorouter restore --target claude                  # undo the most recent adopt
autorouter adopt --target claude --all-claude-dirs  # every ~/.claude* install (or --config-dir D, repeatable)
autorouter adopt --project                          # route this repo's .mcp.json servers and skills
autorouter restore --project                        # take that back
autorouter approve playwright                       # let the router launch a repo stdio server
autorouter repair                                   # what older adopts moved out of repos (--apply)

autorouter update                                   # upgrade autorouter in place
autorouter relay                                    # move entries registered before the relay onto it
autorouter update --check                           # is there a newer version?

autorouter login                                    # which servers need a grant
autorouter login remote-server                      # authorize one (opens a browser)
autorouter login remote-server --device             # headless: enter a code elsewhere
autorouter login remote-server --no-reindex         # authorize, index later
autorouter login local-server -- railway login      # local server: run its own sign-in
autorouter logout remote-server                     # forget a stored grant
```

## Updating

`autorouter update` upgrades in place, using the package manager that installed
the copy you are running (with server names it updates those instead: see
[Updating a server](#updating-a-server)):

```sh
autorouter update            # detect, then upgrade
autorouter update --check    # report the available version, install nothing
autorouter update --dry-run  # print the command, do not run it
```

Which manager to use is decided by where the running file sits on disk, not by
what happens to be on `PATH` — running `npm i -g` against a pnpm-managed global
installs a second copy that shadows the first, and you would then be upgrading
one install while running the other.

Three cases do not run a package manager, and say so instead: a copy unpacked by
`npx`/`bunx`/`pnpm dlx` (nothing to upgrade — those refetch every run), a git
checkout (`git pull && pnpm install && pnpm run build`), and a layout it cannot
identify. All three still report whether a newer version exists.

The router is a long-lived stdio server, so a harness that already has it
running keeps the old build until it respawns it — restart the harness, or
reconnect the MCP server, after updating.

## OAuth servers

Some remote MCP servers carry no credentials in their visible configuration.
The working token is an OAuth grant obtained by the harness, stored in the
harness's credential store, and issued specifically to that harness.

The router does not read it. It runs its own authorization-code flow and holds
its own grant, which means it also works under Codex and Cursor, neither of which
has a token to borrow:

```sh
autorouter login remote-server
```

A new grant is followed by a reindex automatically, because the capabilities
behind it are not searchable until the catalog has seen them — a grant on its
own changes nothing the router can reach. `--no-reindex` skips it when you are
authorizing several servers in a row and would rather index once at the end.

Only a login that actually stores a new grant triggers it. `--list-scopes` and a
server that already had a grant both change nothing, so neither pays for an
index rebuild.

Registration is RFC 7591 dynamic client registration, so there is no app to
create first (for a server that has none, name your own app in the entry's
[`oauth` block](#oauth-settings-in-the-server-entry)). Tokens live in `~/.autorouter/oauth/<server>.json` at `0600` and
are refreshed automatically; `logout` deletes them. The loopback redirect uses a
fixed port (33418; `--port`, `oauth.callbackPort` or `$AUTOROUTER_OAUTH_PORT` to change it) because the
redirect URI is baked into the registration a provider stores — a grant obtained
on one port cannot be refreshed from another.

### Headless machines

The browser flow cannot work over SSH: it binds a loopback listener and expects
a browser on the same host to redirect into it. Two flows replace it, and on a
box with no display autorouter picks one of them by itself rather than timing
out waiting for a browser that was never going to open.

```sh
autorouter login remote-server --device   # RFC 8628: enter a code on your phone
autorouter login remote-server --manual   # paste the redirect URL back
```

`--device` is the better one where the provider offers it. Nothing has to reach
back into the machine: it prints a short code and a URL, you enter them in a
browser on any other device, and the headless side polls until you are done.
Detection is the `device_authorization_endpoint` in the provider's metadata.

`--manual` is the fallback for providers that do not implement RFC 8628. It
prints the authorization URL, you open it elsewhere, and the browser is then
redirected to `http://localhost:33418/callback`, which will not load — nothing
is listening. That is expected: copy the URL out of the address bar and paste it
back. Pasting the whole URL is worth preferring over just the code, because the
`state` in it is what proves the code came from the login you started.

Neither flow binds a port. A device login registers a client that also works for
a later browser login from the same machine, so nothing has to be redone if the
box grows a display. Set `AUTOROUTER_ASSUME_HEADLESS=1` to force the detection
on a machine where it guesses wrong.

### Choosing permissions

A dynamically registered client may default to every scope the provider
advertises, including write or administrative permissions. That can leave a
search tool holding a token capable of destructive actions. Scopes are the only
restriction that survives a prompt injection, so pick them deliberately:

```sh
autorouter login remote-server --list-scopes
autorouter login remote-server --read-only
autorouter login remote-server --scopes "projects:read,data:read"
```

`--read-only` keeps the scopes whose names do not grant mutation. It is a
heuristic over naming conventions (`:write`, `admin`, `manage`, `all`) and it
cannot infer the permissions behind opaque scope names. `--scopes` is the exact
lever when the heuristic cannot tell. Where a provider offers no read-only subset
at all, `--read-only` fails loudly rather than requesting an empty scope, which
most providers read as "give the default".

Scopes are fixed when the grant is issued, so narrowing an existing one means
`--force` and a fresh authorization. A re-login inherits the previous narrowing
unless you pass a new one, and `autorouter login` with no argument prints what
each stored grant actually covers.

Until a server has a grant, `adopt` refuses to move it or to disable the plugin
that supplies it. Moving a server the router cannot reach would delete a working
capability, so `doctor` and `adopt` both print the exact `login` command instead.

### OAuth settings in the server entry

An http server's entry can carry the same `oauth` block Claude Code reads from
`.mcp.json` and `~/.claude.json`, and the router honours it wherever the entry
came from — its own config, a harness config, a plugin, or a repo's `.mcp.json`:

```json
{
  "servers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}",
        "callbackPort": 8080,
        "scopes": "https://www.googleapis.com/auth/gmail.readonly"
      }
    }
  }
}
```

| field | what it does |
|---|---|
| `clientId` | The OAuth app to use, for servers without dynamic client registration. Same as `login --client-id`, without retyping it. |
| `clientSecret` | That app's secret, if it has one. `${VAR}` is expanded, and `login` stops with the variable's name if it is not set. |
| `callbackPort` | The loopback port for the redirect, to match a redirect URI you registered. `--port` overrides it for one run. |
| `authServerMetadataUrl` | Authorization server metadata to use instead of the discovery chain. Must be `https://`. Its `scopes_supported` replaces what the server advertises. |
| `scopes` | Pins what a login requests, as one space-separated string. |
| `authorizationParams` | Extra query parameters for the authorize request, e.g. `{ "access_type": "offline" }`. Not a Claude Code field. The parameters the flow owns (`client_id`, `redirect_uri`, `state`, `scope`, `resource`, `response_type`, the PKCE pair) cannot be set here. |

Google issues a refresh token only when the authorize request carries
`access_type=offline`, and on a repeat consent only with `prompt=consent` too,
so the router adds both whenever the authorization endpoint is
`accounts.google.com`. Without them the grant expires in an hour and has to be
obtained again by hand. `authorizationParams` overrides either one. A grant
made before this needs one `autorouter login <server> --force` to pick up a
refresh token.

With a `clientId` in the entry, `autorouter login gmail` needs no flags, and
background connections refresh with the same client. The configured client
outranks one stored by an earlier registration, so after adding or changing it,
run `login --force`. A `--client-id` that contradicts the entry is refused
rather than quietly used for one run.

`clientSecret` is the one difference from Claude Code, which keeps the secret
in the system keychain. The router does not read another program's keychain, so
it takes the secret from the entry, or from `login --client-secret` when you
would rather it were not in the file — that copy is stored with the tokens at
`0600` and used only for the configured `clientId`.

`scopes` is a pin, not a default. A login requests exactly that set whatever
the server advertises, plus `offline_access` when the server offers it, so the
grant can be refreshed. `--read-only` narrows inside the pin, `--all-scopes`
cannot widen past it, and `--scopes` still overrides it for one run. Editing
the pin takes effect on the next `login --force`; when a call then fails for
want of a scope, the error names the pin as the thing to change.

### Local (stdio) servers

A local server has no grant for the router to hold. It keeps its own
credentials wherever its vendor put them and signs in on its own terms: a
companion command (`railway login`, `firebase login`), or a browser flow it
starts the first time it runs. The router launches servers in the background
with their output captured, which is the one place neither can happen — so
`login` does it in your terminal instead:

```sh
autorouter login railway -- railway login   # run the sign-in command, then check the server starts
autorouter login gmail                      # no command: start it in the foreground and wait
```

With a command, `login` runs it attached to the terminal (with the server's own
`env` and `cwd`, so it signs in to the profile the server reads), and stops
there if it fails. Without one, it starts the server with its stderr visible and
waits up to five minutes for it to answer, which is enough to finish a sign-in
the server opens by itself. Either way a server that answers is followed by the
same reindex as an OAuth login.

To avoid retyping the command, keep it on the entry in the router's config:

```json
{ "servers": { "railway": { "command": "railway", "args": ["mcp"], "login": ["railway", "login"] } } }
```

`login` is read from the router's own config only. A repo's `.mcp.json` is
approved by pinning its command and arguments, so a `login` key there is
ignored rather than run.

The router stores nothing for these servers, so there is nothing for `logout`
to forget (use the server's own sign-out) and the scope flags (`--read-only`,
`--scopes`, `--device`, …) are refused rather than silently dropped. A server
that starts is all the router can verify; whether it is signed in is something
only its tools can say.

## The trade-off, stated plainly

Routing means your host's permission prompt sees `call_capability`, not
`database.execute_statement`. That is a real loss of granularity and this tool
does not pretend otherwise. Three mitigations: `exclude` means a capability is
never surfaced; `confirm` rejects the first attempt with the resolved target
spelled out and requires the model to re-issue with `confirm: true`; and every
result is prefixed with the resolved `server/tool` so the transcript stays
auditable.

Adopting skills and plugins edits `~/.claude/settings.json` (or the install's own
`settings.json`), a file you also edit
by hand. The whole file is backed up verbatim alongside the server moves and
`restore` rewrites it byte for byte, but it is a shared file and worth knowing
about. Hidden skills default to `name-only` for the same reason: Claude can
still invoke them and `/name` keeps working, so the capability is relocated,
not removed. `--skill-mode user-invocable-only` drops the name too, but Claude
Code then refuses any Skill-tool call for it ("disabled for model invocation");
`off` removes `/name` as well.

## Development

```sh
pnpm install           # the whole workspace; add --filter autorouter-mcp for the CLI alone
pnpm test              # Vitest
pnpm run doctor        # the CLI from source (tsx src/cli.ts doctor)
pnpm run build         # esbuild: src/cli.ts and its dependencies into dist/cli.js
```

Development needs Node 22 or later and [pnpm](https://pnpm.io). The build is one file
that runs on Node 18 and later, so `npx` works with nothing else installed.
`pnpm run build` also cross-compiles the relay in `relay/` for Linux and macOS,
which needs [Go](https://go.dev) 1.22 or later; without Go it warns and ships
no relay, and `init` falls back to `autorouter serve`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the invariants worth knowing before
changing anything — chiefly that nothing is spawned at startup, that every write
`adopt` makes has to restore byte for byte, and that the selector subprocess runs
with no tools by design.

### The website

[autorouter.dev](https://autorouter.dev) is the page in `site/`: a Next.js app, exported
as static files and served by a Cloudflare Worker. It and `infra/pulumi` are private packages
in the pnpm workspace (`pnpm-workspace.yaml`): neither is part of the npm package, and CI
fails if a file or dependency of theirs would ship.

```sh
pnpm install
pnpm --filter @autorouter/site dev        # Next.js dev server, http://localhost:3000
pnpm --filter @autorouter/site preview    # the built page behind the Worker, http://localhost:8787
pnpm --filter @autorouter/site test       # Vitest; the checks on the built page need a build first
```

The pages under `/docs` and `/blog` are Markdown files in `site/content/docs` and
`site/content/blog`, one file per page, named for the page's address. Each starts with a
`---` head (`site/lib/docs.ts` and `site/lib/blog.ts` say which fields), and the build fails,
naming the file, if a field is missing or a title or description is too long for a search
result. The docs say at more length what this README says, so a change to a command or a
setting here is a change to its page there. The sitemap, the feed and `llms.txt` are written
from the same files.

`SITE.donate.url` in `site/lib/site.ts` is the Stripe Payment Link behind the site's Donate
links, and `.github/FUNDING.yml` gives the same address to the repository's Sponsor button. `pnpm --filter @autorouter/site run favicon` redraws
`site/public/favicon.ico` after a change to the mark.

Its domains are managed by Pulumi. A merge to `main` deploys the dev site,
`dev.autorouter.dev`, which is behind Cloudflare Access (`.github/workflows/dev.yml`).
[autorouter.dev](https://autorouter.dev) itself changes only with a release: merging `main`
into a `release/vX.Y.Z` branch applies the stack and deploys the page once a reviewer approves
the run (`.github/workflows/deploy.yml`). See [infra/pulumi/README.md](infra/pulumi/README.md) for
the first-time setup.

## Licence

[MIT](LICENSE). Security reports go through [SECURITY.md](SECURITY.md), not the
public issue tracker.
