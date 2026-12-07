// No Pulumi imports here, so the tests run without the providers.

/** The addresses in a comma-separated list. An empty list is refused: nobody could sign in. */
export function parseEmails(list: string): string[] {
  const emails = list
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (emails.length === 0) throw new Error("accessEmails is empty: nobody could sign in to the dev site");
  const bad = emails.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad.length > 0) throw new Error(`accessEmails: ${bad.length} of ${emails.length} entries are not email addresses`);
  return emails;
}
