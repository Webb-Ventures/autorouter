// No Pulumi imports here, so the tests run without the providers.

/** What this needs of an Access policy, as Cloudflare lists them. */
export interface ListedPolicy {
  id?: string;
  name?: string;
  decision?: string;
}

/**
 * The id of the account's policy called `name`, which another project's stack owns. Refused
 * unless there is exactly one and it lets people in by signing in ("allow"): a bypass or
 * service-auth policy under that name would open the site instead of guarding it.
 */
export function sharedPolicyId(policies: readonly ListedPolicy[], name: string): string {
  const found = policies.filter((p) => p.name === name);
  if (found.length !== 1) {
    throw new Error(`expected one Access policy named "${name}" in the account, found ${found.length}`);
  }
  const [policy] = found;
  if (policy!.decision !== "allow") {
    throw new Error(`the Access policy "${name}" is "${policy!.decision}", not "allow": not attaching it`);
  }
  if (!policy!.id) throw new Error(`the Access policy "${name}" has no id`);
  return policy!.id;
}
