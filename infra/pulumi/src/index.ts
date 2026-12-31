// autorouter.dev's Cloudflare account: everything except the Worker's code, which
// wrangler deploys (`pnpm run deploy` in site/). Two stacks run this program, each with
// its own Worker and hostnames: `production` (autorouter.dev, www) and `dev`
// (the staging site, staging.autorouter.dev). src/names.ts names them.
//
// - Website Worker (site/): its hostnames as custom domains. A custom domain makes its
//   own DNS record and certificate. The production Worker sends www to the bare domain.
// - Dev only: Cloudflare Access on the staging hostname. People sign in as one of mergepond's
//   staging admins (that stack's policy, attached here); CI's checks show a service token.
//   Nobody else gets as far as the Worker.
//
// The zone itself is added to Cloudflare by hand (README.md, First time), as the
// state bucket is.
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { namesFor, stageOf } from "./names.ts";
import { WorkerScript } from "./providers/worker.ts";
import { settings } from "./settings.ts";
import { sharedPolicyId } from "./shared-policy.ts";

const { WEB, GATE } = namesFor(stageOf(pulumi.getStack()));
const { accountId, zoneId } = settings;

// A custom domain needs a Worker that exists. Before the first wrangler deploy this
// uploads a placeholder; a deployed Worker is left alone.
const webScript = new WorkerScript("web-script", { accountId, scriptName: WEB.worker });

/**
 * The dev gate: one Access application over every dev hostname. Mergepond's staging admins
 * sign in; the CI token gets through without a person (Access's "Service Auth"), for the
 * checks staging.yml runs after each deploy. As mergepond's staging gate.
 */
function devGate(gate: NonNullable<typeof GATE>) {
  const ciToken = new cloudflare.ZeroTrustAccessServiceToken("ci-token", {
    accountId,
    name: gate.ciToken,
    // A year, Cloudflare's default, written down. Refresh it in Zero Trust before it runs out.
    duration: "8760h",
  });
  // Who may sign in is mergepond's reusable policy, looked up by name on every preview and
  // apply, so this stack follows it if it is replaced and stops if it is renamed or removed.
  // The account id is a secret, which would make the answer one too; a policy's id is not,
  // and in the clear a preview shows which policies the application has.
  const peopleId = pulumi.unsecret(
    cloudflare
      .getZeroTrustAccessPoliciesOutput({ accountId })
      .apply((listed) => sharedPolicyId(listed.results, gate.peoplePolicy)),
  );
  const machines = new cloudflare.ZeroTrustAccessPolicy("gate-machines-policy", {
    accountId,
    name: gate.machinesPolicy,
    // Cloudflare's "Service Auth": a valid token, no identity, no login page.
    decision: "non_identity",
    includes: [{ serviceToken: { tokenId: ciToken.id } }],
  });
  const app = new cloudflare.ZeroTrustAccessApplication("gate-access", {
    accountId,
    type: "self_hosted",
    name: gate.app,
    domain: gate.hostnames[0],
    destinations: gate.hostnames.map((uri) => ({ type: "public", uri })),
    sessionDuration: "24h",
    appLauncherVisible: false,
    policies: [
      { id: peopleId, precedence: 1 },
      { id: machines.id, precedence: 2 },
    ],
  });
  return { app, ciToken };
}

const gate = GATE ? devGate(GATE) : undefined;

const domains = WEB.hostnames.map(
  (hostname) =>
    new cloudflare.WorkersCustomDomain(
      `web-domain-${hostname}`,
      { accountId, zoneId, hostname, service: WEB.worker },
      // On dev the gate comes first: the hostname never answers without Access in front of it.
      { dependsOn: gate ? [webScript, gate.app] : [webScript] },
    ),
);

export const worker = WEB.worker;
export const hostnames = pulumi.all(domains.map((d) => d.hostname));
export const url = `https://${WEB.hostnames[0]}`;

// Dev only (left out of production's outputs). The token's secret is a Pulumi secret: read it
// with `pulumi stack output --show-secrets`, as staging.yml does for its checks.
export const ciAccessClientId = gate?.ciToken.clientId;
export const ciAccessClientSecret = gate ? pulumi.secret(gate.ciToken.clientSecret) : undefined;
export const ciAccessTokenExpiresAt = gate?.ciToken.expiresAt;
