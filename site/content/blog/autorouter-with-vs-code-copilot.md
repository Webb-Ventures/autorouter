---
title: Using autorouter with VS Code and GitHub Copilot
description: Move the MCP servers in VS Code behind one search with autorouter. With GitHub Copilot, a tool the model uses is promoted to a real tool.
date: 2026-12-10
keywords: VS Code MCP servers, GitHub Copilot MCP, autorouter VS Code, Copilot too many tools, MCP router
---

Each MCP server registered with VS Code hands its full tool list to the model. autorouter keeps a handful of tools there instead, and finds the rest when a task needs them. With GitHub Copilot it can go one step further than in most clients.

## Set it up

```sh
npm install -g autorouter-mcp
autorouter init --target vscode
autorouter adopt --target vscode --dry-run
autorouter adopt --target vscode
```

`init` registers the router in `~/.vscode/mcp.json` and adds a short block to `.github/copilot-instructions.md` in the directory you run it from, so run it from your project. The block tells the model that the router holds most of its tools and to search it first.

`adopt` moves your other servers out of `mcp.json` and into the router's own config. It is what saves context: with the router registered beside your existing servers, everything is still loaded and you have four more tools. Removed entries are backed up, and `autorouter restore --target vscode` puts them back byte for byte.

## Used tools become real tools

GitHub Copilot refetches its tool list when a server announces a change. The router uses that: a tool the model actually **uses** is promoted into the real tool list.

From then on the model makes an ordinary tool call. The client checks the arguments against the tool's real schema, the permission prompt names the real tool rather than `call_capability`, and the router is no longer in the path of the call.

The router recognises Copilot by the name the client gives when it connects. If your tools keep running through `call_capability` after their first use, the client was not recognised, and setting `AUTOROUTER_DYNAMIC=on` in the router's entry in `mcp.json` turns promotion on.

Promotion waits for the first successful call. A promoted tool is permanent context, and a search hit is not evidence of need: most of what a search matches is never called. The promoted list is also capped at 3,000 tokens, with the least recently used tool dropped first, so it cannot grow back into the problem the router is there to solve.

The `activation` setting in the router's config changes this:

| `activation` | What happens |
| --- | --- |
| `"lazy"` (default) | A tool is promoted on its first successful call |
| `"eager"` | Every search hit is promoted |
| `"off"` | Nothing is promoted; every call goes through `call_capability` |

## New servers appear in open sessions

Because Copilot listens for changes, a server added while a session is open shows up without anyone searching first. A running router checks every few seconds for a changed config or a new grant, rebuilds what it needs to, and tells the client.

```sh
autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp
```

Only the servers the change touched are connected to. Adding one does not restart the others.

## Servers that need OAuth

The router holds its own OAuth grants rather than reading the client's:

```sh
autorouter login                 # which servers need a grant
autorouter login remote-server   # authorize one (opens a browser)
```

On a remote machine or in a container with no browser, `--device` prints a short code to enter on another device, and `--manual` lets you paste the redirect back.

## Large results

A tool result over 3,000 tokens is saved to a file outside your workspace, and the model gets a short card describing it: the fields, a sample row and how to query it. An inlined result is read again on every later turn, so this is often a bigger saving than the tool definitions.

## Check the result

```sh
autorouter doctor
```

It shows what VS Code still loads and what adoption saves. For the rest, see [Supported clients](/docs/clients#vs-code) and [How it works](/docs/how-it-works#promotion) in the documentation.
