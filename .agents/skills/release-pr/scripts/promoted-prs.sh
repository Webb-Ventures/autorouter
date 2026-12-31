#!/usr/bin/env bash
# Lists the pull requests sitting on staging but not yet on main — the contents
# of the next release.
#
# A PR's mergeCommit oid is a commit in `origin/main..origin/staging`, whichever
# way it was merged, so intersecting the two gives the promotion set without one
# API call per commit. The repo allows both squash and merge-commit merges, so a
# matched merge commit also has to account for the commits it dragged in —
# otherwise every commit of a merge-commit-merged PR is reported as orphaned.
#
# stdout: the release PR body — a markdown table of number, title and author,
#         oldest first (the order they merged, which is the order they ship).
#         Pass --tsv for the raw `number<TAB>author<TAB>title` rows instead.
# stderr: an `UNMATCHED` line per commit belonging to no PR — a direct push to
#         staging. The skill decides what to say about those.
#
# Exit 3 means the range is empty: staging and main are level, nothing to release.
#
# The merged PRs come from GitHub's GraphQL API. GraphQL has rate limits of its
# own, separate from REST's, so when that call fails the script says why on
# stderr and fetches the same PRs over REST instead, with identical output.
# PROMOTED_PRS_REST=1 skips GraphQL and goes straight to REST, for testing.
set -euo pipefail

REPO="${REPO:-Webb-Ventures/autorouter}"
BASE="${BASE:-origin/main}"
HEAD="${HEAD:-origin/staging}"

format=table
if [ "${1:-}" = "--tsv" ]; then
  format=tsv
fi

# Oldest first, merge commits included. Kept as a newline string rather than an
# array so this runs under the bash 3.2 that ships with macOS.
range_shas="$(git log --reverse --format=%H "$BASE..$HEAD")"

if [ -z "$range_shas" ]; then
  echo "No commits on $HEAD that are not already on $BASE — nothing to release." >&2
  exit 3
fi

# One list call, then a local join. Deliberately NOT filtered by --base: a
# stacked PR's base is the branch below it in the stack, not staging, so a
# --base filter drops every stacked PR and reports its commit as a direct push.
# The oid intersection below is what selects the promotion set; the base is
# irrelevant to it. The limit is generous because a long gap between releases
# accumulates PRs; raise it if a release ever exceeds it.
#
# sort:updated-desc is load-bearing. The default order is by *creation* date, so
# the window reaches back N PRs by age, not by recency of merge — and a
# long-lived branch opened months ago but merged today falls outside it and is
# reported as a direct push. Five of them were, in the release before this line
# was written. Merging is an update, so updated-desc always puts them in range.
limit=400

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

graphql_prs() {
  gh pr list -R "$REPO" --state merged --limit "$limit" --search "sort:updated-desc" \
    --json number,title,author,mergeCommit \
    --jq '.[] | select(.mergeCommit.oid != null)
          | [.mergeCommit.oid, .number, .author.login, .title] | @tsv'
}

# The same rows over REST: the `limit` most recently updated merged PRs. REST
# can't ask for merged PRs only, so this pages through closed ones, latest
# update first, until it has enough merged ones or runs out of pages. gh calls
# a bot author `app/<name>` where REST says `<name>[bot]`, so bots are renamed
# to match.
rest_prs() {
  page=1
  : >"$work/rest"
  while :; do
    gh api "repos/$REPO/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=$page" \
      --jq 'length, (.[] | select(.merged_at != null and .merge_commit_sha != null)
            | [.merge_commit_sha, .number,
               (if .user.type == "Bot" then "app/" + (.user.login | sub("\\[bot\\]$"; ""))
                else .user.login end),
               .title] | @tsv)' >"$work/page" || return 1
    sed 1d "$work/page" >>"$work/rest"
    if [ "$(head -n 1 "$work/page")" -lt 100 ] || [ "$(wc -l <"$work/rest")" -ge "$limit" ]; then
      break
    fi
    page=$((page + 1))
  done
  head -n "$limit" "$work/rest"
}

if [ -n "${PROMOTED_PRS_REST:-}" ]; then
  prs="$(rest_prs)"
elif prs="$(graphql_prs 2>"$work/graphql.err")"; then
  cat "$work/graphql.err" >&2
else
  {
    echo "promoted-prs: listing merged PRs over GraphQL failed, so they come from the REST API instead. gh said:"
    sed 's/^/  /' "$work/graphql.err"
  } >&2
  prs="$(rest_prs)"
fi

# Pass 1 — resolve every commit in the range to the PR that brought it, so the
# leftovers in pass 2 are genuinely PR-less rather than merely second-hand.
tab="$(printf '\t')"
printf '%s\n' "$range_shas" | while IFS= read -r sha; do
  [ -n "$sha" ] || continue

  # Every PR with this merge commit, not just the first. A stack merged in one
  # go gives all its PRs the same merge commit; they share its place in the
  # order and go by number within it. Sorting also keeps the row order from
  # depending on which API the list came from.
  rows="$(printf '%s\n' "$prs" | awk -F'\t' -v s="$sha" '$1 == s' | sort -t "$tab" -k2,2n)"
  is_merge="$(git rev-list --no-walk --count --merges "$sha")"

  if [ -n "$rows" ]; then
    printf '%s\n' "$rows" >>"$work/matched"
    echo "$sha" >>"$work/accounted"
    # A merge commit speaks for its whole second-parent side.
    if [ "$is_merge" != "0" ]; then
      git rev-list "$sha^1..$sha" >>"$work/accounted"
    fi
  elif [ "$is_merge" != "0" ] && git merge-base --is-ancestor "$sha^2" "$BASE"; then
    # A back-merge of main into staging. It carries nothing new to release —
    # its payload is already on main — so it is noise, not an orphan.
    echo "$sha" >>"$work/accounted"
  fi
done

touch "$work/matched" "$work/accounted"

# Pass 2 — the PR list, in merge order. A literal `|` in a title is escaped so
# it cannot split the row into a phantom column.
if [ "$format" = tsv ]; then
  cut -f2- "$work/matched"
else
  cut -f2- "$work/matched" | awk -F'\t' -v repo="$REPO" '
    BEGIN { print "| PR | Title | Author |"; print "| --- | --- | --- |" }
    { gsub(/\|/, "\\|", $3)
      printf "| [#%s](https://github.com/%s/pull/%s) | %s | @%s |\n", $1, repo, $1, $3, $2 }'
fi

# Pass 2b — whatever no PR accounted for, reported for the release notes.
printf '%s\n' "$range_shas" | while IFS= read -r sha; do
  [ -n "$sha" ] || continue
  if ! grep -qx "$sha" "$work/accounted"; then
    printf 'UNMATCHED\t%s\t%s\n' "${sha:0:9}" "$(git log -1 --format=%s "$sha")" >&2
  fi
done
