---
title: Adding and managing MCP servers
label: Adding and managing servers
description: Register an MCP server with autorouter, have it run a local HTTP server for you, change or update a server, and reach sessions that are already open.
section: Guides
order: 3
---

A server registered with the router never enters anyone's context. It is indexed, searchable from every client the router is registered in, and started only when one of its tools is first called.

## Add a server

```sh
autorouter add linear --url https://mcp.linear.app/mcp          # a remote (http) server
autorouter add foo -- npx -y foo-mcp                            # a local (stdio) server
autorouter add --json '{"mcpServers":{"linear":{"url":"…"}}}'   # paste the vendor's snippet
autorouter remove linear
```

`--env K=V` sets environment for the command and `--header K=V` sets an HTTP header; repeat either for more. Write `--env K='${K}'` to read the value from the environment at launch instead of storing it.

The entry is saved before the connection is checked. The usual reason a new server does not answer is that it has no OAuth grant yet, and `autorouter login <name>` needs the entry to exist before it can authorize it. See [OAuth and sign-in](/docs/oauth).

## Or just use your client

`claude mcp add foo …` still works. A running router notices that the client's config changed, moves the entry into its own config with the usual backup, and tells you on the next search. There is no second command to remember, and no stretch of time where you pay for that server's schemas on every turn because you forgot it. Set `"autoAdopt": false` to keep adoption manual.

## From inside a session

Set `"allowAddServer": true` and the router exposes an `add_server` tool, so you can ask for a server in words. It is off by default, because a tool definition is context on every request and `autorouter add` covers the same ground.

Registering a stdio server means this machine will run that command from then on. So the first call only reports what would be registered, and it takes a second call with `confirm: true` to write anything. With `update: true` the same tool changes an existing server, behind the same confirmation.

## A local HTTP server the router starts for you

Some servers are meant to run as one long-lived HTTP process on a fixed port. Every client runs its own router, so "start it" cannot mean each of them starting a copy. Give the entry a URL and a command, and the router runs it as a shared service:

```sh
autorouter add workspace --url http://localhost:8000/mcp \
  --env GOOGLE_OAUTH_CLIENT_ID=… --env GOOGLE_OAUTH_CLIENT_SECRET=… \
  -- uvx workspace-mcp --transport streamable-http --tool-tier core
```

That writes the following, which you can also write by hand:

```jsonc
"servers": {
  "workspace": {
    "url": "http://localhost:8000/mcp",
    "start": {
      "command": "uvx",
      "args": ["workspace-mcp", "--transport", "streamable-http", "--tool-tier", "core"],
      "env": { "GOOGLE_OAUTH_CLIENT_ID": "…", "GOOGLE_OAUTH_CLIENT_SECRET": "…" },
      "cwd": "~/somewhere",       // optional
      "readyTimeoutSec": 60       // optional; how long the port may take to answer
    }
  }
}
```

- **Started once.** The first router that needs the server launches it detached and waits for the port. Every other session finds it answering and connects to the same process. It outlives the session that started it. A server already listening on that port, started by you or a launch agent, is simply used.
- **Restarted when you edit it.** Change `start` and the next use replaces the running process. `autorouter start <name>` starts it now rather than on first use, which is the quickest way to see whether it boots. `autorouter stop <name>` stops it, and `remove` stops it too. A connection that finds the server gone starts it again and retries.
- **Environment.** The command inherits the router's environment plus `env`. A value written as `${NAME}` is read from the router's environment at launch instead of being stored. A client opened from the Dock has no shell variables, so a literal value is what works everywhere.
- **When it fails**, the error carries the tail of the server's output. The full log is `~/.autorouter/managed/<host>-<port>.log`.
- **Router config only.** `start` is ignored in client configs and in a repo's `.mcp.json`, and dropped on adoption. An HTTP entry there is trusted because it runs nothing, and this must not become a way around that.

## Change a server

`autorouter set` changes what you name and keeps the rest of the entry: its `oauth` block, the other environment keys, a sign-in command. (`add` under the same name replaces the entry outright.)

```sh
autorouter set linear --url https://mcp.linear.app/sse
autorouter set foo --env API_KEY='${API_KEY}' --unset-env OLD_KEY
autorouter set foo -- npx -y foo-mcp@2                      # a new command line
autorouter set api --header Authorization='Bearer …' --unset-header X-Old
autorouter set ws --ready-timeout 120 --cwd ~/srv           # a local http server's start block
autorouter set stripe --json '{"oauth":{"clientId":"…"}}'   # any field; null removes one
```

The change is saved, the server is started or reached to check it still answers, and running sessions reconnect to that one server. On a local HTTP server, `--env`, `--cwd` and `-- <command>` edit its `start` block, and the running process is replaced. The output names the fields that changed, never their values.

Only entries in the router's own config can be changed this way. One that a client still owns is edited there, or adopted first.

## Update a server

`autorouter update <name>…` brings servers up to date. (Plain `autorouter update` upgrades the router itself.)

```sh
autorouter update semble workspace     # these servers
autorouter update --servers            # every server
```

For each one it fetches a newer release where the launcher has a way to ask: `uvx` is told to look again, `bunx` has its reused install cleared, and `npx` already checks on every launch. It then restarts a server the router runs, lists what the server offers now, and reports the version before and after.

A version pinned in the command (`foo@1.2.3`) is left alone, and the `set` command that would move it is printed. For any other launcher, such as a binary, a wrapper script or docker, the server is restarted and listed again, and updating the program is yours to do.

Running sessions drop the process they were holding and reconnect to the new one within a few seconds. Only the updated servers are asked again.

## Sessions that are already running

Every client session runs its own router, and each one picks up a server however it was added: `autorouter add` in a terminal, an agent in another session, a hand edit of the config, or a new grant from `autorouter login`.

- A running router looks for a changed config, grant or reindex request every few seconds (`"watchSec"`, default 5). On a change it rebuilds and sends `tools/list_changed`, so a client that honours it (Claude Code, Copilot, opencode) sees the new server's name in `find_capabilities` without anyone searching first.
- A client that ignores that notification (Codex, Gemini) gets the same result on its next `find_capabilities`, `describe_capability` or `call_capability`. Each checks before answering, so an id from a server added a moment ago resolves.
- The next search result says what arrived: `[autorouter] linear was added: 23 capabilities`, or that it was added and could not be indexed, with the reason.
- Only the servers the edit touched are connected to. The rest keep what they listed, so adding one server does not restart twenty in every open session.

## Reindex

What no file records has to be asked for: a server that was down when it was indexed, or one that has grown a tool since.

```sh
autorouter reindex
```

This asks every server again and reaches every running session. From inside a session, the agent passes `reindex: true` to `find_capabilities` and gets the same thing.
