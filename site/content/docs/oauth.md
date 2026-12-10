---
title: OAuth and sign-in for MCP servers
label: OAuth and sign-in
description: Authorize remote MCP servers with autorouter login, on a laptop or a headless machine, choose which scopes the token gets, and sign in local servers.
section: Guides
order: 4
---

Some remote MCP servers carry no credentials in their visible configuration. The working token is an OAuth grant that your client obtained, stored in its own credential store, and that was issued to that client.

The router does not read it. It runs its own authorization-code flow and holds its own grant, which is also why it works under Codex and Cursor, neither of which has a token to borrow.

## Authorize a server

```sh
autorouter login                 # which servers need a grant, and what each stored grant covers
autorouter login remote-server   # authorize one (opens a browser)
autorouter logout remote-server  # forget a stored grant
```

A new grant is followed by a reindex, because the capabilities behind it are not searchable until the catalog has seen them. `--no-reindex` skips it when you are authorizing several servers in a row and would rather index once at the end.

Until a server has a grant, `adopt` refuses to move it, or to disable the plugin that supplies it. Moving a server the router cannot reach would delete a working capability, so `doctor` and `adopt` both print the exact `login` command instead.

## How the grant is stored

Registration is dynamic client registration (RFC 7591), so there is no app to create first. For a server that does not offer it, name your own app in the entry's [`oauth` block](#oauth-settings-in-the-server-entry).

Tokens live in `~/.autorouter/oauth/<server>.json`, readable only by you (`0600`), and are refreshed automatically. `logout` deletes them.

The loopback redirect uses a fixed port, 33418, because the redirect address is part of the registration a provider stores: a grant obtained on one port cannot be refreshed from another. Change it with `--port`, `oauth.callbackPort` or `$AUTOROUTER_OAUTH_PORT`.

## Headless machines

The browser flow cannot work over SSH: it binds a loopback listener and expects a browser on the same machine to redirect into it. Two flows replace it, and on a machine with no display the router picks one of them itself rather than waiting for a browser that was never going to open.

```sh
autorouter login remote-server --device   # RFC 8628: enter a code on another device
autorouter login remote-server --manual   # paste the redirect URL back
```

`--device` is the better one where the provider offers it. Nothing has to reach back into the machine: it prints a short code and a URL, you enter them in a browser on any other device, and the headless side polls until you are done.

`--manual` is the fallback for providers without device authorization. It prints the authorization URL and you open it elsewhere. The browser is then redirected to `http://localhost:33418/callback`, which will not load, because nothing is listening. That is expected: copy the URL out of the address bar and paste it back. Paste the whole URL rather than just the code, because the `state` in it is what proves the code came from the login you started.

Neither flow binds a port. A device login registers a client that also works for a later browser login from the same machine. Set `AUTOROUTER_ASSUME_HEADLESS=1` to force the detection on a machine where it guesses wrong.

## Choosing permissions

A dynamically registered client may default to every scope the provider advertises, including write or administrative ones. That can leave a search tool holding a token capable of destructive actions. Scopes are the only restriction that survives a prompt injection, so pick them deliberately:

```sh
autorouter login remote-server --list-scopes
autorouter login remote-server --read-only
autorouter login remote-server --scopes "projects:read,data:read"
```

`--read-only` keeps the scopes whose names do not grant mutation. It is a heuristic over naming conventions (`:write`, `admin`, `manage`, `all`), and it cannot infer the permissions behind opaque scope names. `--scopes` is the exact control when the heuristic cannot tell. Where a provider offers no read-only subset at all, `--read-only` fails loudly rather than requesting an empty scope, which most providers read as "give the default".

Scopes are fixed when the grant is issued, so narrowing an existing one means `--force` and a fresh authorization. A re-login inherits the previous narrowing unless you pass a new one.

## OAuth settings in the server entry

An HTTP server's entry can carry the same `oauth` block Claude Code reads, and the router honours it wherever the entry came from: its own config, a client's config, a plugin, or a repo's `.mcp.json`.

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

| Field | What it does |
| --- | --- |
| `clientId` | The OAuth app to use, for servers without dynamic client registration. The same as `login --client-id`, without retyping it |
| `clientSecret` | That app's secret, if it has one. `${VAR}` is expanded, and `login` stops with the variable's name if it is not set |
| `callbackPort` | The loopback port for the redirect, to match a redirect address you registered. `--port` overrides it for one run |
| `authServerMetadataUrl` | Authorization server metadata to use instead of discovery. Must be `https://`. Its `scopes_supported` replaces what the server advertises |
| `scopes` | Pins what a login requests, as one space-separated string |
| `authorizationParams` | Extra query parameters for the authorize request, such as `{ "access_type": "offline" }`. The parameters the flow owns cannot be set here |

With a `clientId` in the entry, `autorouter login gmail` needs no flags, and background connections refresh with the same client. The configured client outranks one stored by an earlier registration, so after adding or changing it, run `login --force`. A `--client-id` that contradicts the entry is refused rather than quietly used for one run.

### The client secret

Claude Code keeps the secret in the system keychain. The router does not read another program's keychain, so it takes the secret from the entry, or from `login --client-secret` when you would rather it were not in the file. That copy is stored with the tokens at `0600` and used only for the configured `clientId`.

### Pinned scopes

`scopes` is a pin, not a default. A login requests exactly that set whatever the server advertises, plus `offline_access` when the server offers it, so the grant can be refreshed. `--read-only` narrows inside the pin, `--all-scopes` cannot widen past it, and `--scopes` still overrides it for one run. Editing the pin takes effect on the next `login --force`. When a call then fails for want of a scope, the error names the pin as the thing to change.

### Google

Google issues a refresh token only when the authorize request carries `access_type=offline`, and on a repeat consent only with `prompt=consent` too. The router adds both whenever the authorization endpoint is `accounts.google.com`; without them the grant would expire in an hour. `authorizationParams` overrides either one.

## Local (stdio) servers

A local server has no grant for the router to hold. It keeps its own credentials wherever its vendor put them and signs in on its own terms: a companion command (`railway login`, `firebase login`), or a browser flow it starts the first time it runs. The router launches servers in the background with their output captured, which is the one place neither can happen. So `login` does it in your terminal instead:

```sh
autorouter login railway -- railway login   # run the sign-in command, then check the server starts
autorouter login gmail                      # no command: start it in the foreground and wait
```

With a command, `login` runs it attached to the terminal, with the server's own `env` and `cwd` so it signs in to the profile the server reads, and stops there if it fails. Without one, it starts the server with its error output visible and waits up to five minutes for it to answer, which is enough to finish a sign-in the server opens by itself. Either way, a server that answers is followed by the same reindex as an OAuth login.

To avoid retyping the command, keep it on the entry in the router's config:

```json
{ "servers": { "railway": { "command": "railway", "args": ["mcp"], "login": ["railway", "login"] } } }
```

`login` is read from the router's own config only. In a repo's `.mcp.json` the key is ignored rather than run.

The router stores nothing for these servers, so there is nothing for `logout` to forget (use the server's own sign-out), and the scope flags are refused rather than silently dropped. A server that starts is all the router can verify. Whether it is signed in is something only its tools can say.
