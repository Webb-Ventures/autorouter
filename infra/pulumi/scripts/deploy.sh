#!/usr/bin/env bash
# Previews or deploys the stack:
#
#   bash infra/pulumi/scripts/deploy.sh preview
#   bash infra/pulumi/scripts/deploy.sh up
#
# Locally it reads infra/pulumi/.env; in CI the same names come from the environment.
set -euo pipefail
source "$(dirname "$0")/env.sh"

mode=${1:-preview}
[ $# -gt 0 ] && shift
pulumi stack select "$PULUMI_STACK" >/dev/null

yes=()
[ -n "${CI:-}" ] && yes=(--yes)
case $mode in
  preview)
    pulumi preview --diff "$@"
    ;;
  up)
    pulumi up --diff ${yes[@]+"${yes[@]}"} "$@"
    ;;
  *)
    echo "usage: deploy.sh preview|up [pulumi args...]" >&2
    exit 2
    ;;
esac
