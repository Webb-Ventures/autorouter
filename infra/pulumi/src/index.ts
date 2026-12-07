// autorouter.dev's Cloudflare account: everything except the Worker's code, which
// wrangler deploys (`pnpm run deploy` in site/). Two stacks run this program, each with
// its own Worker and hostnames: `production` (autorouter.dev, www) and `dev`
// (dev.autorouter.dev). src/names.ts names them.
//
// - Website Worker (site/): its hostnames as custom domains. A custom domain makes its
//   own DNS record and certificate. The production Worker sends www to the bare domain.
// - Dev only: Cloudflare Access on the dev hostname. People sign in as one of the allowed
//   addresses; CI's checks show a service token. Nobody else gets as far as the Worker.
//
// The zone itself is added to Cloudflare by hand (README.md, First time), as the
// state bucket is.
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { namesFor, stageOf } from "./names.ts";
import { WorkerScript } from "./providers/worker.ts";
import { settings } from "./settings.ts";

const { WEB, GATE } = namesFor(stageOf(pulumi.getStack()));
const { accountId, zoneId } = settings;

// A custom domain needs a Worker that exists. Before the first wrangler deploy this
// uploads a placeholder; a deployed Worker is left alone.
const webScript = new WorkerScript("web-script", { accountId, scriptName: WEB.worker });

/**
 * The dev gate: one Access application over every dev hostname. The allowed people sign in;
 * the CI token gets through without a person (Access's "Service Auth"), for the checks the
 * dev workflow runs after each deploy. As mergepond's staging gate.
 */
function devGate(gate: NonNullable<typeof GATE>) {
  const ciToken = new cloudflare.ZeroTrustAccessServiceToken("ci-token", {
    accountId,
    name: gate.ciToken,
    // A year, Cloudflare's default, written down. Refresh it in Zero Trust before it runs out.
    duration: "8760h",
  });
  const people = new cloudflare.ZeroTrustAccessPolicy("gate-people-policy", {
    accountId,
    name: gate.peoplePolicy,
    decision: "allow",
    includes: settings.accessEmails().apply((emails) => emails.map((email) => ({ email: { email } }))),
  });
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
      { id: people.id, precedence: 1 },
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
// with `pulumi stack output --show-secrets`, as the dev workflow does for its checks.
export const ciAccessClientId = gate?.ciToken.clientId;
export const ciAccessClientSecret = gate ? pulumi.secret(gate.ciToken.clientSecret) : undefined;
export const ciAccessTokenExpiresAt = gate?.ciToken.expiresAt;
