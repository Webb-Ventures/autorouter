// The stack's config (Pulumi.<stack>.yaml), set by scripts/setup.sh from infra/pulumi/.env.
// Everything is stored as a secret: this repository is public, and the stack files are committed.
import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

export const settings = {
  accountId: config.requireSecret("cloudflareAccountId"),
  zoneId: config.requireSecret("cloudflareZoneId"),
};
