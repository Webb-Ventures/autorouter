// The stack's config, set by scripts/setup.sh from infra/pulumi/.env. Both ids are stored
// as secrets: this repository is public, and Pulumi.production.yaml is committed.
import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

export const settings = {
  accountId: config.requireSecret("cloudflareAccountId"),
  zoneId: config.requireSecret("cloudflareZoneId"),
};
