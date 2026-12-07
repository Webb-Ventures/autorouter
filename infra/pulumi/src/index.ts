// autorouter.dev's Cloudflare account: everything except the Worker's code, which
// wrangler deploys (`pnpm run deploy` in site/).
//
// - Website Worker (site/): autorouter.dev and www.autorouter.dev as custom domains.
//   A custom domain makes its own DNS record and certificate. The Worker sends www
//   to the bare domain.
//
// The zone itself is added to Cloudflare by hand (README.md, First time), as the
// state bucket is.
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { WEB } from "./names.ts";
import { WorkerScript } from "./providers/worker.ts";
import { settings } from "./settings.ts";

const { accountId, zoneId } = settings;

// A custom domain needs a Worker that exists. Before the first wrangler deploy this
// uploads a placeholder; a deployed Worker is left alone.
const webScript = new WorkerScript("web-script", { accountId, scriptName: WEB.worker });

const domains = WEB.hostnames.map(
  (hostname) =>
    new cloudflare.WorkersCustomDomain(
      `web-domain-${hostname}`,
      { accountId, zoneId, hostname, service: WEB.worker },
      { dependsOn: webScript },
    ),
);

export const worker = WEB.worker;
export const hostnames = pulumi.all(domains.map((d) => d.hostname));
export const url = `https://${WEB.hostnames[0]}`;
