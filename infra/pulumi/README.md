# Infrastructure (Pulumi)

Cloudflare is autorouter.dev's only infrastructure, and this stack owns it. Wrangler only
uploads the Worker's code.

| Pulumi manages                                                            | Where          |
| ------------------------------------------------------------------------- | -------------- |
| `autorouter.dev` and `www.autorouter.dev` as Workers custom domains       | `src/index.ts` |
| The `autorouter-web` Worker's existence (a placeholder until first deploy) | `src/providers/worker.ts` |

`src/names.ts` holds every name the stack and `site/wrangler.jsonc` share, and
`test/names.test.ts` fails if they drift apart, or if `wrangler.jsonc` starts making routes or
domains itself.

One stack, `production`. Local development needs none of this: in `site/`, `pnpm dev` runs
Next.js and `pnpm preview` serves the built page with wrangler.

## State

The state lives in its own R2 bucket, `autorouter-pulumi-state`, apart from every other
project's (`scripts/env.sh` sets `PULUMI_BACKEND_URL`). The stack's config is encrypted with
`PULUMI_CONFIG_PASSPHRASE`, so `Pulumi.production.yaml` is committed. The account and zone ids
are stored as secrets too, because this repository is public.

## First time

1. Add `autorouter.dev` to the Cloudflare account (Add a domain) and point the registrar's
   nameservers at the two Cloudflare gives you. Wait until the zone is active.
2. Make the state bucket by hand (it can't hold its own state): R2 → Create bucket →
   `autorouter-pulumi-state`. Then R2 → Manage API tokens → Create: Object Read & Write, that
   bucket only.
3. Make Pulumi's API token (My Profile → API Tokens → Create custom token):
   - Zone, autorouter.dev: DNS Edit, Workers Routes Edit
   - Account: Workers Scripts Edit
4. Copy `.env.example` to `.env` and fill it in.
5. Set up and preview:

   ```bash
   bash infra/pulumi/scripts/setup.sh
   ```

   Commit the `Pulumi.production.yaml` it writes: the deploy workflow needs it.

6. Give GitHub the same values, once for each of the two environments the deploy workflow
   uses ("Deploying from CI" below says what they are and how they are protected):

   ```bash
   gh secret set --env infra-preview --env-file infra/pulumi/.env
   gh secret set --env production --env-file infra/pulumi/.env
   ```

7. Open a pull request into `main`. It gets a Pulumi preview as a comment. Merge it, then
   approve the **Deploy** run: it applies the stack, deploys the page and checks that
   `https://autorouter.dev` answers.

Between the apply and the page's deploy, both hostnames answer 503 from a placeholder Worker
that Pulumi uploads (a custom domain needs a Worker to exist). Wrangler's deploy replaces its
code.

If `autorouter.dev` or `www` already has a DNS record, the custom domain can't be made: delete
the record in the dashboard first, then run the workflow again.

## Deploying from CI

`.github/workflows/deploy.yml`, laid out as mergepond's. Production only, from `main` only.

**A pull request into `main`** that touches `infra/pulumi/` gets `pulumi preview`, as one
comment that each push rewrites. Pull requests from forks get none: they have no secrets.
Before the stack is set up the comment says so and the check passes.

**A merge to `main`** that touches `site/`, `infra/pulumi/` or the lockfile (or Actions → Deploy
→ Run workflow, on `main`) runs, in order:

1. **Checks**: all of `ci.yml`, as on a pull request.
2. **Pulumi preview** of what this deploy would change, in the run's summary.
3. **Approval**: the run waits for one of the `production` environment's required reviewers
   (Review deployments, on the run's page). Read the preview first. Rejecting it deploys nothing.
4. **Deploy production**: `scripts/deploy.sh up` applies the stack (a Worker that is already
   deployed is left alone), `wrangler deploy` uploads the page, and the job fetches
   `https://autorouter.dev`, retrying for a few minutes.

Deploys run one at a time and are never cancelled halfway. A deploy left waiting for approval
is replaced by the next merge's.

The two environments (Settings → Environments):

| Environment     | Used by           | Protection                                         |
| --------------- | ----------------- | -------------------------------------------------- |
| `infra-preview` | the preview job   | none: it changes nothing, and pull requests use it |
| `production`    | the deploy job    | required reviewers; deployment branches: `main`    |

Each holds the same five secrets: `PULUMI_STATE_ACCESS_KEY_ID`,
`PULUMI_STATE_SECRET_ACCESS_KEY`, `PULUMI_CONFIG_PASSPHRASE`, `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN`. A pull request from a branch of this repository runs its own code with
`infra-preview`'s secrets, so that environment's `CLOUDFLARE_API_TOKEN` is better a second
token with the same scopes set to Read. `test/deploy-workflow.test.ts` fails if either job
stops passing a name `scripts/env.sh` requires, if the preview moves into `production`, or if
the deploy loses its environment. After rotating a token, update `.env` and run the
`gh secret set` lines from First time again.

To make the environments again, with yourself as the reviewer:

```bash
gh api --method PUT repos/Webb-Ventures/autorouter/environments/infra-preview
gh api --method PUT repos/Webb-Ventures/autorouter/environments/production \
  -f "reviewers[][type]=User" -F "reviewers[][id]=$(gh api user --jq .id)" \
  -F "deployment_branch_policy[protected_branches]=false" \
  -F "deployment_branch_policy[custom_branch_policies]=true"
gh api --method POST repos/Webb-Ventures/autorouter/environments/production/deployment-branch-policies \
  -f name=main
```

## By hand

The same steps from your machine, with `.env` filled in:

```bash
bash infra/pulumi/scripts/deploy.sh preview                       # what an apply would change
bash infra/pulumi/scripts/deploy.sh up                            # apply
bash infra/pulumi/scripts/run.sh pulumi stack output              # hostnames, url
bash infra/pulumi/scripts/run.sh pnpm --filter @autorouter/site run deploy  # ship the page
```

A change to hostnames goes in `src/names.ts`.

## Checks

```bash
pnpm install
pnpm --filter @autorouter/infra run typecheck
pnpm --filter @autorouter/infra test
```
