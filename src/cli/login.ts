import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthServerInfo } from "@modelcontextprotocol/sdk/client/auth.js";
import { resolveConfig } from "../config/resolve.ts";
import { ask } from "../util/ask.ts";
import { serializeRefresh } from "../config/refresh.ts";
import { deviceEndpoint, looksHeadless, runDeviceFlow } from "./device.ts";
import {
  CALLBACK_PORT,
  FileTokenStore,
  clearAuth,
  discoverServerInfo,
  hasAuth,
  readAuth,
  setClientInformation,
  unsetOAuthVars,
  writeAuth,
} from "../config/oauth.ts";
import {
  isReadOnlyScope,
  parseScopeList,
  readOnlyScopes,
  requestableScopes,
  unknownScopes,
} from "../config/scopes.ts";
import type { OAuthSettings, ServerEntry } from "../config/types.ts";
import { runLocalLogin } from "./loginLocal.ts";
import { ensureManaged, isManaged } from "../util/managed.ts";
import { describeNetworkError } from "../util/net.ts";

/**
 * Runs the OAuth authorization-code flow for one server and stores the grant.
 * A local (stdio) server has no grant to obtain and is handed to loginLocal.ts.
 *
 * The redirect target is a loopback HTTP server started for the duration of the
 * flow. A fixed port is used rather than an ephemeral one because the port is
 * baked into the redirect_uri that gets registered with the provider, and a
 * registration made on one port is useless on the next run.
 *
 * A server entry's `oauth` block (the one Claude Code reads) supplies the
 * client, the callback port, the scopes to pin and a metadata URL to use
 * instead of discovery. Flags given for one run outrank it.
 */

export type LoginResult = {
  ok: boolean;
  message: string;
  /**
   * A grant was newly stored by this call. Distinct from `ok`, which is also
   * true for `--list-scopes` and for a server that already had one — neither
   * changes what the router can reach, so neither should trigger a reindex.
   */
  authorized?: boolean;
};

export async function runLogin(opts: {
  server: string;
  cwd: string;
  port?: number;
  force?: boolean;
  /** Pre-registered client, for servers without RFC 7591 registration. */
  clientId?: string;
  clientSecret?: string;
  /** Exact scopes to request, overriding whatever the server advertises. */
  scopes?: string;
  /** Request only the scopes that do not grant mutation. */
  readOnly?: boolean;
  /**
   * Request everything the server advertises, discarding any narrowing a
   * previous grant carried. The escape hatch from a grant that was narrowed
   * past what the server actually needs.
   */
  allScopes?: boolean;
  /** Print the available scopes and exit without authorizing. */
  listScopes?: boolean;
  /** Force RFC 8628: print a code to enter on another device, poll for the result. */
  device?: boolean;
  /** Force the paste-the-code flow: print the URL, read the redirect back in. */
  manual?: boolean;
  /** Local servers: the sign-in command to run (the argv after a bare `--`). */
  loginCommand?: string[];
}): Promise<LoginResult> {
  const resolved = await resolveConfig(opts.cwd);
  const entry = resolved.servers.find((s) => s.name === opts.server);
  if (!entry) {
    const names = resolved.servers.map((s) => s.name).join(", ");
    return { ok: false, message: `Unknown server "${opts.server}". Known: ${names}` };
  }
  if (entry.transport !== "http") {
    // Every one of these shapes an OAuth grant. Dropping them silently would
    // read as though --read-only had restricted a server it never touched.
    const oauthOnly = (
      [
        ["--list-scopes", opts.listScopes],
        ["--read-only", opts.readOnly],
        ["--all-scopes", opts.allScopes],
        ["--scopes", opts.scopes],
        ["--device", opts.device],
        ["--manual", opts.manual],
        ["--client-id", opts.clientId],
        ["--client-secret", opts.clientSecret],
      ] as const
    )
      .filter(([, set]) => set)
      .map(([flag]) => flag);
    if (oauthOnly.length) {
      return {
        ok: false,
        message:
          `${entry.name} is a local (stdio) server, so ${oauthOnly.join(", ")} ${oauthOnly.length > 1 ? "do" : "does"} not apply — ` +
          `${oauthOnly.length > 1 ? "those shape" : "that shapes"} an OAuth grant, and a local server signs in through its own command.\n` +
          `  autorouter login ${entry.name} [-- <sign-in command>]`,
      };
    }
    return await runLocalLogin(entry, { command: opts.loginCommand });
  }
  if (opts.loginCommand?.length) {
    return {
      ok: false,
      message:
        `${entry.name} is an http server and is authorized over OAuth, so a sign-in command after -- does not apply.\n` +
        `  autorouter login ${entry.name}`,
    };
  }
  // A server the router runs has to be up before anything can be asked of it,
  // and running the block as it is written now: `login` right after turning on
  // the server's OAuth mode in `start.env` would otherwise discover against the
  // old process, or against nothing.
  if (isManaged(entry)) {
    try {
      await ensureManaged(entry, {
        onLaunch: (restart) =>
          console.error(
            `${restart ? "Restarting" : "Starting"} ${entry.name}: ` +
              `${[entry.start.command, ...entry.start.args].join(" ")}\n  Waiting for ${entry.url}…`,
          ),
      });
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }
  if (opts.listScopes) return await describeScopes(entry);

  const configured = entry.oauth;
  const unset = unsetOAuthVars(configured);
  if (unset.length) {
    return {
      ok: false,
      message:
        `${entry.name}: its oauth config refers to ${unset.map((n) => `\${${n}}`).join(", ")}, which ` +
        `${unset.length > 1 ? "are" : "is"} not set in this shell.\n` +
        `  Export ${unset.length > 1 ? "them" : "it"} and run the command again.`,
    };
  }
  // The config says which app this server uses. A different id on the command
  // line would authorize with one client and leave every later connection
  // refreshing with the other, which fails in a way that names neither.
  if (opts.clientId && configured?.clientId && opts.clientId !== configured.clientId) {
    return {
      ok: false,
      message:
        `${entry.name}: --client-id differs from the oauth.clientId in this server's config.\n` +
        `  The configured client is the one every connection uses, so change it there, or drop the flag.`,
    };
  }

  // Read before --force wipes the file, so the replacement grant can inherit
  // the narrowing the old one was given.
  const previous = await readAuth(entry.name);
  const { requestedScope: previousScope, pinnedScope: previousPin } = previous;
  if (!opts.force && (await hasAuth(entry.name))) {
    // A scope request against an existing grant is a no-op without --force, and
    // saying only "already has a grant" reads as though the narrowing applied.
    const asked = opts.readOnly
      ? "--read-only"
      : opts.allScopes
        ? "--all-scopes"
        : opts.scopes
          ? "--scopes"
          : null;
    return {
      ok: true,
      message: asked
        ? `${entry.name} already has a stored grant, so ${asked} was not applied.\n` +
          `  Scopes are fixed when the grant is issued; re-run with --force to authorize again.` +
          (previousScope ? `\n  Current: ${previousScope.split(/\s+/).join(", ")}` : "")
        : `${entry.name} already has a stored grant. Re-run with --force to replace it.` +
          (previousScope ? `\n  Scopes: ${previousScope.split(/\s+/).join(", ")}` : ""),
    };
  }

  if (opts.device && opts.manual) {
    return { ok: false, message: "--device and --manual are different flows; pick one." };
  }

  // Checked here as well as where the client is stored: a mistake in the
  // arguments is reported before anything goes out on the network.
  if (opts.clientSecret && !opts.clientId && !configured?.clientId) {
    return {
      ok: false,
      message: `${entry.name}: --client-secret needs a client to belong to; pass --client-id, or set oauth.clientId in the server's config.`,
    };
  }

  // Asked before --force clears anything and before a browser opens: with no
  // server to reach, or no authorization server behind it, there is no grant
  // to replace and no page to open.
  const probe = await probeOAuth(entry);
  if (typeof probe === "object") {
    return {
      ok: false,
      message:
        `${entry.name}: could not reach ${entry.url}: ${probe.unreachable}\n` +
        `  Nothing was changed. That address comes from ${entry.origin}; a server that is new or was just updated\n` +
        `  may still hold a placeholder until its own setup is run. Check it with: autorouter doctor`,
    };
  }
  if (probe === "none") {
    return {
      ok: true,
      message:
        `${entry.name} does not use OAuth, so there is nothing to log in to: it answers without a grant, ` +
        `publishes no authorization metadata, and has no authorization endpoint.\n` +
        `  It is usable as it is: autorouter list --server ${entry.name}\n` +
        `  A server that reaches another service for you either signs in to it itself, usually with a link\n` +
        `  from the first tool call that needs it, or has an OAuth mode to turn on where it is started` +
        (isManaged(entry) ? ` (the\n  "env" of its "start" block). Turn that on and run this again.` : `.`) +
        (configured ? `\n  The "oauth" block on ${entry.name} in the config is not used; remove it.` : ""),
    };
  }

  // --force replaces a grant; it must not be a way to lose one. The old grant
  // is cleared only now, after the arguments have been checked, and put back
  // if the new login does not produce a token (a timeout, a refused scope, a
  // closed browser tab).
  if (opts.force) await clearAuth(entry.name);
  const keepPrevious = async () => {
    if (opts.force && previous.tokens?.access_token && !(await hasAuth(entry.name))) {
      await writeAuth(entry.name, {}, previous);
    }
  };
  try {
    const result = await attempt(entry);
    if (!result.ok) await keepPrevious();
    return result;
  } catch (err) {
    await keepPrevious();
    throw err;
  }

  async function attempt(entry: Extract<ServerEntry, { transport: "http" }>): Promise<LoginResult> {
  const port = opts.port ?? configured?.callbackPort ?? CALLBACK_PORT;
  // --client-secret on its own completes a client whose id is in the config:
  // that is the arrangement for a secret kept out of the file.
  const clientId = opts.clientId ?? (opts.clientSecret ? configured?.clientId : undefined);
  if (clientId) {
    await setClientInformation(entry.name, {
      client_id: clientId,
      ...(opts.clientSecret ? { client_secret: opts.clientSecret } : {}),
    });
    // A client the user registered by hand is used as given. Without this the
    // device flow saw a client it had not registered itself and replaced it
    // with a dynamically registered one whenever the provider offered that.
    await writeAuth(entry.name, { deviceClient: true });
  } else if (opts.clientSecret) {
    return {
      ok: false,
      message: `${entry.name}: --client-secret needs a client to belong to; pass --client-id, or set oauth.clientId in the server's config.`,
    };
  }
  const want = {
    scopes: opts.scopes,
    readOnly: opts.readOnly,
    allScopes: opts.allScopes,
    // A re-login inherits the narrowing from the grant it replaces. Without
    // this, `login --force` after a `--read-only` login quietly hands back a
    // full-access token.
    previous: previousScope,
    previousPin,
    pinned: configured?.scopes,
  };

  const mode = await resolveMode(entry, opts);
  if (mode.kind === "device") {
    const chosen = chooseScopes(mode.advertised, want);
    if ("error" in chosen) return { ok: false, message: `${entry.name}: ${chosen.error}` };
    if (chosen.note) console.log(`Note: ${chosen.note}`);
    if (mode.announce) console.log(mode.announce);
    const result = await runDeviceFlow({
      server: entry.name,
      url: entry.url,
      scope: chosen.scope,
      info: mode.info,
      port,
      settings: configured,
    });
    if (!result.ok) return result;
    return {
      ok: true,
      authorized: true,
      message:
        `${entry.name}: authorized.` +
        (result.grantedScope ? `\n  ${summarizeScopes(result.grantedScope)}` : ""),
    };
  }
  if (mode.announce) console.log(mode.announce);
  return await authorize(entry, port, want, mode.kind, mode.info);
  }
}

/**
 * What an http server is, as far as logging in goes: `"none"` when it has no
 * OAuth to log in to, `{ unreachable }` when nothing answers at its address,
 * and `"some"` for everything else, which is the normal flow's to handle.
 *
 * Without this the flow carried on with whatever the spec's fallbacks produced.
 * No metadata reads as "no registration endpoint", so the user was told to
 * register an OAuth app for a server that has no authorization server, or for
 * a host that does not exist (a plugin whose address is still its placeholder);
 * and with a client already configured the browser was opened on
 * `<origin>/authorize`, which is a 404. Workspace MCP's legacy mode is the
 * no-OAuth case: it signs in to Google itself and puts nothing in front of the
 * MCP endpoint.
 *
 * `"none"` needs three things to hold, cheapest first. A server that wants a
 * grant answers the first with 401, so an ordinary login pays one extra request.
 *   - it accepts an `initialize` with no credentials,
 *   - discovery finds no authorization-server metadata, and
 *   - the endpoint the pre-metadata spec falls back to, `/authorize` on the
 *     server's origin, does not exist.
 * Anything inconclusive (a timeout) is `"some"`, so the normal flow reports
 * it. So is a server whose config names its authorization server: there is
 * nothing to find out, and what is wrong with that setting is the flow's to say.
 */
export async function probeOAuth(
  entry: Extract<ServerEntry, { transport: "http" }>,
  fetchFn: typeof fetch = fetch,
): Promise<"none" | "some" | { unreachable: string }> {
  if (entry.oauth?.authServerMetadataUrl) return "some";
  const quick = () => AbortSignal.timeout(10_000);
  let hello: Response;
  try {
    hello = await fetchFn(entry.url, {
      method: "POST",
      headers: {
        ...entry.headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "autorouter", version: "0" },
        },
      }),
      signal: quick(),
    });
  } catch (err) {
    // Slow is not the same as absent: only a connection that could not be made
    // at all (no such host, nothing listening, a refused certificate) says so.
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") return "some";
    return { unreachable: describeNetworkError(err) ?? (err instanceof Error ? err.message : String(err)) };
  }
  try {
    const session = hello.headers.get("mcp-session-id");
    await hello.body?.cancel().catch(() => {});
    if (!hello.ok) return "some";
    // The probe opened a session it will never use; hand it back.
    if (session) {
      void fetchFn(entry.url, {
        method: "DELETE",
        headers: { ...entry.headers, "mcp-session-id": session },
        signal: quick(),
      }).then((r) => r.body?.cancel(), () => {});
    }

    const info = await discoverServerInfo(entry.url, entry.oauth, fetchFn);
    if (info.authorizationServerMetadata) return "some";

    const fallback = await fetchFn(new URL("/authorize", entry.url), { redirect: "manual", signal: quick() });
    await fallback.body?.cancel().catch(() => {});
    return fallback.status === 404 ? "none" : "some";
  } catch {
    return "some";
  }
}

/** True when an http server has no OAuth to log in to; see probeOAuth. */
export async function usesNoOAuth(
  entry: Extract<ServerEntry, { transport: "http" }>,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  return (await probeOAuth(entry, fetchFn)) === "none";
}

/**
 * Picks between the three ways of getting a grant.
 *
 * An explicit flag always wins. Otherwise the browser flow is right on a
 * desktop and impossible over SSH, so a headless box is moved off it
 * automatically — silently defaulting to a flow that binds a loopback listener
 * and shells out to xdg-open leaves the user watching a five-minute timeout for
 * a browser that was never going to open. Which of the two headless flows is
 * available depends on the provider, so this asks before choosing.
 */
async function resolveMode(
  entry: Extract<ServerEntry, { transport: "http" }>,
  opts: { device?: boolean; manual?: boolean },
): Promise<
  | { kind: "device"; info?: OAuthServerInfo; advertised: string[]; announce?: string }
  | { kind: "browser" | "manual"; announce?: string; info?: OAuthServerInfo }
> {
  if (opts.manual) return { kind: "manual" };

  // Discovery is needed either way here: --device still has to resolve scopes,
  // or --read-only would fail claiming the server advertises none. Failures are
  // not fatal — the flow that runs next repeats discovery and reports properly.
  if (opts.device) {
    const info = await discoverServerInfo(entry.url, entry.oauth).catch(() => undefined);
    return { kind: "device", info, advertised: advertisedFrom(info, entry.oauth) };
  }
  if (!looksHeadless()) return { kind: "browser" };

  const info = await discoverServerInfo(entry.url, entry.oauth).catch(() => undefined);
  if (info && deviceEndpoint(info.authorizationServerMetadata)) {
    return {
      kind: "device",
      info,
      advertised: advertisedFrom(info, entry.oauth),
      announce:
        `No display detected, so this is using the device flow instead of opening a browser.\n` +
        `  Pass --manual to paste a redirect URL instead, or --port with X11/SSH forwarding to\n` +
        `  use the browser flow anyway.`,
    };
  }
  return {
    kind: "manual",
    // Already discovered to rule out the device flow; authorize() reuses it.
    info,
    announce:
      `No display detected, and ${entry.name} does not offer the device flow — falling back to\n` +
      `  the paste-the-code flow. Open the URL below on any machine with a browser.`,
  };
}

/**
 * Shows what a server offers before committing to a browser flow. The two
 * metadata documents can disagree, so this reports the set the resource will
 * actually accept rather than everything the authorization server fronts.
 */
async function describeScopes(
  entry: Extract<ServerEntry, { transport: "http" }>,
): Promise<LoginResult> {
  const advertised = advertisedFrom(
    await discoverServerInfo(entry.url, entry.oauth).catch(() => undefined),
    entry.oauth,
  );
  const pinned = entry.oauth?.scopes ? parseScopeList(entry.oauth.scopes) : [];
  if (pinned.length) {
    // The pin is what a login will ask for, so it is the list worth showing;
    // what the server advertises is only context for editing it.
    const ro = readOnlyScopes(pinned);
    const others = advertised.filter((s) => !pinned.includes(s));
    return {
      ok: true,
      message:
        `${entry.name} scopes, pinned by oauth.scopes in its config:\n` +
        pinned.map((s) => `  ${ro.includes(s) ? "read " : "write"}  ${s}`).join("\n") +
        (others.length ? `\n\n  Also advertised, not requested: ${others.join(", ")}` : "") +
        `\n\n  A login requests exactly the pinned set; edit oauth.scopes to change it.`,
    };
  }
  if (!advertised.length) {
    return {
      ok: true,
      message:
        `${entry.name} advertises no scopes, so there is nothing to choose — ` +
        `the grant is whatever the provider decides to issue.`,
    };
  }
  const ro = readOnlyScopes(advertised);
  const lines = advertised.map((s) => `  ${ro.includes(s) ? "read " : "write"}  ${s}`);
  return {
    ok: true,
    message:
      `${entry.name} scopes:\n${lines.join("\n")}\n\n` +
      (ro.length && ro.length < advertised.length
        ? `  autorouter login ${entry.name} --read-only        (${ro.length} of ${advertised.length})\n`
        : "") +
      `  autorouter login ${entry.name} --scopes "${(ro.length ? ro : advertised).slice(0, 2).join(",")}"`,
  };
}

/**
 * What this resource accepts, per the precedence in requestableScopes().
 *
 * The resource document wins over the authorization server's when it says
 * anything at all — the server's list spans every API it fronts, and Supabase
 * rejects the authorize request outright when scopes outside the MCP
 * resource's own 13 are included. A configured metadata URL reverses that: it
 * was put there to say what this server's authorization looks like, so its
 * list is the one to use (and Claude Code does the same).
 */
function advertisedFrom(info: OAuthServerInfo | undefined, settings?: OAuthSettings): string[] {
  const fromServer = info?.authorizationServerMetadata?.scopes_supported;
  if (settings?.authServerMetadataUrl && fromServer?.length) return [...new Set(fromServer)];
  return requestableScopes(info?.resourceMetadata?.scopes_supported, fromServer);
}

async function authorize(
  entry: Extract<ServerEntry, { transport: "http" }>,
  port: number,
  want: ScopeRequest,
  mode: "browser" | "manual" = "browser",
  /** Discovery resolveMode already performed, when it did. */
  known?: OAuthServerInfo,
): Promise<LoginResult> {
  // Captured after auth() generates it, and compared against what the browser
  // sends back.
  let pendingState: string | undefined;

  // The code has to be handed back from the HTTP callback to the auth() call,
  // so both sides share one promise rather than polling a variable.
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const { code, failure } = evaluateCallback(url.searchParams, pendingState);
    res.writeHead(failure ? 400 : 200, { "content-type": "text/html" });
    res.end(
      `<html><body style="font:16px system-ui;padding:3rem">` +
        (failure
          ? `<h2>Authorization failed</h2><pre>${escapeHtml(failure)}</pre>`
          : `<h2>Authorized</h2><p>You can close this tab and return to the terminal.</p>`) +
        `</body></html>`,
    );
    if (failure) rejectCode(new Error(failure));
    else resolveCode(code!);
  });

  // The manual flow has nothing to receive: the redirect lands in a browser on
  // some other machine and the user carries the code back by hand. Binding a
  // listener on a headless box would only be one more thing to fail.
  if (mode === "browser") {
    await new Promise<void>((res, rej) => {
      server.once("error", rej);
      server.listen(port, "127.0.0.1", res);
    }).catch((err: NodeJS.ErrnoException) => {
      throw err.code === "EADDRINUSE"
        ? new Error(`Port ${port} is in use. Pass --port to pick another (it must stay the same across logins).`)
        : err;
    });
  }

  // SEP-835 scope selection inside auth() only consults the *resource* metadata
  // and falls back to client metadata. Datadog publishes its one required scope
  // (mcp_all) on the authorization server rather than the resource, so without
  // this the authorize request goes out scopeless and the grant comes back
  // unusable. Discovering up front also surfaces a bad URL as a clear error
  // before a browser window opens.
  let advertised: string[] = [];
  let canRegister = true;
  let discovered: OAuthServerInfo | undefined;
  try {
    const info = known ?? (await discoverServerInfo(entry.url, entry.oauth));
    discovered = info;
    advertised = advertisedFrom(info, entry.oauth);
    canRegister = Boolean(info.authorizationServerMetadata?.registration_endpoint);
  } catch (err) {
    // A metadata URL the user configured is the only source of discovery this
    // server has, so its failure is the answer rather than something auth()
    // could report better.
    if (entry.oauth?.authServerMetadataUrl) {
      server.close();
      return { ok: false, message: `${entry.name}: ${err instanceof Error ? err.message : String(err)}` };
    }
    // Otherwise discovery failures are not fatal here — auth() repeats the
    // discovery and will report the real problem with better context.
  }

  const chosen = chooseScopes(advertised, want);
  if ("error" in chosen) {
    server.close();
    return { ok: false, message: `${entry.name}: ${chosen.error}` };
  }
  const scope = chosen.scope;
  if (chosen.note) console.log(`Note: ${chosen.note}`);
  if (chosen.warn?.length) {
    console.log(
      `Note: ${chosen.warn.join(", ")} ${chosen.warn.length > 1 ? "are" : "is"} not in ` +
        `${entry.name}'s advertised scopes. Requesting anyway — the provider will ` +
        `reject the name if it does not exist.`,
    );
  }

  // Not every provider implements RFC 7591 — GitHub's MCP, for one, expects an
  // OAuth app you created yourself. Say so before opening a browser onto a
  // request that cannot succeed.
  if (!canRegister && !entry.oauth?.clientId && !(await readAuth(entry.name)).clientInformation) {
    server.close();
    return {
      ok: false,
      message:
        `${entry.name} does not support dynamic client registration, so it needs an OAuth ` +
        `app you register yourself.\n` +
        `  Redirect URI to enter: ${`http://localhost:${port}/callback`}\n` +
        `  Then: autorouter login ${entry.name} --client-id <id> [--client-secret <secret>]\n` +
        `  or set "oauth": { "clientId": "<id>" } on the server in its config.`,
    };
  }

  const onRedirect = (url: URL) => {
    if (mode === "manual") {
      console.log(
        `\nOpen this on any machine with a browser and authorize ${entry.name}:\n\n  ${url}\n\n` +
          `The browser will then be redirected to ${`http://localhost:${port}/callback`}, which\n` +
          `will not load — that is expected, nothing is listening there. Copy the full URL out of\n` +
          `the address bar and paste it below.\n`,
      );
      return;
    }
    console.log(`\nOpening your browser to authorize ${entry.name}:\n  ${url}\n`);
    openBrowser(url.toString());
  };
  const provider = new FileTokenStore(entry.name, port, onRedirect, entry.oauth);
  // Hand auth() the discovery done above. Otherwise it runs the whole chain a
  // second time (or refetches the configured metadata URL) before the browser
  // opens; this is the same state it would have saved for itself.
  if (discovered) await provider.saveDiscoveryState(discovered);

  try {
    const first = await auth(provider, { serverUrl: entry.url, scope, fetchFn: serializeRefresh(entry.name, fetch) });
    if (first === "AUTHORIZED") {
      // hasAuth() was false on the way in, so auth() just obtained or refreshed
      // a token that was not on disk before — new reach, and worth indexing.
      return {
        ok: true,
        authorized: true,
        message: `${entry.name}: already authorized (existing grant is still valid).`,
      };
    }

    // auth() returned REDIRECT: the URL has been printed (and, in browser mode,
    // opened). Where the code comes back from is the only difference.
    pendingState = provider.pendingState;
    const code =
      mode === "manual"
        ? await readPastedCode(pendingState)
        : await withTimeout(codePromise, 5 * 60_000, "waiting for the browser callback");
    const result = await auth(provider, { serverUrl: entry.url, authorizationCode: code, scope });
    if (result !== "AUTHORIZED") {
      return { ok: false, message: `${entry.name}: token exchange did not complete (${result}).` };
    }
    if (scope) await writeAuth(entry.name, { requestedScope: scope, pinnedScope: want.pinned });
    const stored = await readAuth(entry.name);
    // Report what the provider actually granted, not what was asked for. They
    // differ more often than not — a provider may drop a scope it does not
    // recognise and issue the rest without saying so.
    const granted = stored.tokens?.scope ?? scope;
    return {
      ok: true,
      authorized: true,
      message: `${entry.name}: authorized.${granted ? `\n  ${summarizeScopes(granted)}` : ""}`,
    };
  } catch (err) {
    return { ok: false, message: `${entry.name}: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    server.close();
  }
}

/**
 * Decides whether a redirect that landed on the loopback listener is ours.
 *
 * RFC 6749 §10.12: the listener is reachable by any page the user has open
 * during the flow, so a code arriving without the state we issued is not ours
 * and must not be exchanged — doing so would bind the router to whichever
 * account the attacker authorized.
 */
export function evaluateCallback(
  params: URLSearchParams,
  expectedState: string | undefined,
): { code?: string; failure: string | null } {
  const returned = params.get("state");
  if (expectedState && returned !== expectedState) {
    return { failure: "state mismatch — this callback did not come from the login you started" };
  }
  const code = params.get("code");
  if (code) return { code, failure: null };
  const error = params.get("error");
  const description = params.get("error_description");
  return {
    failure: description ? `${error ?? "error"}: ${description}` : (error ?? "no code returned"),
  };
}

/**
 * Reads the redirect back from the user and extracts the code.
 *
 * Accepts the whole URL or just the code, because people paste whichever is
 * easier to select. The whole URL is worth preferring: it carries the `state`,
 * which is the only way to tell a code from the login we started apart from one
 * handed over by a page the user was shown along the way (RFC 6749 §10.12). A
 * bare code cannot be checked, so it is accepted on the user's word.
 */
async function readPastedCode(expectedState: string | undefined): Promise<string> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const line = await ask(rl, "Paste the full redirect URL (or just the code): ");
      if (line === null) break;
      const answer = line.trim();
      if (!answer) continue;
      const parsed = parsePastedRedirect(answer, expectedState);
      if ("code" in parsed) return parsed.code;
      console.log(`  ${parsed.error}`);
    }
    throw new Error("no usable authorization code was pasted");
  } finally {
    rl.close();
  }
}

/** Pulls a code out of whatever the user pasted, validating state when present. */
export function parsePastedRedirect(
  input: string,
  expectedState: string | undefined,
): { code: string } | { error: string } {
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    // A bare code. Anything with whitespace or a query separator in it is a
    // mangled paste, not a code, and exchanging it would fail confusingly.
    if (/[\s?&]/.test(trimmed)) return { error: "that does not look like a URL or a code — try again" };
    return { code: trimmed };
  }
  let params: URLSearchParams;
  try {
    params = new URL(trimmed).searchParams;
  } catch {
    return { error: "that URL could not be parsed — paste the whole address bar" };
  }
  const { code, failure } = evaluateCallback(params, expectedState);
  return code ? { code } : { error: failure ?? "no code in that URL" };
}

function openBrowser(url: string): void {
  // `start` is a cmd.exe builtin, not a program, so it cannot be spawned; the
  // URL handler is reachable directly and needs no shell quoting.
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    // Detached and ignored: the browser must outlive this command, and its
    // stdio must not interleave with ours.
    const child = spawn(cmd as string, args as string[], { detached: true, stdio: "ignore" });
    // A missing opener is reported as an `error` event, not a throw, and an
    // unhandled one kills the login that had already printed its URL.
    child.on("error", () => {});
    child.unref();
  } catch {
    // Headless box, or no handler registered. The URL was already printed.
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`timed out ${label}`)), ms);
    }),
  ]);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/**
 * Resolves what to put in the authorize request's `scope` parameter.
 *
 * Explicit --scopes wins over --read-only wins over the scope a previous grant
 * was narrowed to wins over everything advertised. Returning undefined is
 * meaningful: it lets the SDK apply its own SEP-835 selection, which is right
 * when a provider advertises nothing.
 */
export type ScopeRequest = {
  scopes?: string;
  readOnly?: boolean;
  allScopes?: boolean;
  /** What the grant being replaced was narrowed to. */
  previous?: string;
  /** The `oauth.scopes` pin in force when `previous` was chosen. */
  previousPin?: string;
  /** `oauth.scopes` from the server's config. */
  pinned?: string;
};

export function chooseScopes(
  advertised: string[],
  want: ScopeRequest,
): { scope?: string; warn?: string[]; note?: string } | { error: string } {
  // --scopes stays the exact lever and still outranks both of these. But
  // --read-only and --all-scopes are opposites with no defensible precedence,
  // and quietly picking one would hand back a grant of the wrong breadth —
  // the property least likely to be noticed after the fact.
  if (want.readOnly && want.allScopes && !want.scopes) {
    return { error: "--read-only and --all-scopes ask for opposite grants; pick one" };
  }

  if (want.scopes) {
    const requested = parseScopeList(want.scopes);
    if (!requested.length) return { error: "--scopes was empty" };
    // Advertised lists are routinely incomplete — Datadog publishes only
    // `mcp_all` yet issues `mcp_read` and `mcp_write` as distinct grants — so
    // an unlisted name is a warning, not a rejection. The user typed it; the
    // provider is the one that gets to refuse it.
    const unknown = unknownScopes(requested, advertised);
    return { scope: requested.join(" "), ...(unknown.length ? { warn: unknown } : {}) };
  }

  // The narrowing a previous grant carried only binds while the pin it was
  // made under still stands. Edit the pin (or add or remove one) and the next
  // login follows the config, which is the whole point of editing it.
  const inherited = (want.previousPin ?? "") === (want.pinned ?? "") ? want.previous : undefined;

  // A pin replaces the advertised list as the set to choose from: it is the
  // approved subset, and it holds whatever discovery says. The flags still
  // work, but inside it.
  const pinned = want.pinned ? parseScopeList(want.pinned) : [];
  if (pinned.length) {
    // offline_access is what makes the grant refreshable, and a pin written
    // from a list of API scopes rarely includes it. Claude Code adds it on the
    // same condition, so a pin shared between the two behaves the same.
    const refresh = advertised.includes("offline_access") && !pinned.includes("offline_access");
    const withRefresh = (scopes: string[]) => (refresh ? [...scopes, "offline_access"] : scopes).join(" ");
    if (want.allScopes) {
      return {
        scope: withRefresh(pinned),
        note:
          `oauth.scopes pins this server to ${pinned.join(", ")}, so --all-scopes requests ` +
          `those. Add a scope there to widen the grant.`,
      };
    }
    if (want.readOnly) {
      const ro = readOnlyScopes(pinned);
      if (!ro.length) {
        return {
          error:
            `no read-only scopes are in the pinned set (oauth.scopes: ${pinned.join(", ")}).\n` +
            `  Authorize with the pinned scopes, or pick explicitly with --scopes.`,
        };
      }
      return { scope: withRefresh(ro) };
    }
    return { scope: inherited ?? withRefresh(pinned) };
  }

  if (want.allScopes) {
    if (!advertised.length) {
      return { error: "--all-scopes needs the server to advertise its scopes, and this one advertises none" };
    }
    // Deliberately ahead of `previous`: this flag exists to undo a narrowing,
    // so inheriting the old one would defeat the only thing it does.
    return { scope: advertised.join(" ") };
  }

  if (want.readOnly) {
    if (!advertised.length) {
      return { error: "--read-only needs the server to advertise its scopes, and this one advertises none" };
    }
    const ro = readOnlyScopes(advertised);
    if (!ro.length) {
      // Datadog is the live example: one scope, mcp_all, and no read-only
      // subset exists. Silently requesting nothing would hand back a full
      // grant while looking like it had been restricted.
      return {
        error:
          `no read-only scopes are offered (available: ${advertised.join(", ")}).\n` +
          `  Authorize with full access, or pick explicitly with --scopes.`,
      };
    }
    return { scope: ro.join(" ") };
  }

  if (inherited) return { scope: inherited };
  return { scope: advertised.length ? advertised.join(" ") : undefined };
}

/**
 * A one-line account of what a grant covers.
 *
 * Some providers expand a single requested scope into a very long granted list
 * — Datadog's `mcp_all` comes back as ~140 names — so printing them all buries
 * the one fact that matters, which is whether the token can write.
 */
export function summarizeScopes(scope: string, limit = 6): string {
  const all = scope.split(/\s+/).filter(Boolean);
  if (!all.length) return "scope: (none reported)";
  const writes = all.filter((s) => !isReadOnlyScope(s));
  if (all.length <= limit) {
    return `scope: ${all.join(", ")}${writes.length ? "" : "  (read-only)"}`;
  }
  return (
    `scope: ${all.length} granted, ${writes.length} of them write ` +
    `(${writes.slice(0, 3).join(", ") || "none"}${writes.length > 3 ? ", …" : ""})`
  );
}
