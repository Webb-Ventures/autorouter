import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, stat, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileTokenStore,
  NeedsLoginError,
  authHint,
  backgroundAuth,
  clearAuth,
  hasAuth,
  oauthDir,
  readAuth,
  setClientInformation,
  writeAuth,
  recordScopeChallenge,
  clearScopeChallenge,
} from "../src/config/oauth.ts";
import { normalizeServer } from "../src/config/adapters/shared.ts";
import { chooseScopes, probeOAuth, runLogin, summarizeScopes, usesNoOAuth } from "../src/cli/login.ts";
import { isReadOnlyScope, readOnlyScopes, requestableScopes } from "../src/config/scopes.ts";

let home: string;
const prevHome = process.env.AUTOROUTER_HOME;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "autorouter-oauth-"));
  process.env.AUTOROUTER_HOME = home;
});

afterEach(async () => {
  if (prevHome === undefined) delete process.env.AUTOROUTER_HOME;
  else process.env.AUTOROUTER_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
});

describe("oauth token store", () => {
  test("round-trips tokens and reports auth state", async () => {
    expect(await hasAuth("datadog")).toBe(false);
    await writeAuth("datadog", { tokens: { access_token: "abc", token_type: "Bearer" } });
    expect(await hasAuth("datadog")).toBe(true);
    expect((await readAuth("datadog")).tokens?.access_token).toBe("abc");
    await clearAuth("datadog");
    expect(await hasAuth("datadog")).toBe(false);
  });

  test("merges patches rather than replacing the file", async () => {
    await writeAuth("supabase", { codeVerifier: "v1" });
    await writeAuth("supabase", { tokens: { access_token: "t", token_type: "Bearer" } });
    const stored = await readAuth("supabase");
    expect(stored.codeVerifier).toBe("v1");
    expect(stored.tokens?.access_token).toBe("t");
  });

  test("keeps 0600 on rewrite, not just on create", async () => {
    // writeFile's mode argument is ignored for an existing file, so a second
    // write could silently widen permissions on a bearer token.
    await writeAuth("linear", { codeVerifier: "v" });
    await writeAuth("linear", { tokens: { access_token: "t", token_type: "Bearer" } });
    const files = (await readdir(oauthDir())).join("\n");
    const path = join(oauthDir(), files.trim().split("\n")[0]!);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("sanitises namespaced server names into one path segment", async () => {
    await writeAuth("plugin:datadog:mcp", { tokens: { access_token: "t", token_type: "Bearer" } });
    const listing = ((await readdir(oauthDir())).join("\n")).trim();
    expect(listing).not.toContain("/");
    expect(await hasAuth("plugin:datadog:mcp")).toBe(true);
  });

  test("background provider refuses to open a browser", async () => {
    const provider = backgroundAuth("datadog", 33418);
    expect(provider.redirectUrl).toBe("http://localhost:33418/callback");
    await expect(provider.redirectToAuthorization(new URL("https://example.com/authorize"))).rejects.toThrow(
      NeedsLoginError,
    );
  });

  test("registers its own redirect_uri in client metadata", async () => {
    const provider = new FileTokenStore("datadog", 40000, () => {});
    expect(provider.clientMetadata.redirect_uris).toEqual(["http://localhost:40000/callback"]);
    expect(provider.clientMetadata.token_endpoint_auth_method).toBe("none");
  });

  test("missing PKCE verifier names the command that fixes it", async () => {
    const provider = new FileTokenStore("datadog", 33418, () => {});
    await expect(provider.codeVerifier()).rejects.toThrow(/autorouter login datadog/);
  });

  test("invalidateCredentials('tokens') keeps the client registration", async () => {
    await writeAuth("datadog", {
      tokens: { access_token: "t", token_type: "Bearer" },
      clientInformation: { client_id: "cid" } as any,
    });
    const provider = new FileTokenStore("datadog", 33418, () => {});
    await provider.invalidateCredentials("tokens");
    const stored = await readAuth("datadog");
    expect(stored.tokens).toBeUndefined();
    // Re-registering on every 401 would churn a client record per refresh.
    expect(stored.clientInformation?.client_id).toBe("cid");
  });

  test("invalidateCredentials('all') removes the file entirely", async () => {
    await writeAuth("datadog", { tokens: { access_token: "t", token_type: "Bearer" } });
    await new FileTokenStore("datadog", 33418, () => {}).invalidateCredentials("all");
    expect(await hasAuth("datadog")).toBe(false);
    expect(await readAuth("datadog")).toEqual({});
  });

  test("readAuth tolerates a corrupt file instead of throwing", async () => {
    await writeAuth("datadog", { codeVerifier: "v" });
    const files = ((await readdir(oauthDir())).join("\n")).trim();
    await writeFile(join(oauthDir(), files), "{ not json");
    expect(await readAuth("datadog")).toEqual({});
  });
});

describe("a server with no OAuth", () => {
  type Extra = (path: string, origin: string) => Response | undefined;
  const servers: Server[] = [];
  const stopAll = () => {
    for (const s of servers.splice(0)) {
      s.closeAllConnections();
      s.close();
    }
  };
  afterEach(stopAll);

  /** Answers `initialize` with no credentials and 404s everything else, as Workspace MCP's legacy mode does. */
  async function plain(extra?: Extra) {
    const seen: string[] = [];
    const server = createServer(async (req, res) => {
      const origin = `http://${req.headers.host}`;
      const { pathname } = new URL(req.url ?? "/", origin);
      seen.push(`${req.method} ${pathname}`);
      req.resume();
      const answer =
        extra?.(pathname, origin) ??
        (pathname === "/mcp" && req.method === "POST"
          ? Response.json({
              jsonrpc: "2.0",
              id: 1,
              result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "plain", version: "0" } },
            })
          : new Response("not found", { status: 404 }));
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const entry = normalizeServer("plain", { url }, "config") as Extract<
      NonNullable<ReturnType<typeof normalizeServer>>,
      { transport: "http" }
    >;
    return { url, entry, seen };
  }

  async function login(raw: Record<string, unknown>, opts: { force?: boolean } = {}) {
    const cwd = await mkdtemp(join(tmpdir(), "autorouter-cwd-"));
    await writeFile(join(cwd, ".autorouter.json"), JSON.stringify({ import: [], servers: { plain: raw } }));
    const prevCfg = process.env.AUTOROUTER_CONFIG;
    delete process.env.AUTOROUTER_CONFIG;
    try {
      return await runLogin({ server: "plain", cwd, ...opts });
    } finally {
      if (prevCfg !== undefined) process.env.AUTOROUTER_CONFIG = prevCfg;
      await rm(cwd, { recursive: true, force: true });
    }
  }

  test("login says there is nothing to log in to, instead of asking for an OAuth app", async () => {
    const { url } = await plain();
    const result = await login({ url });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("does not use OAuth");
    expect(result.message).not.toContain("dynamic client registration");
    expect(result.message).not.toContain('"oauth" block');
    // Nothing was granted, so the automatic reindex must not fire.
    expect(result.authorized).toBeFalsy();
  });

  test("a configured client does not send the browser to an /authorize that is not there", async () => {
    const { url } = await plain();
    const result = await login({ url, oauth: { clientId: "abc.apps.example" } });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("does not use OAuth");
    expect(result.message).toContain('The "oauth" block on plain in the config is not used');
  });

  test("a server that wants a grant is not mistaken for one", async () => {
    const { entry, seen } = await plain((path) =>
      path === "/mcp" ? new Response("unauthorized", { status: 401 }) : undefined,
    );
    expect(await usesNoOAuth(entry)).toBe(false);
    // The 401 settles it; discovery is left to the real flow.
    expect(seen).toEqual(["POST /mcp"]);
  });

  test("published authorization metadata means there is something to log in to", async () => {
    const { entry } = await plain((path, origin) =>
      path === "/.well-known/oauth-authorization-server"
        ? Response.json({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            response_types_supported: ["code"],
          })
        : undefined,
    );
    expect(await usesNoOAuth(entry)).toBe(false);
  });

  test("so does an /authorize endpoint with no metadata in front of it", async () => {
    const { entry } = await plain((path) =>
      path === "/authorize" ? new Response("missing client_id", { status: 400 }) : undefined,
    );
    expect(await usesNoOAuth(entry)).toBe(false);
  });

  test("an unreachable server is neither: it is unreachable", async () => {
    const { entry } = await plain();
    stopAll();
    expect(await usesNoOAuth(entry)).toBe(false);
    expect(await probeOAuth(entry)).toEqual({ unreachable: expect.any(String) });
  });

  test("a slow server is left for the normal flow, not called unreachable", async () => {
    const { entry } = await plain();
    const slow = (async () => {
      throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect(await probeOAuth(entry, slow)).toBe("some");
  });

  /**
   * A plugin that ships its address as a placeholder until its setup runs
   * (Datadog's is `https://not-setup/v1/mcp`). The old answer was to go and
   * register an OAuth app, which nothing about the situation called for.
   */
  test("login on a host that does not exist says so, and keeps the grant --force would replace", async () => {
    await writeAuth("plain", { tokens: { access_token: "kept", token_type: "Bearer" } });
    const result = await login({ url: "https://not-setup/v1/mcp" }, { force: true });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("could not reach https://not-setup/v1/mcp");
    expect(result.message).not.toContain("dynamic client registration");
    expect((await readAuth("plain")).tokens?.access_token).toBe("kept");
  });
});

describe("autorouter login", () => {
  test("rejects an unknown server by name, listing the real ones", async () => {
    const { runLogin } = await import("../src/cli/login.ts");
    const cwd = await mkdtemp(join(tmpdir(), "autorouter-cwd-"));
    await writeFile(
      join(cwd, ".autorouter.json"),
      JSON.stringify({ import: [], servers: { real: { url: "https://example.com/mcp" } } }),
    );
    const prevCfg = process.env.AUTOROUTER_CONFIG;
    delete process.env.AUTOROUTER_CONFIG;
    try {
      const result = await runLogin({ server: "nope", cwd });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("real");
    } finally {
      if (prevCfg !== undefined) process.env.AUTOROUTER_CONFIG = prevCfg;
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("refuses OAuth-only flags on a stdio server instead of ignoring them", async () => {
    const { runLogin } = await import("../src/cli/login.ts");
    const cwd = await mkdtemp(join(tmpdir(), "autorouter-cwd-"));
    await writeFile(
      join(cwd, ".autorouter.json"),
      JSON.stringify({ import: [], servers: { local: { command: "echo", args: ["hi"] } } }),
    );
    const prevCfg = process.env.AUTOROUTER_CONFIG;
    delete process.env.AUTOROUTER_CONFIG;
    try {
      const result = await runLogin({ server: "local", cwd, readOnly: true });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("stdio");
      expect(result.message).toContain("--read-only");
    } finally {
      if (prevCfg !== undefined) process.env.AUTOROUTER_CONFIG = prevCfg;
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("does not clobber an existing grant without --force", async () => {
    const { runLogin } = await import("../src/cli/login.ts");
    const cwd = await mkdtemp(join(tmpdir(), "autorouter-cwd-"));
    await writeFile(
      join(cwd, ".autorouter.json"),
      JSON.stringify({ import: [], servers: { remote: { url: "https://example.com/mcp" } } }),
    );
    await writeAuth("remote", { tokens: { access_token: "t", token_type: "Bearer" } });
    const prevCfg = process.env.AUTOROUTER_CONFIG;
    delete process.env.AUTOROUTER_CONFIG;
    try {
      const result = await runLogin({ server: "remote", cwd });
      expect(result.ok).toBe(true);
      expect(result.message).toContain("--force");
      expect(await hasAuth("remote")).toBe(true);
      // Nothing changed, so the automatic reindex must not fire.
      expect(result.authorized).toBeFalsy();
    } finally {
      if (prevCfg !== undefined) process.env.AUTOROUTER_CONFIG = prevCfg;
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("only a call that stores a new grant reports `authorized`", async () => {
    // `ok` is true for --list-scopes and for a server that already had a grant.
    // The reindex keys off `authorized` instead, because neither of those
    // changes what the router can reach and a reindex is not free.
    const { runLogin } = await import("../src/cli/login.ts");
    const cwd = await mkdtemp(join(tmpdir(), "autorouter-cwd-"));
    await writeFile(
      join(cwd, ".autorouter.json"),
      JSON.stringify({
        import: [],
        servers: { remote: { url: "https://example.com/mcp" }, local: { command: "echo", args: ["hi"] } },
      }),
    );
    await writeAuth("remote", { tokens: { access_token: "t", token_type: "Bearer" } });
    const prevCfg = process.env.AUTOROUTER_CONFIG;
    delete process.env.AUTOROUTER_CONFIG;
    try {
      for (const opts of [
        { server: "nope", cwd }, // unknown server
        { server: "local", cwd }, // stdio, OAuth does not apply
        { server: "remote", cwd }, // already granted
        { server: "remote", cwd, device: true, manual: true }, // conflicting flags
      ]) {
        const result = await runLogin(opts);
        expect(result.authorized).toBeFalsy();
      }
    } finally {
      if (prevCfg !== undefined) process.env.AUTOROUTER_CONFIG = prevCfg;
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

describe("oauth: state, discovery and pre-registered clients", () => {
  test("issues a fresh CSRF state each time, and keeps it out of the shared file", async () => {
    const provider = new FileTokenStore("datadog", 33418, () => {});
    const a = await provider.state!();
    expect(provider.pendingState).toBe(a);
    const b = await provider.state!();
    // A reused state would let a callback from an abandoned attempt validate.
    expect(b).not.toBe(a);
    expect(provider.pendingState).toBe(b);
    // Every router on the machine reads and writes that file.
    expect(await readAuth("datadog")).toEqual({});
  });

  test("caches and returns discovery state", async () => {
    const provider = new FileTokenStore("datadog", 33418, () => {});
    expect(await provider.discoveryState!()).toBeUndefined();
    await provider.saveDiscoveryState!({ authorizationServerUrl: "https://as.example.com" } as any);
    expect((await provider.discoveryState!())?.authorizationServerUrl).toBe("https://as.example.com");
  });

  test("invalidateCredentials('discovery') actually clears the cache", async () => {
    const provider = new FileTokenStore("datadog", 33418, () => {});
    await provider.saveDiscoveryState!({ authorizationServerUrl: "https://stale.example.com" } as any);
    await writeAuth("datadog", { tokens: { access_token: "t", token_type: "Bearer" } });
    await provider.invalidateCredentials("discovery");
    // Dropping the cache is the whole recovery path when a provider moves its
    // authorization server; a no-op here strands the user on a dead endpoint.
    expect(await provider.discoveryState!()).toBeUndefined();
    expect((await readAuth("datadog")).tokens?.access_token).toBe("t");
  });

  test("invalidateCredentials('verifier') drops the state with it", async () => {
    const provider = new FileTokenStore("datadog", 33418, () => {});
    // What a version that still wrote them to the file left behind.
    await writeAuth("datadog", { codeVerifier: "old", state: "old" });
    await provider.saveCodeVerifier("v");
    await provider.state!();
    await provider.invalidateCredentials("verifier");
    const stored = await readAuth("datadog");
    expect(stored.codeVerifier).toBeUndefined();
    expect(stored.state).toBeUndefined();
    expect(provider.pendingState).toBeUndefined();
    await expect(provider.codeVerifier()).rejects.toThrow(/autorouter login datadog/);
  });

  test("invalidateCredentials keeps the file at 0600", async () => {
    await writeAuth("datadog", {
      tokens: { access_token: "t", token_type: "Bearer" },
      clientInformation: { client_id: "cid" } as any,
    });
    await new FileTokenStore("datadog", 33418, () => {}).invalidateCredentials("tokens");
    const file = ((await readdir(oauthDir())).join("\n")).trim();
    expect((await stat(join(oauthDir(), file))).mode & 0o777).toBe(0o600);
  });

  test("accepts a hand-registered client for servers without RFC 7591", async () => {
    await setClientInformation("github", { client_id: "Iv1.abc", client_secret: "s" } as any);
    const provider = new FileTokenStore("github", 33418, () => {});
    const info = await provider.clientInformation();
    expect(info?.client_id).toBe("Iv1.abc");
    // logout must clear a hand-registered client too, or a stale one survives.
    await clearAuth("github");
    expect(await new FileTokenStore("github", 33418, () => {}).clientInformation()).toBeUndefined();
  });
});

describe("authHint", () => {
  test("rewrites authorization failures into the fixing command", () => {
    for (const err of [
      new Error("HTTP 401 Unauthorized"),
      new Error("Error POSTing to endpoint: invalid_token"),
      new NeedsLoginError("datadog"),
      new Error("invalid_grant: refresh token expired"),
    ]) {
      expect(authHint("datadog", err)).toBe("needs authorization — run: autorouter login datadog");
    }
  });

  test("leaves unrelated failures verbatim", () => {
    // Rewriting a DNS or crash error into "run login" would send the user
    // chasing a credential problem that does not exist.
    expect(authHint("datadog", new Error("getaddrinfo ENOTFOUND"))).toBe("getaddrinfo ENOTFOUND");
    expect(authHint("datadog", new Error("connect ECONNREFUSED"))).toContain("ECONNREFUSED");
  });
});

describe("credential headers", () => {
  test("drops headers that expanded to empty", () => {
    // Datadog ships "${DD_API_KEY:-}". Sending DD_API_KEY:"" makes a server that
    // branches on header presence take the API-key path with an empty key,
    // instead of falling through to the bearer token we do hold.
    delete process.env.DD_API_KEY;
    const entry = normalizeServer(
      "mcp",
      {
        url: "https://mcp.datadoghq.com/v1/mcp",
        headers: { DD_API_KEY: "${DD_API_KEY:-}", "X-Real": "keep" },
      },
      "plugins",
    );
    expect(entry?.transport).toBe("http");
    expect((entry as any).headers).toEqual({ "X-Real": "keep" });
  });

  test("omits the header map entirely when nothing survives", () => {
    delete process.env.DD_API_KEY;
    const entry = normalizeServer(
      "mcp",
      { url: "https://x.example.com/mcp", headers: { DD_API_KEY: "${DD_API_KEY:-}" } },
      "plugins",
    );
    expect((entry as any).headers).toBeUndefined();
  });

  test("keeps a header whose variable is actually set", () => {
    process.env.DD_API_KEY = "real-key";
    try {
      const entry = normalizeServer(
        "mcp",
        { url: "https://x.example.com/mcp", headers: { DD_API_KEY: "${DD_API_KEY:-}" } },
        "plugins",
      );
      expect((entry as any).headers).toEqual({ DD_API_KEY: "real-key" });
    } finally {
      delete process.env.DD_API_KEY;
    }
  });
});

describe("oauth callback validation", () => {
  const evaluate = async (query: string, expected?: string) => {
    const { evaluateCallback } = await import("../src/cli/login.ts");
    return evaluateCallback(new URLSearchParams(query), expected);
  };

  test("accepts a code carrying the state we issued", async () => {
    expect(await evaluate("code=abc&state=s1", "s1")).toEqual({ code: "abc", failure: null });
  });

  test("rejects a code with the wrong state", async () => {
    // Any page the user has open can reach a loopback listener. Exchanging an
    // injected code would bind the router to the attacker's account.
    const r = await evaluate("code=attacker&state=other", "s1");
    expect(r.code).toBeUndefined();
    expect(r.failure).toContain("state mismatch");
  });

  test("rejects a code with no state at all", async () => {
    const r = await evaluate("code=attacker", "s1");
    expect(r.failure).toContain("state mismatch");
  });

  test("surfaces the provider's error_description, not just the code", async () => {
    const r = await evaluate(
      "error=invalid_scope&error_description=mcp_all+is+not+granted&state=s1",
      "s1",
    );
    expect(r.failure).toBe("invalid_scope: mcp_all is not granted");
  });

  test("reports a bare error when no description is given", async () => {
    expect((await evaluate("error=access_denied&state=s1", "s1")).failure).toBe("access_denied");
  });

  test("reports an empty callback rather than hanging", async () => {
    expect((await evaluate("state=s1", "s1")).failure).toBe("no code returned");
  });
});

describe("scope selection", () => {
  const SUPABASE = [
    "organizations:read", "projects:read", "projects:write",
    "database:read", "database:write", "storage:read", "storage:write",
  ];

  test("the resource's own scopes win over the authorization server's superset", () => {
    // Regression: the union of both documents sent Supabase four scopes its MCP
    // resource does not accept (analytics_config:read, auth:read, domains:read,
    // rest:read), and the authorize request came back
    // "scope.8: Invalid option" rather than opening a browser.
    const resource = ["organizations:read", "projects:read", "database:write"];
    const authServer = [...resource, "auth:read", "domains:read", "rest:write"];
    expect(requestableScopes(resource, authServer)).toEqual(resource);
    expect(chooseScopes(requestableScopes(resource, authServer), { readOnly: true }))
      .toEqual({ scope: "organizations:read projects:read" });
  });

  test("falls back to the authorization server when the resource lists none", () => {
    // Datadog: the one required scope lives only on the authorization server,
    // and a grant issued without it is unusable.
    expect(requestableScopes([], ["mcp_all"])).toEqual(["mcp_all"]);
    expect(requestableScopes(undefined, ["mcp_all"])).toEqual(["mcp_all"]);
    expect(requestableScopes(undefined, undefined)).toEqual([]);
  });

  test("--all-scopes overrides the narrowing a previous grant carried", () => {
    // The escape hatch from the dead end below: a read-only grant against a
    // server that exposes write tools cannot be widened by refreshing, and
    // `login --force` alone replays `previous` and re-issues the same narrow
    // grant. Without this flag there is no way out that does not involve
    // retyping all 13 scope names.
    const previous = "organizations:read projects:read";
    expect(chooseScopes(SUPABASE, { allScopes: true, previous })).toEqual({
      scope: SUPABASE.join(" "),
    });
  });

  test("contradictory scope flags are refused rather than silently ranked", () => {
    const bad = chooseScopes(SUPABASE, { allScopes: true, readOnly: true });
    expect(bad).toHaveProperty("error");
    expect((bad as { error: string }).error).toContain("pick one");
  });

  test("classifies read and write scopes", () => {
    expect(isReadOnlyScope("database:read")).toBe(true);
    expect(isReadOnlyScope("database:write")).toBe(false);
    expect(isReadOnlyScope("write:issues")).toBe(false);
    expect(isReadOnlyScope("admin.all")).toBe(false);
    // Datadog's single scope: "all" means everything, so it must not pass as
    // read-only just because the word "write" is absent.
    expect(isReadOnlyScope("mcp_all")).toBe(false);
    expect(isReadOnlyScope("mcp_read")).toBe(true);
  });

  // Verbatim from https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/mcp/v1
  const G = "https://www.googleapis.com/auth/";
  const GMAIL_READ = [
    `${G}gmail.drafts.readonly`,
    `${G}gmail.labels.readonly`,
    `${G}gmail.messages.readonly`,
    `${G}gmail.metadata`,
    `${G}gmail.readonly`,
    `${G}gmail.settings.filters.readonly`,
  ];
  const GMAIL_WRITE = [
    "https://mail.google.com/",
    `${G}gmail.compose`,
    `${G}gmail.drafts`,
    `${G}gmail.drafts.create`,
    `${G}gmail.labels`,
    `${G}gmail.labels.create`,
    `${G}gmail.messages`,
    `${G}gmail.messages.delete`,
    `${G}gmail.messages.modify`,
    `${G}gmail.modify`,
    `${G}gmail.send`,
    `${G}gmail.send.self`,
    `${G}gmail.settings.basic`,
    `${G}gmail.settings.filters`,
  ];
  const GMAIL = [...GMAIL_WRITE, ...GMAIL_READ].sort();

  test("Google scopes are read-only only when they say so", () => {
    // Regression: none of these carries a word like "write", so 15 of Gmail's
    // 20 scopes were labelled read — the full-mailbox scope among them — and
    // --read-only would have granted permanent delete while looking restricted.
    expect(GMAIL).toHaveLength(20);
    for (const s of GMAIL_WRITE) expect([s, isReadOnlyScope(s)]).toEqual([s, false]);
    for (const s of GMAIL_READ) expect([s, isReadOnlyScope(s)]).toEqual([s, true]);
    expect(readOnlyScopes(GMAIL)).toEqual(GMAIL_READ);
    expect(chooseScopes(GMAIL, { readOnly: true })).toEqual({ scope: GMAIL_READ.join(" ") });
    expect(summarizeScopes(`https://mail.google.com/ ${G}gmail.readonly`)).not.toContain("read-only)");

    // The suffix is Google's convention, so it holds across products, and it
    // outranks a product name that happens to contain a mutating word.
    expect(isReadOnlyScope(`${G}calendar.readonly`)).toBe(true);
    expect(isReadOnlyScope(`${G}calendar`)).toBe(false);
    expect(isReadOnlyScope(`${G}drive`)).toBe(false);
    expect(isReadOnlyScope(`${G}drive.metadata`)).toBe(false); // edits metadata, unlike gmail.metadata
    expect(isReadOnlyScope(`${G}drive.metadata.readonly`)).toBe(true);
    expect(isReadOnlyScope(`${G}admin.directory.user.readonly`)).toBe(true);
    expect(isReadOnlyScope(`${G}admin.directory.user`)).toBe(false);
    expect(isReadOnlyScope(`${G}cloud-platform`)).toBe(false);
    expect(isReadOnlyScope(`${G}cloud-platform.read-only`)).toBe(true);
    expect(isReadOnlyScope(`${G}devstorage.read_only`)).toBe(true);
    expect(isReadOnlyScope(`${G}devstorage.read_write`)).toBe(false);
    expect(isReadOnlyScope(`${G}logging.read`)).toBe(true);
    // "readonly" has to be the suffix, not just somewhere in the name.
    expect(isReadOnlyScope(`${G}gmail.readonly.extended`)).toBe(false);
    expect(isReadOnlyScope(`${G}gmailreadonly`)).toBe(false);

    // Sign-in scopes identify the user and touch nothing.
    for (const s of ["openid", "email", "profile", `${G}userinfo.email`, `${G}userinfo.profile`]) {
      expect([s, isReadOnlyScope(s)]).toEqual([s, true]);
    }
  });

  test("a URL scope with no read-only marker counts as write", () => {
    // Bare product URLs are the widest grants a provider has.
    expect(isReadOnlyScope("https://mail.google.com/")).toBe(false);
    expect(isReadOnlyScope("https://www.google.com/m8/feeds")).toBe(false);
    expect(isReadOnlyScope("https://graph.microsoft.com/.default")).toBe(false);
    expect(isReadOnlyScope("api://0f1e2d3c/access_as_user")).toBe(false);
    // A marker in the path counts; one in the host does not.
    expect(isReadOnlyScope("https://graph.microsoft.com/Mail.Read")).toBe(true);
    expect(isReadOnlyScope("https://graph.microsoft.com/Mail.ReadWrite")).toBe(false);
    expect(isReadOnlyScope("https://graph.microsoft.com/Mail.Send")).toBe(false);
    expect(isReadOnlyScope("https://api.example.com/auth/items.readonly")).toBe(true);
    expect(isReadOnlyScope("https://read.example.com/everything")).toBe(false);
    expect(isReadOnlyScope("https://readonly.example.com/")).toBe(false);
    // A marker does not rescue a scope that also names a mutation.
    expect(isReadOnlyScope("https://api.example.com/read/write")).toBe(false);
    // Only googleapis.com/auth/ gets Google's rule; a lookalike host does not.
    expect(isReadOnlyScope("https://www.googleapis.com.example.com/auth/admin.readonly")).toBe(false);
  });

  test("verbs that mutate without saying write", () => {
    for (const s of ["mail.send", "send:mail", "messages:compose", "rows.insert", "data_import", "members:remove", "pages.edit"]) {
      expect([s, isReadOnlyScope(s)]).toEqual([s, false]);
    }
    // Whole words only: these merely contain one.
    for (const s of ["editor:read", "sender.read", "important:read", "removed_items:read"]) {
      expect([s, isReadOnlyScope(s)]).toEqual([s, true]);
    }
  });

  test("--read-only keeps only the non-mutating scopes", () => {
    const r = chooseScopes(SUPABASE, { readOnly: true });
    expect(r).toEqual({ scope: "organizations:read projects:read database:read storage:read" });
  });

  test("--read-only refuses rather than silently requesting nothing", () => {
    // Requesting an empty scope is treated by most providers as "give the
    // default", which is the opposite of what was asked for.
    const r = chooseScopes(["mcp_all"], { readOnly: true });
    expect("error" in r && r.error).toContain("no read-only scopes");
  });

  test("--read-only needs advertised scopes to work from", () => {
    const r = chooseScopes([], { readOnly: true });
    expect("error" in r && r.error).toContain("advertises none");
  });

  test("--scopes accepts commas or spaces and wins over --read-only", () => {
    expect(chooseScopes(SUPABASE, { scopes: "database:read, projects:write", readOnly: true }))
      .toEqual({ scope: "database:read projects:write" });
  });

  test("--scopes warns about unadvertised names but still requests them", () => {
    // Datadog advertises only mcp_all yet issues mcp_read; an incomplete
    // discovery document must not block a name the provider accepts.
    const r = chooseScopes(["mcp_all"], { scopes: "mcp_read" });
    expect(r).toEqual({ scope: "mcp_read", warn: ["mcp_read"] });
  });

  test("an empty --scopes is an error, not a full grant", () => {
    expect("error" in chooseScopes(SUPABASE, { scopes: "  " })).toBe(true);
  });

  test("a re-login inherits the previous narrowing", () => {
    expect(chooseScopes(SUPABASE, { previous: "database:read" })).toEqual({ scope: "database:read" });
    // An explicit choice still overrides it.
    expect(chooseScopes(SUPABASE, { previous: "database:read", readOnly: true }))
      .toEqual({ scope: "organizations:read projects:read database:read storage:read" });
  });

  test("with no preference, everything advertised is requested", () => {
    expect(chooseScopes(SUPABASE, {})).toEqual({ scope: SUPABASE.join(" ") });
    expect(chooseScopes([], {})).toEqual({ scope: undefined });
  });

  test("summarizes a short grant in full and a long one by write count", () => {
    expect(summarizeScopes("a:read b:read")).toBe("scope: a:read, b:read  (read-only)");
    const many = Array.from({ length: 20 }, (_, i) => `s${i}:read`).concat("db:write");
    const line = summarizeScopes(many.join(" "));
    expect(line).toContain("21 granted, 1 of them write");
    expect(line).toContain("db:write");
  });
});


describe("insufficient_scope challenges", () => {
  const CHALLENGE =
    'Bearer error="insufficient_scope", ' +
    'error_description="This tool requires the database:write OAuth scope.", ' +
    'scope="database:write", resource_metadata="https://mcp.supabase.com/.well-known/x"';

  test("turns the transport's dead end into the command that fixes it", () => {
    recordScopeChallenge("supabase", CHALLENGE);
    // Verbatim from @modelcontextprotocol/sdk streamableHttp.js. The transport
    // retries a 403 by re-running auth(), which refreshes -- and a refresh
    // cannot widen a grant -- so the replay draws the identical 403 and this
    // message is all that is left of it.
    const hint = authHint("supabase", new Error("Server returned 403 after trying upscoping"));
    expect(hint).toContain("database:write");
    expect(hint).toContain("autorouter login supabase --force --all-scopes");
    expect(hint).not.toContain("upscoping");
    clearScopeChallenge("supabase");
  });

  test("a 401 still reports as a missing grant, not a narrow one", () => {
    recordScopeChallenge("supabase", CHALLENGE);
    expect(authHint("supabase", new Error("HTTP 401 Unauthorized"))).toBe(
      "needs authorization \u2014 run: autorouter login supabase",
    );
    clearScopeChallenge("supabase");
  });

  test("challenges are per server and ignored when absent", () => {
    recordScopeChallenge("supabase", CHALLENGE);
    const other = authHint("linear", new Error("Server returned 403 after trying upscoping"));
    expect(other).toBe("Server returned 403 after trying upscoping");
    clearScopeChallenge("supabase");
  });

  test("ignores a 403 that is not about scope", () => {
    recordScopeChallenge("stripe", 'Bearer error="invalid_token"');
    expect(authHint("stripe", new Error("boom 403"))).toBe("boom 403");
  });

  test("an unrelated error is passed through untouched", () => {
    recordScopeChallenge("supabase", CHALLENGE);
    expect(authHint("supabase", new Error("ECONNRESET"))).toBe("ECONNRESET");
    clearScopeChallenge("supabase");
  });
});
