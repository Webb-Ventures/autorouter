---
name: pr-message-style
description: Writes pull request titles and descriptions that match this repository's style, by reading the whole branch against its base and filling the repository's pull request template. Use when asked to draft, write or update a PR title or body, summarize a branch for review, or open a pull request, and whenever you are about to run gh pr create or gh pr edit in this repository yourself. Not for the release pull request: release-pr writes that one.
---

# PR message style

A pull request here is read by one reviewer deciding whether a change to a
tool that runs commands and holds OAuth grants is safe to merge. The
description gives them the change in a sentence, then the behaviour, then what
could go wrong and what nobody has checked. Detail is welcome; unstructured
detail is not.

## Collect the whole branch

Summarize everything the pull request carries, not the latest commit.

1. **The base.** `staging`, unless the branch is stacked on another branch or a
   pull request already exists with a different base. (Only `staging` itself is
   merged into `main`, by the release pull request.)

   ```bash
   gh pr view --json number,baseRefName,title,body 2>/dev/null
   ```

   If it is unclear which branch this one was cut from, ask rather than guess:
   a description written against the wrong base describes someone else's work.

2. **What changed:**

   ```bash
   git fetch origin <base>
   git log --reverse --format='%h%x09%s%n%b%n---' origin/<base>...HEAD
   git diff --stat origin/<base>...HEAD
   git diff origin/<base>...HEAD
   ```

3. **The template as it is on this branch**, because its checklist changes with
   the toolchain:

   ```bash
   cat .github/pull_request_template.md
   ```

4. **What was actually run.** The checklist records checks, so only tick what
   ran in this session or what the user says they ran, and keep the numbers
   (`445 pass`) when there are some.

## Title

The same shape as a commit title (see `commit-message-style`):
`<type>: <summary>` or `<type>(<scope>): <summary>`, lower case, no trailing
period, stating what is different for a user. For a branch of one commit it is
usually that commit's title. For several, name what they add up to rather than
joining them with "and".

`feat: local http servers the router starts once and every session shares`

## Body

Fill the template; do not replace it. Its two headings stay, in order, and the
detail goes under the first as `###` sections, used only when they have
something to say:

| Section | When |
| --- | --- |
| `## What this changes` then a lede of one to three sentences | Always |
| An example (config snippet, command, before and after output) | When the change adds or alters something a user types or reads |
| `### Why` | When the reason is not obvious from the lede: what was wrong, and why this approach over the alternative |
| `### Behaviour` | New or changed behaviour, one bullet each, led by a bolded subject |
| `### CLI` / `### Config` | New or changed commands, flags and config keys, including anything that is now an error |
| `### Security` | Always when the change touches what the router executes, what it trusts from a repo or harness config, what `adopt`/`restore` write, or OAuth grants. Otherwise leave it out |
| `### Breaking changes` | A changed default, a removed flag, a config key read differently, and what to do about it |
| `### Not verified` | Whatever could not be run against the real thing, and what stood in for it |
| `### Not covered` | Related work deliberately left out, so the reviewer does not go looking for it |
| `## Checklist` | Always: the template's own list |

A bug fix small enough to need none of that can use the shorter form the
history also has: the lede, then `### Problem`, `### Fix`, `### Tests`.

### Section rules

- **Lede.** The whole pull request at the length of a chat message: what was
  wrong or missing, and what this does about it. Someone who reads only this
  knows what they are being asked to merge.
- **Behaviour and CLI bullets** state what happens, not what was edited:
  "**Restart on edit.** A changed `start` block restarts the server on next
  use." Paths and identifiers in backticks.
- **Security** says what the boundary is and why the change stays inside it,
  not only that it was considered.
- **Not verified** is as much a part of the description as what passed. A
  reviewer who finds an untested path the description was silent about stops
  trusting the rest.
- **Checklist.** Keep every line of the template. Tick a check that was run
  and put its result in parentheses (`(445 pass)`). Leave a check that was not
  run unticked and say why. An "If this touches …" line whose condition is
  false is ticked with `(does not apply)`, not deleted. Checkboxes appear
  nowhere else in the body.
- **Stacked on another pull request:** say so in the lede's last sentence, name
  the base branch and the pull request below, and say which parts of the diff
  came from it.
- Link an issue or an earlier pull request where the template's comment asks
  for it. There are no ticket keys to resolve in this repository.
- End with the attribution line the session is configured to add, if any.

Leave out: a file-by-file list, the story of how the change was arrived at, and
headings with nothing under them.

## Template

```markdown
## What this changes

<Lede: one to three sentences. What was wrong or missing, and what this does about it.>

<Example, when there is something a user types or reads.>

### Why

<What the behaviour was, why it was wrong, why this approach.>

### Behaviour

- **<Subject>.** <What happens now.>

### CLI

- `<command or flag>` <what it does; what is now an error>

### Security

<The boundary, and why this stays inside it.>

### Not verified

<What could not be run for real, and what was used instead.>

## Checklist

<The template's lines, each ticked with its result or reason.>
```

## Writing or updating it

Pass the body as a file: tables and code fences do not survive shell quoting.

```bash
gh pr create --base <base> --title "<title>" --body-file /tmp/pr-body.md
gh pr edit <n> --title "<title>" --body-file /tmp/pr-body.md
```

When pushing more commits to an open pull request, re-read the description
against the new diff: a body that describes the branch as it was two commits
ago is worse than a short one.

## Before sending

- The title and lede are true of the whole range `origin/<base>...HEAD`.
- Every user-visible change in the diff appears under Behaviour, CLI or Config.
- Security is present if the change touches execution, trust, harness config
  writes or grants.
- Nothing is ticked that was not run, and what was not verified is said.
- No secrets, tokens, client ids or private paths copied from a real config.
