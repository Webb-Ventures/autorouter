# Sourced by setup.sh, run.sh and deploy.sh: loads infra/pulumi/.env and points
# Pulumi at the state bucket, for the stack PULUMI_STACK names (production when unset).
# KEY=value lines, taken literally; blank values are skipped.
pulumi_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
case ${PULUMI_STACK:-production} in
  production | dev) ;;
  *)
    echo "PULUMI_STACK=$PULUMI_STACK: the stacks are production and dev" >&2
    exit 1
    ;;
esac
env_file=${AUTOROUTER_INFRA_ENV:-$pulumi_dir/.env}
if [ -f "$env_file" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    if [[ ! $line =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      echo "$env_file: expected KEY=value, got: $line" >&2
      exit 1
    fi
    [ -n "${BASH_REMATCH[2]}" ] && export "${BASH_REMATCH[1]}=${BASH_REMATCH[2]}"
  done <"$env_file"
elif [ -z "${CI:-}" ]; then
  echo "no $env_file: copy infra/pulumi/.env.example to infra/pulumi/.env and fill it in" >&2
  exit 1
fi
# In CI there's no .env: the workflow sets the same names in the environment.

for name in PULUMI_STATE_ACCESS_KEY_ID PULUMI_STATE_SECRET_ACCESS_KEY PULUMI_CONFIG_PASSPHRASE CLOUDFLARE_ACCOUNT_ID; do
  if [ -z "${!name:-}" ]; then
    echo "set $name in $env_file (in CI: in the environment)" >&2
    exit 1
  fi
done

# The state lives in its own R2 bucket, autorouter-pulumi-state, apart from every other
# project's; both stacks keep theirs there. Pulumi reaches R2 through its S3 API.
export AWS_ACCESS_KEY_ID=$PULUMI_STATE_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$PULUMI_STATE_SECRET_ACCESS_KEY
unset AWS_PROFILE AWS_SESSION_TOKEN
export PULUMI_BACKEND_URL=${PULUMI_BACKEND_URL:-"s3://autorouter-pulumi-state?endpoint=https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com&region=auto&use_path_style=true"}
export PULUMI_CONFIG_PASSPHRASE
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] && export CLOUDFLARE_API_TOKEN
export PULUMI_STACK=${PULUMI_STACK:-production}
cd "$pulumi_dir"
