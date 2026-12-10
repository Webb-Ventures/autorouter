#!/usr/bin/env bash
# Works out the next release without changing anything.
#
#   release-plan.sh            # the patch after the newest release
#   release-plan.sh minor      # or: major, patch, or an exact version (0.4.0)
#
# Prints KEY=value lines:
#   VERSION        the version to release, without the v
#   BRANCH         release/v<VERSION>
#   LAST_TAG       the newest release tag, or empty before the first release
#   BASE           the commit on main the last release was cut from. The release
#                  branch starts here, so a pull request from main into it shows
#                  exactly what main gained since.
#   COMMITS        how many commits main has past BASE
#   BRANCH_EXISTS  yes when origin already has BRANCH
#   OPEN_PR        the number of an open pull request from main into BRANCH, or empty
#
# Exit 3: main has nothing the last release lacks.
# Exit 4: that version is already released (its tag exists).
set -euo pipefail

REPO="${REPO:-Webb-Ventures/autorouter}"
MAIN="${MAIN:-origin/main}"
want="${1:-patch}"
want="${want#v}"

# Releases only: a pre-release tag is not what the next version counts up from.
last_tag="$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"

if [ -n "$last_tag" ]; then
  IFS=. read -r major minor patch <<EOF2
${last_tag#v}
EOF2
  base="$(git merge-base "$MAIN" "$last_tag")"
else
  major=0 minor=0 patch=0
  # Before any release there is no earlier cut to start from: the root commit
  # makes the pull request show everything.
  base="$(git rev-list --max-parents=0 "$MAIN" | tail -n 1)"
fi

case "$want" in
  patch) version="$major.$minor.$((patch + 1))" ;;
  minor) version="$major.$((minor + 1)).0" ;;
  major) version="$((major + 1)).0.0" ;;
  *)
    # The same shape publish.yml accepts in a branch name.
    if ! printf '%s' "$want" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'; then
      echo "Not a version: $want (use patch, minor, major or X.Y.Z)" >&2
      exit 2
    fi
    version="$want"
    ;;
esac

branch="release/v$version"

if git rev-parse --verify --quiet "refs/tags/v$version" >/dev/null; then
  echo "v$version is already released." >&2
  exit 4
fi

commits="$(git rev-list --count "$base..$MAIN")"
branch_exists=no
if git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
  branch_exists=yes
fi
open_pr=""
if [ "$branch_exists" = yes ]; then
  open_pr="$(gh pr list -R "$REPO" --base "$branch" --head main --state open --json number --jq '.[0].number // ""')"
fi

echo "VERSION=$version"
echo "BRANCH=$branch"
echo "LAST_TAG=$last_tag"
echo "BASE=$base"
echo "COMMITS=$commits"
echo "BRANCH_EXISTS=$branch_exists"
echo "OPEN_PR=$open_pr"

if [ "$commits" = 0 ]; then
  echo "main has nothing that ${last_tag:-the first commit} lacks: nothing to release." >&2
  exit 3
fi
