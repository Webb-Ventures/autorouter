// Every name the stack and site/wrangler.jsonc share. test/names.test.ts fails if they
// drift apart. No Pulumi imports here, so the test runs without the providers.

export const DOMAIN = "autorouter.dev";

/** The landing page Worker (site/). The first hostname is the canonical one. */
export const WEB = {
  worker: "autorouter-web",
  hostnames: [DOMAIN, `www.${DOMAIN}`],
} as const;

/** Where Pulumi keeps its state: an R2 bucket made by hand (it can't hold its own state). */
export const STATE_BUCKET = "autorouter-pulumi-state";
