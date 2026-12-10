#!/usr/bin/env bash
# Lists the pull requests whose commits are on HEAD but not on BASE: what a
# pull request from HEAD into BASE would carry.
#
#   BASE=<sha> prs-between.sh    # what main has past <sha>: what a release carries
#
# A merged PR's mergeCommit oid is a commit in BASE..HEAD however it was merged,
# so intersecting the two gives the set with one API call rather than one per
# commit. A merge-commit merge also speaks for the commits it brought in, or
# every one of them would be reported as pushed without a PR.
#
# stdout: a markdown table of number, title and author, oldest merge first.
#         --tsv gives `number<TAB>author<TAB>title` rows instead.
# stderr: an `UNMATCHED` line per commit that belongs to no PR (a direct push).
#
# Exit 2: BASE was not given.
# Exit 3: the range is empty, so there is nothing to open a pull request for.
set -euo pipefail

REPO="${REPO:-Webb-Ventures/autorouter}"
if [ -z "${BASE:-}" ]; then
  echo "BASE is required: the commit the last release was cut from (release-plan.sh prints it)." >&2
  exit 2
fi
HEAD="${HEAD:-origin/main}"
# A pull request whose head is a long-lived branch (main merged into a release
# branch, say) is how commits travel, not a change in itself. Its commits count
# as accounted for; the rows are the PRs it carried.
CARRIERS="${CARRIERS:-main}"

format=table
if [ "${1:-}" = "--tsv" ]; then
  format=tsv
fi

# Oldest first, merge commits included. A newline string rather than an array,
# so this runs under the bash 3.2 that ships with macOS.
range_shas="$(git log --reverse --format=%H "$BASE..$HEAD")"

if [ -z "$range_shas" ]; then
  echo "No commits on $HEAD that are not already on $BASE." >&2
  exit 3
fi

# Not filtered by --base: a stacked PR's base is the branch below it. Sorted by
# update, because the default order is by creation date and a long-lived branch
# merged today would fall outside the window.
prs="$(gh pr list -R "$REPO" --state merged --limit 400 --search "sort:updated-desc" \
  --json number,title,author,mergeCommit,headRefName \
  --jq '.[] | select(.mergeCommit.oid != null)
        | [.mergeCommit.oid, .headRefName, .number, .author.login, .title] | @tsv')"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
touch "$work/matched" "$work/accounted"

printf '%s\n' "$range_shas" | while IFS= read -r sha; do
  [ -n "$sha" ] || continue

  row="$(printf '%s\n' "$prs" | awk -F'\t' -v s="$sha" '$1 == s { print; exit }')"
  is_merge="$(git rev-list --no-walk --count --merges "$sha")"

  if [ -n "$row" ]; then
    head_ref="$(printf '%s\n' "$row" | cut -f2)"
    carrier=no
    for c in $CARRIERS; do
      [ "$head_ref" = "$c" ] && carrier=yes
    done
    if [ "$carrier" = no ]; then
      printf '%s\n' "$row" | cut -f3- >>"$work/matched"
    fi
    echo "$sha" >>"$work/accounted"
    # A merge commit speaks for its whole second-parent side. For a carrier that
    # is only true of the merge itself: what it carried is listed PR by PR.
    if [ "$is_merge" != "0" ] && [ "$carrier" = no ]; then
      git rev-list "$sha^1..$sha" >>"$work/accounted"
    fi
  elif [ "$is_merge" != "0" ] && git merge-base --is-ancestor "$sha^2" "$BASE"; then
    # A merge of BASE into HEAD. What it brings is already on BASE.
    echo "$sha" >>"$work/accounted"
  fi
done

# A literal `|` in a title is escaped so it cannot split the row.
if [ "$format" = tsv ]; then
  cat "$work/matched"
else
  awk -F'\t' -v repo="$REPO" '
    BEGIN { print "| PR | Title | Author |"; print "| --- | --- | --- |" }
    { gsub(/\|/, "\\|", $3)
      printf "| [#%s](https://github.com/%s/pull/%s) | %s | @%s |\n", $1, repo, $1, $3, $2 }' "$work/matched"
fi

printf '%s\n' "$range_shas" | while IFS= read -r sha; do
  [ -n "$sha" ] || continue
  if ! grep -qx "$sha" "$work/accounted"; then
    printf 'UNMATCHED\t%s\t%s\n' "${sha:0:9}" "$(git log -1 --format=%s "$sha")" >&2
  fi
done
