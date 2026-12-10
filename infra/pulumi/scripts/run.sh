#!/usr/bin/env bash
# Runs a command with infra/pulumi/.env loaded and Pulumi pointed at the state bucket,
# from infra/pulumi:
#
#   bash infra/pulumi/scripts/run.sh pulumi stack output
#   bash infra/pulumi/scripts/run.sh pnpm --filter @autorouter/site run deploy
set -euo pipefail
source "$(dirname "$0")/env.sh"
[ $# -gt 0 ] || { echo "usage: run.sh <command> [args...]" >&2; exit 2; }
exec "$@"
