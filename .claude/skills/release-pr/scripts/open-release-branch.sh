#!/usr/bin/env bash
# Creates release/v<VERSION> on origin at BASE without starting a release.
#
#   open-release-branch.sh <version> <base-sha>
#   open-release-branch.sh --dry-run <version> <base-sha>
#
# publish.yml runs on every push to release/v*, and creating a branch is a
# push. A branch created at the old release's commit would be published as the
# new version with none of the new code in it. So the branch gets one empty
# commit whose message carries [skip ci], which GitHub reads on the pushed head
# commit and starts no push workflow for. The release then runs once: on the
# push that merging the pull request makes.
#
# The commit is made with commit-tree and pushed by sha, so no checkout or
# working tree changes, whichever branch this is run from.
#
# After the push it watches for a Publish run on the branch anyway, and cancels
# one if it appears: an unintended publish cannot be taken back once npm has it.
set -euo pipefail

REPO="${REPO:-Webb-Ventures/autorouter}"
WORKFLOW="${WORKFLOW:-publish.yml}"

dry=no
if [ "${1:-}" = "--dry-run" ]; then
  dry=yes
  shift
fi

version="${1:?usage: open-release-branch.sh [--dry-run] <version> <base-sha>}"
base="${2:?usage: open-release-branch.sh [--dry-run] <version> <base-sha>}"
version="${version#v}"
branch="release/v$version"

if git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
  echo "$branch already exists on origin; not touching it." >&2
  exit 5
fi
if git rev-parse --verify --quiet "refs/tags/v$version" >/dev/null; then
  echo "v$version is already released." >&2
  exit 4
fi

commit="$(git commit-tree "$base^{tree}" -p "$base" \
  -m "chore(release): open $branch [skip ci]" \
  -m "An empty commit. It exists so that creating this branch starts no publish: the release runs when main is merged into it.")"

if [ "$dry" = yes ]; then
  echo "Would push $commit (on top of $base) to $branch."
  exit 0
fi

git push origin "$commit:refs/heads/$branch"
echo "Created $branch at $commit."

# A run shows up within a few seconds of a push when one is going to.
for _ in 1 2 3 4 5 6; do
  sleep 5
  run="$(gh run list -R "$REPO" --workflow "$WORKFLOW" --branch "$branch" --limit 1 \
    --json databaseId --jq '.[0].databaseId // ""' 2>/dev/null || true)"
  if [ -n "$run" ]; then
    gh run cancel "$run" -R "$REPO" || true
    echo "PUBLISH_STARTED=$run" >&2
    echo "A $WORKFLOW run started on $branch and was cancelled. Check it before going on: gh run view $run -R $REPO" >&2
    exit 6
  fi
done
echo "No $WORKFLOW run started."
