#!/usr/bin/env bash
# Checks the dev site from outside, as the dev workflow does after each deploy:
#
#   CF_ACCESS_CLIENT_ID=… CF_ACCESS_CLIENT_SECRET=… bash infra/pulumi/scripts/check-dev.sh
#
# The id and secret are the dev stack's CI service token (`pulumi stack output
# ciAccessClientId` and `ciAccessClientSecret --show-secrets`, with PULUMI_STACK=dev). It gets
# this script through Access and nothing else.
#
# Checks that Access turns away a request without the token, lets one with it through to the
# page, and that the dev site asks not to be indexed.
set -euo pipefail

web=${DEV_WEB:-https://dev.autorouter.dev}
: "${CF_ACCESS_CLIENT_ID:?set CF_ACCESS_CLIENT_ID (the dev CI service token)}"
: "${CF_ACCESS_CLIENT_SECRET:?set CF_ACCESS_CLIENT_SECRET (the dev CI service token)}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The token goes to curl from a file, not on its command line.
umask 077
printf 'CF-Access-Client-Id: %s\nCF-Access-Client-Secret: %s\n' \
  "$CF_ACCESS_CLIENT_ID" "$CF_ACCESS_CLIENT_SECRET" >"$work/token"

failed=0
pass() { printf '  ✓ %s\n' "$*"; }
fail() { printf '  ✗ %s\n' "$*" >&2; failed=1; }

# status [curl args…] URL: the HTTP status (000 for no answer), following no redirects.
status() { curl -s -o "$work/body" -D "$work/headers" -w '%{http_code}' --max-time 30 "$@" || true; }
with_token() { status -H "@$work/token" "$@"; }

# A new custom domain can take a few minutes to get its certificate, and a new Access
# application a moment to know the token. Wait for the page before judging anything.
for _ in $(seq 1 24); do
  [ "$(with_token "$web/")" = 200 ] && break
  sleep 10
done

echo "Access"
for path in / /llms.txt /_next/static/; do
  code=$(status "$web$path")
  case $code in
    200) fail "$web$path answers 200 without the token: Access isn't in front of it" ;;
    000) fail "$web$path didn't answer" ;;
    *) pass "$web$path without the token: $code" ;;
  esac
done

echo "Website"
code=$(with_token "$web/")
if [ "$code" = 200 ] && grep -q 'autorouter' "$work/body"; then
  if grep -qi '^x-robots-tag:.*noindex' "$work/headers"; then
    pass "$web/: 200, the page, X-Robots-Tag noindex"
  else
    fail "$web/ has no X-Robots-Tag: noindex header"
  fi
else
  fail "$web/ with the token: $code $(head -c 200 "$work/body")"
fi

code=$(with_token "$web/robots.txt")
if [ "$code" = 200 ] && grep -qi '^disallow: /$' "$work/body"; then
  pass "$web/robots.txt disallows everything"
else
  fail "$web/robots.txt: $code $(head -c 200 "$work/body")"
fi

exit $failed
