---
name: commit-message-style
description: Writes git commit titles and bodies that match this repository's history, starting from the actual local changes. Use when asked for a commit message, a commit title, a commit body, or to commit the current changes, and whenever you are about to run git commit in this repository yourself.
---

# Commit message style

Commit messages here read as a changelog someone can follow without opening
the diff: a title that says what is different for a person using autorouter,
and a body that says what was wrong and what happens now.

## Start from the changes

Read what is being committed before writing anything, then recent history for
the tone:

```bash
git status --short
git diff --staged --stat     # what will be committed
git diff --staged
git diff --stat              # unstaged: is anything meant for this commit left out?
git log --no-merges -8 --format='%s%n%n%b%n---'
```

Describe the diff that is staged, not the conversation that produced it. One
commit carries one change a reader could revert on its own; if the diff holds
two, say so and offer two commits.

## Title

`<type>: <summary>`, or `<type>(<scope>): <summary>` when one area owns the change.

- **Type:** `feat` (something a user can now do), `fix` (something that was
  wrong), `perf`, `docs`, `test`, `ci`, `chore`. A bug fix is `fix`, not `bug`.
  `chore(release)` and `chore(deps)` are written by the release workflow and
  Dependabot; leave those to them.
- **Scope** is uncommon here: most titles have none. Use one when the change
  sits wholly inside one command or module and naming it saves words:
  `fix(adopt): …`, `ci(publish): …`. Take it from the command (`adopt`,
  `login`, `serve`, `doctor`, `audit`) or the directory under `src/`
  (`catalog`, `config`, `selector`, `server`), never from a file name.
- **Summary** is lower case, with no trailing period, and says what changed in
  behaviour rather than what was edited. The history reads as plain statements,
  not commands, and both forms below are normal:
  - what now happens: `fix: a login's PKCE verifier no longer gets overwritten by other running routers`
  - what was added: `feat: autorouter start <name>, to start a managed server before its first use`
- Name commands, flags and config keys exactly, in backticks when they would
  otherwise read as prose: ``fix: say what `autorouter add` is waiting on``.
- Around 72 characters is the aim. A title that needs a comma and a second
  clause to be true is fine; one that lists three things is three commits or
  needs a body.

Not: `fix: oauth fixes`, `chore: updates`, `feat: add set.ts and refresh.ts`.

## Body

Leave it out for a change the title fully states. Otherwise, wrapped at about
76 columns:

1. **What was wrong, or what was missing, and for whom.** Concrete: the
   command run, the message seen, the state that caused it.
2. **What happens now.** Behaviour first; mechanism only where a later reader
   needs it to trust the fix.

Short paragraphs for one change with a cause and an effect. Bullets when the
commit is several parallel changes (a `perf` pass, a sweep of fixes), each
bullet a full statement of one of them. Do not list files: the diff has them.

Say these plainly when they apply, in the prose rather than as a form to fill:

- **A changed default or a removed behaviour**, and what someone relying on the
  old one should do.
- **Anything touching what runs or what is trusted:** commands the router
  executes, files `adopt`/`restore` write in a harness's config, OAuth grants
  and where they are stored, what is read from a repo's `.mcp.json`.
- **Anything that grows what the host loads on every request** (the tool list,
  the server instructions), since keeping that small is the product.
- **What was not verified**, when the change could not be run against the real
  thing (a provider that needs a browser sign-in, a package manager not on this
  machine).

No issue keys: this repository does not track work in one. Reference a pull
request or issue by number only when the commit follows up on it.

## Trailers

End with the attribution trailer the session is configured to add, if any, and
nothing invented beyond it. No `Signed-off-by` unless the user asks.

## Template

```text
<type>[(<scope>)]: <what is different, in a user's terms>

<What was wrong or missing, concretely.>

<What happens now, and the one piece of mechanism worth knowing.>

<Changed defaults, trust or execution changes, what was not verified.>
```

## Examples

Title only:

```text
fix: say what `autorouter add` is waiting on
```

Cause and effect:

```text
feat: request a refresh token from Google, and add oauth.authorizationParams

Google returns a refresh token only for access_type=offline, plus
prompt=consent on a repeat consent. login sent neither, so a Gmail grant
was a bare one-hour access token that had to be re-authorized by hand.
Both are now added when the authorization endpoint is accounts.google.com.

oauth.authorizationParams in an http server entry adds further query
parameters to the authorize request and overrides those defaults. The
parameters the flow owns (client_id, redirect_uri, state, scope, resource,
response_type and the PKCE pair) are ignored there, since the oauth block
is also read from repo .mcp.json files.
```

Several parallel changes:

```text
perf: rebuild the catalog less often and do less work per build and request

- Fingerprint ~/.claude.json and ~/.claude/settings.json by what the catalog
  reads from them, so Claude Code's routine rewrites no longer force a rebuild.
- serve adopts the background rebuild of a stale cached catalog instead of
  discarding it and building again on the first search.
- Catalog files untouched for 30 days are pruned from the cache.
```

## Before committing

- The title is true of the whole staged diff and of nothing outside it.
- A reader who sees only the title knows what changed for them.
- The body explains the cause, not the edit history.
- Nothing secret is quoted: no tokens, client ids, env values or private paths
  from a real config.
