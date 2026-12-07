#!/usr/bin/env bash
# Sets up the production stack from infra/pulumi/.env (copy .env.example), then previews it.
#
#   bash infra/pulumi/scripts/setup.sh
#
# 1. Logs in to the autorouter-pulumi-state bucket and installs the providers.
# 2. Creates the production stack if it's missing and sets its config.
# 3. Previews: what `deploy.sh up` will do.
#
# Safe to run again.
set -euo pipefail
source "$(dirname "$0")/env.sh"

bold=$'\e[1m' green=$'\e[32m' reset=$'\e[0m'
step() { printf '\n%s==> %s%s\n' "$bold" "$*" "$reset"; }
ok() { printf '%s  ✓ %s%s\n' "$green" "$*" "$reset"; }
die() { printf '  ✗ %s\n' "$*" >&2; exit 1; }

for name in CLOUDFLARE_API_TOKEN CLOUDFLARE_ZONE_ID; do
  [ -n "${!name:-}" ] || die "set $name in $env_file"
done
for tool in pulumi pnpm node curl jq; do
  command -v "$tool" >/dev/null || die "$tool isn't installed"
done

step "Pulumi's state and providers"
# An account token answers the first; a user token the second (the first gives 401).
status=$(curl -fs "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/tokens/verify" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" | jq -r '.result.status // empty') || true
if [ "$status" != active ]; then
  status=$(curl -fsS https://api.cloudflare.com/client/v4/user/tokens/verify \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" | jq -r '.result.status // empty') || true
fi
[ "$status" = active ] || die "CLOUDFLARE_API_TOKEN isn't an active Cloudflare API token"
pulumi login >/dev/null || die "couldn't open ${PULUMI_BACKEND_URL%%\?*}: does the bucket exist, and can the key read and write it?"
ok "state: ${PULUMI_BACKEND_URL%%\?*}"
pulumi install >/dev/null 2>&1 || die "pulumi install failed: run it in infra/pulumi to see why"
ok "providers installed"

step "The $PULUMI_STACK stack"
pulumi stack select --create "$PULUMI_STACK" >/dev/null
ok "selected $PULUMI_STACK"

# Both ids are stored encrypted: this repository is public and the stack file is committed.
pulumi config set --secret autorouter:cloudflareAccountId -- "$CLOUDFLARE_ACCOUNT_ID" >/dev/null
pulumi config set --secret autorouter:cloudflareZoneId -- "$CLOUDFLARE_ZONE_ID" >/dev/null
ok "config set (Pulumi.$PULUMI_STACK.yaml: commit it; its values are encrypted)"

step "Preview"
bash "$pulumi_dir/scripts/deploy.sh" preview
printf '\nNext: bash infra/pulumi/scripts/deploy.sh up, then bash infra/pulumi/scripts/run.sh pnpm --filter @autorouter/site run deploy\n'
