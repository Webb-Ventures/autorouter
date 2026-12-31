---
title: CLI reference: every autorouter command
label: CLI reference
description: Every autorouter command and option: search and call from a shell, adopt and restore, add and update servers, log in, and update the router.
section: Reference
order: 2
---

The same engine that serves MCP is usable from a shell, which also makes the router available to an agent that has a shell but no MCP. Run any command as `autorouter <command>`, or without installing as `npx autorouter-mcp <command>`.

## Search and call

| Command | What it does |
| --- | --- |
| `autorouter search <query>` | Finds capabilities for a request |
| `autorouter describe <id>` | Shows a capability's schema or instructions |
| `autorouter call <id> [--args JSON]` | Runs a capability |
| `autorouter list [--kind K]` | Lists everything in the catalog |
| `autorouter reindex` | Asks every server again, in every running session |
| `autorouter serve` | Runs as an MCP server over stdio. This is what runs when no command is given |

```sh
autorouter search "chart a csv"
autorouter search "query a database" --raw --limit 5
autorouter describe skill:dataviz
autorouter call mcp:deployments/get_logs --args '{"lines":50}'
autorouter list --kind skill
```

| Option | What it does |
| --- | --- |
| `--raw` | `search`: skips the selector model and shows the index's ranking |
| `--kind K` | Restricts to `tool`, `skill`, `prompt`, `resource`, `command` or `agent` |
| `--server S` | Restricts to one server |
| `--limit N` | The most results to return |
| `--json` | Machine-readable output |

## Measure

| Command | What it does |
| --- | --- |
| `autorouter doctor` | Shows what is reachable, what your setup costs with and without the router, and what is not yet adopted |
| `autorouter audit` | The context bill from Claude Code transcripts. `--days N` (default 14, or `all`), `--project DIR`, `--json` |

See [Measuring context cost](/docs/context-cost).

## Set up, adopt and restore

| Command | What it does |
| --- | --- |
| `autorouter init --target <client>` | Registers the router with `claude`, `codex`, `cursor`, `vscode` or `antigravity` |
| `autorouter adopt --target <client>` | Moves that client's other MCP servers, and on Claude Code its skills and plugins, behind the router |
| `autorouter restore --target <client>` | Undoes the most recent adopt |
| `autorouter adopt --project [dir]` | Routes a repo's `.mcp.json` servers and skills |
| `autorouter restore --project [dir]` | Takes back exactly what that added |
| `autorouter approve [server…]` | Lets the router launch these `.mcp.json` stdio servers. With no name, all unapproved ones |
| `autorouter repair [--apply]` | Lists repo servers that early versions of `adopt` moved into the global config; `--apply` puts them back |

| Option | What it does |
| --- | --- |
| `--yes` | `init`, `adopt`: does not prompt |
| `--dry-run` | `adopt`: shows what would move and changes nothing |
| `--force` | `adopt`: proceeds even if a server is unreachable |
| `--keep S` | `adopt`: leaves server S registered in the client. Comma-separated |
| `--keep-skill S` | `adopt`: leaves skill S loaded. Comma-separated |
| `--keep-plugin P` | `adopt`: leaves plugin P enabled. Comma-separated |
| `--servers-only` | `adopt`: moves MCP servers only |
| `--skill-mode M` | `adopt`: `name-only` (default), `user-invocable-only` or `off` |
| `--config-dir D` | `adopt`, `restore` with `--target claude`: acts on the Claude Code install in D. Repeatable |
| `--all-claude-dirs` | `adopt`, `restore` with `--target claude`: every `~/.claude*` directory with a `settings.json` or `.claude.json` |
| `--project [D]` | `adopt`, `restore`, `approve`: acts on repo D (default: the current directory) |

See [Adopt and restore](/docs/adopting) and [Repo skills and servers](/docs/repo-skills-and-servers).

## The router's own skills

| Command | What it does |
| --- | --- |
| `autorouter skill add <path…>` | Copies a skill folder, a folder of them, or a Markdown file into `~/.autorouter`. `--project` keeps it to this repo, `--link` links instead of copying, `--force` replaces one of the same name |
| `autorouter skill add <owner/repo…>` | The same from a git repository: `owner/repo`, `owner/repo/folder`, `owner/repo@skill`, a GitHub link or any git URL, with `#ref` for a branch, tag or commit. `--skill a,b` takes only those, `--ref R` follows a branch or tag (a commit pins it), `--no-update` leaves it out of the background check |
| `autorouter skill update [name…]` | Checks the repositories skills came from and updates what changed. `--check` only reports, `--force` also replaces skills edited here |
| `autorouter skill adopt [name…]` | Moves skills `npx skills` installed globally behind the router, keeping their source so they stay up to date. `--dry-run` previews, `--restore` undoes the last one |
| `autorouter skill list` | Shared skills and this project's, with where each came from |
| `autorouter skill remove <name…>` | Takes one out; one from a repository stays out after an update |
| `autorouter skill dir` | Prints the folder they are kept in |

## The router's own plugins

These install a Claude Code plugin into the router alone, so there is nothing to adopt. Everything is kept in `~/.autorouter/plugins`.

| Command | What it does |
| --- | --- |
| `autorouter plugin marketplace add <source>` | Adds a plugin marketplace: `owner/repo` (`@ref` or `#ref`), a git URL, a folder, or the URL of a `marketplace.json`. `--no-update` leaves its plugins out of the background check |
| `autorouter plugin marketplace list` | The marketplaces added |
| `autorouter plugin marketplace update [name…]` | Fetches their plugin lists again |
| `autorouter plugin marketplace remove <name>` | Removes one, and the plugins installed from it |
| `autorouter plugin install <plugin[@marketplace]…>` | Installs a plugin's MCP servers, skills, commands and agents, starts each server once and says which need a sign-in. `--marketplace <source>` adds that marketplace first, `--config KEY=VALUE` sets an option the plugin asks for, `--force` fetches it again |
| `autorouter plugin update [plugin…]` | Brings plugins up to date now. `--check` only reports |
| `autorouter plugin list` | Installed plugins; `--available` lists everything the marketplaces offer |
| `autorouter plugin remove <plugin…>` | Takes one out with the data it saved; `--keep-data` keeps that |

Hooks, language servers, output styles and themes run inside Claude Code, so the router cannot use them. `install` names the ones a plugin has.

## Servers

| Command | What it does |
| --- | --- |
| `autorouter add <name> --url URL` | Registers an HTTP server with the router |
| `autorouter add <name> -- <cmd> …` | The same, for a stdio server |
| `autorouter add --json '<snippet>'` | The same, from a pasted `mcpServers` block or a bare entry |
| `autorouter add <name> --url URL -- <cmd> …` | A local HTTP server the router starts itself, once, and every session shares |
| `autorouter set <name> [changes]` | Changes a registered server and keeps the rest of its entry |
| `autorouter start <name>` | Starts a server the router runs now, rather than on its first use |
| `autorouter stop <name>` | Stops a server the router started. The next use starts it again |
| `autorouter update <server…>` | Fetches the newest release of these servers and restarts them. `--servers` for all |
| `autorouter remove <name>` | Unregisters a server |

| Option | What it does |
| --- | --- |
| `--url URL` | An HTTP server's address |
| `--command C` | A stdio server's command. Or put the command after a bare `--` |
| `--env K=V` | Environment for the command. Repeatable. `K='${K}'` reads it from the environment at launch |
| `--header K=V` | An HTTP header sent to the server. Repeatable |
| `--unset-env K`, `--unset-header K` | `set`: removes one. Repeatable |
| `--cwd DIR` | The command's working directory |
| `--ready-timeout S` | Seconds a started HTTP server may take to answer (default 60) |
| `--json SNIPPET` | `set`: fields to merge into the entry. `null` removes a field |

See [Adding and managing servers](/docs/servers).

## Sign in

| Command | What it does |
| --- | --- |
| `autorouter login` | Lists which servers need a grant, and what each stored grant covers |
| `autorouter login <server>` | Authorizes an OAuth server. Opens a browser, or prints a code on a headless machine |
| `autorouter login <server> -- <cmd>` | Signs a local (stdio) server in with its own command, then checks it starts |
| `autorouter logout <server>` | Forgets a stored grant |

| Option | What it does |
| --- | --- |
| `--device` | Prints a code to enter on another device, and polls for the result |
| `--manual` | Prints the authorization URL, then reads the redirect you paste back |
| `--list-scopes` | Shows what the server offers and authorizes nothing |
| `--read-only` | Requests only the scopes that cannot change anything |
| `--scopes S` | Requests exactly these scopes, comma or space separated |
| `--all-scopes` | Requests everything the server advertises, dropping any earlier narrowing |
| `--force` | Authorizes again, replacing the stored grant |
| `--no-reindex` | Skips the reindex that otherwise follows a new grant |
| `--port N` | The loopback callback port (default 33418). Keep it stable |
| `--client-id ID` | Uses an OAuth client you registered, for servers without dynamic registration |
| `--client-secret S` | That client's secret, if it has one |

See [OAuth and sign-in](/docs/oauth).

## Update the router

| Command | What it does |
| --- | --- |
| `autorouter update` | Upgrades in place, with the package manager that installed the copy you are running |
| `autorouter update --check` | Reports the available version and installs nothing |
| `autorouter update --dry-run` | Prints the upgrade command without running it |

Which package manager to use is decided by where the running file sits on disk, not by what is on `PATH`. Running `npm i -g` against a pnpm-managed global installs a second copy that shadows the first, and you would then be upgrading one install while running the other.

Three cases do not run a package manager, and say so instead: a copy unpacked by `npx`, `bunx` or `pnpm dlx` (nothing to upgrade, since those fetch again every run), a git checkout, and a layout it cannot identify. All three still report whether a newer version exists.

The router is a long-lived process, so a client that already has it running keeps the old build until it starts it again. Restart the client, or reconnect the MCP server, after updating.
