// Every name the stacks and site/wrangler.jsonc share, for each stack. test/names.test.ts
// fails if they drift apart. No Pulumi imports here, so the tests run without the providers.

export const DOMAIN = "autorouter.dev";

/**
 * The stacks this program knows: production (autorouter.dev) and dev, which is the staging site
 * (staging.autorouter.dev). The stack was named when that site was dev.autorouter.dev; its state,
 * its Worker and the GitHub environments that hold its secrets keep the name.
 */
export const STAGES = ["production", "dev"] as const;
export type Stage = (typeof STAGES)[number];

/** The stage a Pulumi stack name stands for; anything else is refused. */
export function stageOf(stack: string | undefined): Stage {
  const found = STAGES.find((s) => s === stack);
  if (!found) throw new Error(`unknown stack "${stack}": this program has ${STAGES.join(" and ")}`);
  return found;
}

/** Every name the program gives a resource on `stage`. */
export function namesFor(stage: Stage) {
  const prod = stage === "production";

  /** The landing page Worker (site/). The first hostname is the canonical one. */
  const WEB = {
    worker: prod ? "autorouter-web" : `autorouter-web-${stage}`,
    // One label under the zone, so its universal certificate covers it.
    hostnames: prod ? [DOMAIN, `www.${DOMAIN}`] : [`staging.${DOMAIN}`],
  };

  /**
   * Dev only: Cloudflare Access on every hostname of the staging site. People sign in as one of mergepond's
   * staging admins; CI's checks show a service token. Production is public and has none.
   */
  const GATE = prod
    ? null
    : {
        app: `autorouter ${stage} (Pulumi)`,
        hostnames: [...WEB.hostnames],
        // Not ours: mergepond's staging stack makes this policy (the same Cloudflare account)
        // and decides who is in it. The gate looks it up by this name and attaches it.
        peoplePolicy: "Mergepond staging admins (Pulumi)",
        machinesPolicy: `autorouter ${stage} machines (Pulumi)`,
        ciToken: `autorouter ${stage} CI checks (Pulumi)`,
      };

  return { stage, WEB, GATE };
}

export type Names = ReturnType<typeof namesFor>;

export const PRODUCTION = namesFor("production");
export const DEV = namesFor("dev");

/** Where Pulumi keeps its state: an R2 bucket made by hand (it can't hold its own state). */
export const STATE_BUCKET = "autorouter-pulumi-state";
