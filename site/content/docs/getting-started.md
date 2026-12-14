---
title: Getting started with autorouter
label: Getting started
description: Install autorouter, register it with your coding agent, move your MCP servers behind it, and check what you saved. Every change can be undone.
section: Start
order: 1
---

autorouter is an MCP server that keeps a handful of tools in your agent's prompt and puts every other MCP server, skill and plugin behind a search. Setting it up is three commands, run once.

## Before you start

You need Node 18 or later and one of the clients `init` can register with: Claude Code, Codex, Cursor, VS Code or Antigravity. [Supported clients](/docs/clients) says what differs between them.

## Install

```sh
npm install -g autorouter-mcp
```

To try it without installing, every command also runs as `npx autorouter-mcp <command>`.

## Register the router with your client

```sh
autorouter init --target claude
```

`--target` takes `claude`, `codex`, `cursor`, `vscode` or `antigravity`. `init` adds the router to that client's MCP config. It does two more things:

- **It picks a model to rank search results.** The router uses a small model to choose which capabilities fit a request, and it should be the cheapest one your client already gives you. `init` suggests one where it can and asks otherwise; `--yes` accepts the suggestion without asking. The answer is stored in the router's own entry in that client's config, so each client keeps its own. See [How it works](/docs/how-it-works#the-selector-model).
- **It tells the model the router exists.** Outside Claude Code, `init` adds a short block of guidance to the file the client reads on every request, so the model knows to search before deciding a task cannot be done. Claude Code needs no such block, because it already passes the router's own instructions to the model.

## Move what you already have

```sh
autorouter adopt --target claude --dry-run   # see what would move
autorouter adopt --target claude             # move it
```

This is the step that saves context, and it is not optional. With the router registered next to your existing servers, their schemas are still loaded and the router adds four more tools: a net increase. `adopt` moves the other servers out of the client's config and into the router's own, so the client loads one server and the router still reaches all of them.

On Claude Code, `adopt` also takes skill descriptions and plugins out of the prompt. [Adopt and restore](/docs/adopting) covers exactly what is written and how to exempt things.

Everything `adopt` removes is backed up first to `~/.autorouter/adopted/`. To undo it:

```sh
autorouter restore --target claude
```

`restore` puts the files back byte for byte.

## See what you saved

```sh
autorouter doctor
```

`doctor` reports what your setup costs with and without the router, per client, and names anything not yet adopted with the command that would adopt it:

```
## Context cost
  exposing everything: ~87,524 tokens
  router surface:      ~752 tokens
  best case:           ~86,772 tokens saved (99%)

## Not yet adopted
  codex
    servers: project-tools, docs-search, issue-tracker
    → autorouter adopt --target codex
```

Those figures are an example report. Yours depend on what you have installed. [Measuring context cost](/docs/context-cost) explains how to read it.

## Use it

Start a new session in your client so it loads the router. From then on the model asks for what it needs in plain language:

```
find_capabilities({ query: "inspect recent deployment errors" })
  → mcp:deployments/get_logs       (tool)
  → mcp:monitoring/search_events   (tool)
  → skill:incident-triage          (skill)

call_capability({ id: "mcp:deployments/get_logs", arguments: { lines: 50 } })
```

You can run the same search from a terminal to check what the router can see:

```sh
autorouter search "inspect recent deployment errors"
autorouter list --kind skill
```

## Add servers later

New servers do not need `adopt`. Register them with the router directly, and they never enter anyone's context:

```sh
autorouter add linear --url https://mcp.linear.app/mcp
autorouter add foo -- npx -y foo-mcp
```

Adding one with your client's own command (`claude mcp add …`) works too: a running router notices and moves it. See [Adding and managing servers](/docs/servers).

## Keep it up to date

```sh
autorouter update --check   # is there a newer version?
autorouter update           # upgrade in place
```

`update` uses the package manager that installed the copy you are running. The router is a long-lived process, so restart your client, or reconnect the MCP server, after updating.
