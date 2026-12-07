// The stack's config (Pulumi.<stack>.yaml), set by scripts/setup.sh from infra/pulumi/.env.
// Everything is stored as a secret: this repository is public, and the stack files are committed.
import * as pulumi from "@pulumi/pulumi";
import { parseEmails } from "./emails.ts";

const config = new pulumi.Config();

export const settings = {
  accountId: config.requireSecret("cloudflareAccountId"),
  zoneId: config.requireSecret("cloudflareZoneId"),

  /** Dev only: who Cloudflare Access lets into the dev site. Read only by a stack with a gate. */
  accessEmails: () => config.requireSecret("accessEmails").apply(parseEmails),
};
