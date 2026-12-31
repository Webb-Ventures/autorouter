# Infrastructure (Pulumi)

Cloudflare is autorouter.dev's only infrastructure, and this stack owns it. Wrangler only
uploads the Worker's code.

| Pulumi manages                                                            | Where          |
| ------------------------------------------------------------------------- | -------------- |
| `autorouter.dev` and `www.autorouter.dev` as Workers custom domains       | `src/index.ts` |
| The `autorouter-web` Worker's existence (a placeholder until first deploy) | `src/providers/worker.ts` |
| Staging: `staging.autorouter.dev` on its own Worker, `autorouter-web-dev`  | `src/index.ts` |
| Staging: Cloudflare Access in front of `staging.autorouter.dev`            | `src/index.ts` |

`src/names.ts` holds every name the stack and `site/wrangler.jsonc` share, and
`test/names.test.ts` fails if they drift apart, or if `wrangler.jsonc` starts making routes or
domains itself.

Two stacks run the same program:

| Stack        | Site                                    | Worker               | Deployed from      |
| ------------ | --------------------------------------- | -------------------- | ------------------ |
| `production` | `autorouter.dev`, public                | `autorouter-web`     | `main`, approved   |
| `dev`        | `staging.autorouter.dev`, behind Access | `autorouter-web-dev` | `staging`          |

The staging site's stack is called `dev`, and so are its Worker, wrangler's environment and the
GitHub environments below: it was `dev.autorouter.dev`, deployed from `main`, before there was a
`staging` branch. Renaming them would mean new state and setting every secret again, for a name
nobody visiting the site sees.

The scripts work on `production` unless `PULUMI_STACK=dev` is set. Local development needs
neither: in `site/`, `pnpm dev` runs Next.js and `pnpm preview` serves the built page with
wrangler.

## State

The state lives in its own R2 bucket, `autorouter-pulumi-state`, apart from every other
project's (`scripts/env.sh` sets `PULUMI_BACKEND_URL`). Both stacks keep theirs there. A
stack's config is encrypted with `PULUMI_CONFIG_PASSPHRASE`, so `Pulumi.production.yaml` and
`Pulumi.dev.yaml` are committed. The account and zone ids are stored as secrets too, because
this repository is public.

## First time

1. Add `autorouter.dev` to the Cloudflare account (Add a domain) and point the registrar's
   nameservers at the two Cloudflare gives you. Wait until the zone is active.
2. Make the state bucket by hand (it can't hold its own state): R2 → Create bucket →
   `autorouter-pulumi-state`. Then R2 → Manage API tokens → Create: Object Read & Write, that
   bucket only.
3. Make Pulumi's API token (My Profile → API Tokens → Create custom token):
   - Zone, autorouter.dev: DNS Edit, Workers Routes Edit
   - Account: Workers Scripts Edit (and two Access permissions if you want the staging site:
     "The staging site" below)
4. Copy `.env.example` to `.env` and fill it in.
5. Set up and preview:

   ```bash
   bash infra/pulumi/scripts/setup.sh
   ```

   Commit the `Pulumi.production.yaml` it writes: the deploy workflow needs it.

6. Give GitHub the same values, once for each environment the production workflows use
   ("Deploying from CI" below says what they are and how they are protected), and turn pull
   request previews on:

   ```bash
   gh secret set --env infra-production-ro --env-file infra/pulumi/.env
   gh secret set --env infra-production-rw --env-file infra/pulumi/.env
   gh secret set --env production --env-file infra/pulumi/.env
   gh variable set INFRA_PREVIEW_ON_PULL_REQUEST --body true
   ```

7. Release (`RELEASING.md`): the pull request from `staging` into `main` gets the
   production stack's plan as a comment. Merge it, then approve the **Deploy** run twice: once
   for the apply, having read the plan, and once for the page. It then checks that
   `https://autorouter.dev` answers. Nothing reaches production from `staging` itself.

Between the apply and the page's deploy, both hostnames answer 503 from a placeholder Worker
that Pulumi uploads (a custom domain needs a Worker to exist). Wrangler's deploy replaces its
code.

If `autorouter.dev` or `www` already has a DNS record, the custom domain can't be made: delete
the record in the dashboard first, then run the workflow again.

## Deploying from CI

Three workflows, laid out as BTS's (`bts-backend` and `bts-platform`, `infra.yml`):

- **`infra.yml`** is all of Pulumi in CI: a read-only preview that saves its
  plan, and an apply held to that plan. It has no `push` trigger. Pull requests start it, and
  the two below call it.
- **`staging.yml`** (`staging`) calls it for `dev`, then deploys the page and checks it ("The
  staging site" below).
- **`deploy.yml`** (`main`) calls it for `production`, then deploys the page.

**Production changes only from `main`.** A push to `staging` deploys the staging site and
nothing else; a pull request deploys nothing. Two things hold that, each on its own:

1. `deploy.yml` starts only on a push to `main`, and every job in it checks the branch again,
   so a run started by hand from another branch does nothing. `infra.yml`'s apply refuses
   `production` anywhere but `main`.
2. The `infra-production-rw` and `production` environments allow only `main`, so a branch's
   own copy of a workflow gets neither their secrets nor their approval.

**A pull request** that touches `infra/pulumi/` or the lockfile gets the plan as one comment
per stack, rewritten on each push: into `staging` it is dev's, and into `main` (the
pull request that releases, from `staging`) it is production's. Pull requests from forks get
none: they have no secrets. Until the repository variable `INFRA_PREVIEW_ON_PULL_REQUEST` is
`true` nothing is previewed. The type-check and tests are `ci.yml`'s, on every pull request.

**A merge into `main`** that touches `site/`, `infra/pulumi/` or the lockfile (or
Actions → Deploy → Run workflow, on `main`) runs, in order:

1. **Checks**: waits for `ci.yml` to pass on the commit. It tests only what no earlier run
   has (`RELEASING.md`, "What a merge to main does").
2. **Preview / production**: `pulumi preview --save-plan`, with the plan in the job's summary.
   A plan that deletes or replaces a resource is refused here unless
   `expected-deletions.json` lists it (below).
3. **Apply / production**, only if the plan changes something: the run waits for one of the
   `infra-production-rw` environment's required reviewers (Review deployments, on the run's
   page). Read the plan first. Then `pulumi up --plan` applies exactly that plan; if Cloudflare
   changed in between it fails instead, and running the workflow again makes a new plan.
4. **Deploy production**: waits for a `production` reviewer, then `wrangler deploy` uploads the
   page and the job fetches `https://autorouter.dev`, retrying for a few minutes.

Most releases change only the page, plan no change, and ask for the one approval; a release
that touches neither the page nor the stack starts no deploy at all. Deploys run one at a time
and are never cancelled halfway. `publish.yml` runs on the same push and pushes nothing
to a branch, only its tag, so the site is not deployed a second time.

To preview or apply a stack without deploying the page: Actions → Infra → Run workflow, with
the stack, and `apply` ticked to apply. Production applies from `main` only and dev
from `staging` only, whatever branch the run is started on.

### Environments

BTS's jobs take an AWS role over OIDC, a read-only one to preview and another to apply, and
the environment's name is what lets a job take it. There is no AWS here: the state is in R2,
reached through its S3 API with a key, and a stack's secrets are encrypted with a passphrase.
So how far a job reaches is which environment's secrets it gets (Settings → Environments):

| Environment           | Used by                         | Branches     | Protection         | `CLOUDFLARE_API_TOKEN` |
| --------------------- | ------------------------------- | ------------ | ------------------ | ---------------------- |
| `infra-production-ro` | Preview / production            | any          | none               | read                   |
| `infra-production-rw` | Apply / production              | `main`       | required reviewers | edit                   |
| `infra-dev-ro`        | Preview / dev, and dev's check  | any          | none               | read                   |
| `infra-dev-rw`        | Apply / dev                     | `staging`    | none               | edit                   |
| `production`          | the page's deploy, `deploy.yml` | `main`       | required reviewers | edit                   |
| `dev`                 | the page's deploy, `staging.yml` | `staging`   | none               | edit                   |

The four `infra-*` environments each hold the same five secrets:
`PULUMI_STATE_ACCESS_KEY_ID`, `PULUMI_STATE_SECRET_ACCESS_KEY`, `PULUMI_CONFIG_PASSPHRASE`,
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. `production` and `dev` need only the last
two, for wrangler. The `-ro` environments take no branch policy, because a pull request's ref
(`refs/pull/N/merge`) matches none, so a pull request from a branch of this repository runs
its own program with their secrets. Give them a second `CLOUDFLARE_API_TOKEN` with the same
scopes set to Read, and if you can a state key that only reads: a preview takes no lock and
writes nothing. (`gh secret set --env-file` gives every environment the `.env`'s edit token;
set the read one over it afterwards.) Both stacks' state is in the one bucket, so any state
key reaches both.

`test/deploy-workflow.test.ts` fails if a Pulumi step stops passing a name `scripts/env.sh`
requires, if the preview moves into a `-rw` environment, if the apply stops being held to the
preview's plan, if the plan is uploaded unencrypted, or if any job of `deploy.yml` stops
asking for `main`. After rotating a token, update `.env` and run the
`gh secret set` lines from First time again.

To make the environments again, with yourself as the reviewer:

```bash
me=$(gh api user --jq .id)
for env in infra-production-ro infra-dev-ro; do
  gh api --method PUT "repos/Webb-Ventures/autorouter/environments/$env"
done
for env in infra-production-rw production; do
  gh api --method PUT "repos/Webb-Ventures/autorouter/environments/$env" \
    -f "reviewers[][type]=User" -F "reviewers[][id]=$me" \
    -F "deployment_branch_policy[protected_branches]=false" \
    -F "deployment_branch_policy[custom_branch_policies]=true"
  gh api --method POST "repos/Webb-Ventures/autorouter/environments/$env/deployment-branch-policies" -f name=main
done
for env in infra-dev-rw dev; do
  gh api --method PUT "repos/Webb-Ventures/autorouter/environments/$env" \
    -F "deployment_branch_policy[protected_branches]=false" \
    -F "deployment_branch_policy[custom_branch_policies]=true"
  gh api --method POST "repos/Webb-Ventures/autorouter/environments/$env/deployment-branch-policies" -f name=staging
done
```

An environment that already has a policy for another branch keeps it: delete that one in
Settings → Environments. (Before there was a `staging` branch, production's were `release/v*`
and dev's were `main`.)

### The plan

The preview saves its plan and the apply is held to it, so the plan a reviewer read is the
plan that runs. `.github/scripts/infra-plan.mjs` reads it: whether there is anything to apply,
the table in the run's summary and the comment, and the delete guard.

A plan that would delete or replace a resource fails the preview unless
`expected-deletions.json` lists it under its stack, so a resource that silently left the
program never reaches an apply:

```json
{ "dev": [{ "urn": "urn:pulumi:dev::autorouter::…", "op": "delete", "why": "the hostname is retired" }] }
```

The failed run prints the URN. Add the entry in the pull request that makes the change, and
take it out once it has applied (the guard warns about an entry no plan uses). A provider's own
delete, which a `@pulumi/cloudflare` bump makes, needs no entry.

BTS uploads the plan as it is; its repositories are private. This one is public, anyone can
download its artifacts, and a saved plan holds each resource's id in the clear, the Worker's
being made of the account id. So the plan goes from the preview to the apply encrypted with
`PULUMI_CONFIG_PASSPHRASE`, the comment is written from a list of URNs and operations, and
anything shaped like a Cloudflare id is taken out of the diff before it is posted.

## The staging site

`staging.autorouter.dev` is the same page, built from `staging`, on its own Worker.
Cloudflare Access sits in front of the hostname: mergepond's staging admins sign in through
Access, and nobody else reaches the Worker. The stack makes the
Access application before the hostname, so the hostname never answers without it. The staging
Worker has no `workers.dev` or preview address, which would be a way around Access, and it
asks not to be indexed (`X-Robots-Tag`, and a `robots.txt` that disallows everything).

Set it up once:

1. Give `CLOUDFLARE_API_TOKEN` two more account permissions: Access: Apps and Policies Edit,
   and Access: Service Tokens Edit. (Zero Trust is already on in this account: mergepond's
   staging site uses it, and people sign in here the same way they do there.)
2. Set up the stack and preview it. It stops if it can't find mergepond's policy:

   ```bash
   PULUMI_STACK=dev bash infra/pulumi/scripts/setup.sh
   ```

   Commit the `Pulumi.dev.yaml` it writes. Until it is committed the staging workflow deploys
   nothing and says so.

3. Give its three environments the same values ("Deploying from CI" above):

   ```bash
   gh secret set --env infra-dev-ro --env-file infra/pulumi/.env
   gh secret set --env infra-dev-rw --env-file infra/pulumi/.env
   gh secret set --env dev --env-file infra/pulumi/.env
   ```

`.github/workflows/staging.yml` and `infra.yml` then do the rest:

- **A pull request into `staging`** that touches `infra/pulumi/` gets the dev stack's plan,
  as a comment.
- **A merge to `staging`** that touches `site/`, `infra/pulumi/` or the lockfile waits
  for `ci.yml`, previews the dev stack and applies that plan, deploys the page to `autorouter-web-dev`, and
  runs `scripts/check-dev.sh`: a request without a token must not get the page, and one with
  the stack's CI service token must get it, with the no-index header. No approval: it is staging.

The CI token is made by the stack and read from its outputs (`ciAccessClientId`,
`ciAccessClientSecret`), so it is never stored in GitHub. It lasts a year
(`ciAccessTokenExpiresAt`); refresh it in Zero Trust → Access → Service auth before then.

Who may sign in is not this stack's to say. The application attaches the reusable Access
policy "Mergepond staging admins (Pulumi)", which mergepond's staging stack makes in the same
Cloudflare account: add or remove a person there and it holds for both sites at once. This
stack looks the policy up by name on every preview and apply (`src/shared-policy.ts`), so it
follows the policy if mergepond replaces it, and the deploy fails, leaving the site as it was,
if the policy is renamed, removed, or no longer an "allow" policy. To give this site its own
list instead, make a policy here and attach that. The CI token has its own policy: mergepond's
machines policy would let mergepond's tokens in.

`test/stacks.test.ts` fails if production gains an Access resource, if staging's hostname stops
depending on its gate, or if the application gets a policy other than those two.

Its environments have no reviewers, and pull requests into `staging` from this
repository's branches run with `infra-dev-ro`'s secrets. They hold the same token and state
key as production's unless you give them their own: a token limited to what dev needs is
safer, though both stacks' state is in the one bucket, so the state key reaches both either way.

## By hand

The same steps from your machine, with `.env` filled in:

```bash
bash infra/pulumi/scripts/deploy.sh preview                       # what an apply would change
bash infra/pulumi/scripts/deploy.sh up                            # apply
bash infra/pulumi/scripts/run.sh pulumi stack output              # hostnames, url
bash infra/pulumi/scripts/run.sh pnpm --filter @autorouter/site run deploy  # ship the page
```

For the dev stack, put `PULUMI_STACK=dev` in front of each, and ship the page with
`run deploy:dev`. A change to hostnames goes in `src/names.ts`.

## Checks

```bash
pnpm install
pnpm --filter @autorouter/infra run typecheck
pnpm --filter @autorouter/infra test
```
