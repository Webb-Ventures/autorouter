// What the Worker, its tests and the page share. Kept out of worker.ts because the
// Workers runtime accepts only handlers as exports of the entry module.

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** "dev" on the staging site's Worker (wrangler.jsonc, env.dev); unset in production. */
  STAGE?: string;
}

/** What the staging site tells crawlers, should one ever get past Cloudflare Access. */
export const NOINDEX = "noindex, nofollow";
export const ROBOTS_DISALLOW_ALL = "User-agent: *\nDisallow: /\n";

export const CANONICAL_HOST = "autorouter.dev";

/**
 * Everything the page loads is its own: no third parties, no inline style. Next.js
 * writes the page's data into inline scripts, so each is allowed by its SHA-256 hash
 * (base64), computed from the HTML being served; nothing else inline can run.
 */
export function contentSecurityPolicy(inlineScriptHashes: readonly string[] = []): string {
  const scripts = ["'self'", ...inlineScriptHashes.map((hash) => `'sha256-${hash}'`)].join(" ");
  return (
    `default-src 'none'; script-src ${scripts}; style-src 'self'; font-src 'self'; img-src 'self' data:; ` +
    "connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
};
