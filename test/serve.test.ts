import { test, expect, describe } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { tokensOf } from "../src/util/compact.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const FIXTURE = join(import.meta.dir, "fixtures", "fake-mcp-server.ts");

/**
 * These spawn the real binary over a real stdio pipe. An in-process test cannot
 * catch the failure mode this guards against: `serve()` used to resolve as soon
 * as the transport connected, and the CLI's `.then(process.exit)` then killed
 * the process before it could answer `initialize` — the server printed "ready"
 * and died, so it worked in no harness at all.
 */
async function connect(
  clientName: string,
  clientVersion: string,
  overrides: Record<string, unknown> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "autorouter-serve-"));
  const config = join(dir, "autorouter.json");
  await writeFile(
    config,
    JSON.stringify({
      import: [],
      skillPaths: [],
      selector: { mode: "off" },
      servers: { fake: { command: "bun", args: [FIXTURE] } },
      ...overrides,
    }),
  );
  const client = new Client({ name: clientName, version: clientVersion }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: "bun",
    args: ["run", CLI, "serve"],
    env: { ...process.env, AUTOROUTER_CONFIG: config, AUTOROUTER_CACHE_DIR: join(dir, "cache"), AUTOROUTER_HOME: dir },
    stderr: "ignore",
  });
  await client.connect(transport);
  return { client, cleanup: async () => { await client.close(); await rm(dir, { recursive: true, force: true }); } };
}

/** Same, but hands back the config path so a test can assert what was written. */
async function connectWithConfig(clientName: string, clientVersion: string) {
  const dir = await mkdtemp(join(tmpdir(), "autorouter-add-"));
  const configPath = join(dir, "autorouter.json");
  await writeFile(
    configPath,
    JSON.stringify({
      import: [],
      skillPaths: [],
      selector: { mode: "off" },
      allowAddServer: true,
      servers: { fake: { command: "bun", args: [FIXTURE] } },
    }),
  );
  const client = new Client({ name: clientName, version: clientVersion }, { capabilities: {} });
  await client.connect(
    new StdioClientTransport({
      command: "bun",
      args: ["run", CLI, "serve"],
      env: { ...process.env, AUTOROUTER_CONFIG: configPath, AUTOROUTER_CACHE_DIR: join(dir, "cache"), AUTOROUTER_HOME: dir },
      stderr: "ignore",
    }),
  );
  return {
    client,
    configPath,
    cleanup: async () => { await client.close(); await rm(dir, { recursive: true, force: true }); },
  };
}

describe("serve over stdio", () => {
  test("answers initialize and stays alive for later requests", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      expect(client.getServerVersion()?.name).toBe("autorouter");
      // The second round trip is the actual regression check: a server that
      // exits after initialize would fail here, not above.
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("find_capabilities");
      const res: any = await client.callTool({ name: "find_capabilities", arguments: { query: "run a database query" } });
      expect(res.content[0].text).toContain("mcp:fake/run_sql_query");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("advertises the dynamic tools only to clients that honour listChanged", async () => {
    const dynamic = await connect("claude-code", "2.1.240");
    const proxyOnly = await connect("codex-mcp-client", "0.50.0");
    try {
      const a = (await dynamic.client.listTools()).tools.map((t) => t.name);
      const b = (await proxyOnly.client.listTools()).tools.map((t) => t.name);
      expect(a).toContain("activate_capabilities");
      // Codex ignores tools/list_changed, so offering to activate a tool there
      // would advertise something the model could never call.
      expect(b).not.toContain("activate_capabilities");
      expect(b).toContain("call_capability");
    } finally {
      await dynamic.cleanup();
      await proxyOnly.cleanup();
    }
  }, 30_000);

  test("activate_capabilities pins a tool and off: true unpins it", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const names = async () => (await client.listTools()).tools.map((t) => t.name);
      expect(await names()).not.toContain("deactivate_capabilities");
      await client.callTool({ name: "activate_capabilities", arguments: { ids: ["mcp:fake/run_sql_query"] } });
      expect(await names()).toContain("fake__run_sql_query");
      await client.callTool({ name: "activate_capabilities", arguments: { off: true } });
      expect(await names()).not.toContain("fake__run_sql_query");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("add_server is opt-in", async () => {
    const off = await connect("claude-code", "2.1.240");
    const on = await connect("claude-code", "2.1.240", { allowAddServer: true });
    try {
      expect((await off.client.listTools()).tools.map((t) => t.name)).not.toContain("add_server");
      expect((await on.client.listTools()).tools.map((t) => t.name)).toContain("add_server");
    } finally {
      await off.cleanup();
      await on.cleanup();
    }
  }, 30_000);

  /**
   * The fixed part of the surface: this catalog has one server and no skills.
   * It was under 600 until the instructions and find_capabilities' description
   * began saying when to search; the model never used the router without that.
   * The server and skill names come on top and are bounded separately (see
   * "stay within the host's limit" below).
   */
  test("the whole exposed surface stays under 700 tokens", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const { tools } = await client.listTools();
      const approx =
        tools.reduce((n, t) => n + JSON.stringify(t).length, 0) + (client.getInstructions() ?? "").length;
      expect(Math.ceil(approx / 4)).toBeLessThan(700);
    } finally {
      await cleanup();
    }
  }, 30_000);
});

describe("catalog staleness tracks OAuth grants", () => {
  /**
   * The bug this guards: a `serve` process that started before `autorouter
   * login` kept answering from a catalog the server was missing from, so the
   * model was told the tool did not exist. The grant file has to count as a
   * catalog input, or nothing ever triggers the rebuild.
   */
  async function scratch() {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-stale-"));
    const config = join(dir, "autorouter.json");
    await writeFile(
      config,
      JSON.stringify({
        import: [],
        skillPaths: [],
        selector: { mode: "off" },
        // Nothing listens here, so enumeration fails fast and the catalog is
        // the empty one a pre-login process would have built.
        servers: { remote: { url: "http://127.0.0.1:9/mcp" } },
      }),
    );
    process.env.AUTOROUTER_CONFIG = config;
    process.env.AUTOROUTER_HOME = dir;
    process.env.AUTOROUTER_CACHE_DIR = join(dir, "cache");
    return { dir, grant: join(dir, ".autorouter", "oauth", "remote.json") };
  }

  test("a new token invalidates it; discovery writes and refreshes do not", async () => {
    const saved = { ...process.env };
    const { dir, grant } = await scratch();
    try {
      const { buildCatalog, isStale } = await import("../src/catalog/build.ts");
      const { resolveConfig } = await import("../src/config/resolve.ts");
      const resolved = await resolveConfig(dir);
      const catalog = await buildCatalog(resolved);

      expect(Object.keys(catalog.sources)).toContain(`auth:${grant}`);
      expect(catalog.sources[`auth:${grant}`]).toBe("none");
      expect(await isStale(catalog, 3600)).toBe(false);

      // The SDK writes discovery and client registration into this file while
      // *failing* to connect, so mere existence must not read as authorized —
      // that is what made an earlier presence check never fire.
      await mkdir(join(dir, ".autorouter", "oauth"), { recursive: true });
      await writeFile(grant, JSON.stringify({ clientInformation: { client_id: "x" } }));
      expect(await isStale(catalog, 3600)).toBe(false);

      await writeFile(grant, JSON.stringify({ tokens: { access_token: "a" } }));
      expect(await isStale(catalog, 3600)).toBe(true);

      // Rebuilt with the grant in place, a silent token refresh rewrites the
      // file constantly; treating that as a change would re-enumerate every
      // server about once an hour for nothing.
      const withGrant = await buildCatalog(resolved);
      expect(withGrant.sources[`auth:${grant}`]).toBe("granted");
      await writeFile(grant, JSON.stringify({ tokens: { access_token: "b-refreshed" } }));
      expect(await isStale(withGrant, 3600)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
      process.env = saved;
    }
  }, 30_000);
});

describe("use promotes tools to first-class", () => {
  /**
   * The reliability requirement, and where the cost of meeting it is paid.
   *
   * A tool definition in the host's list is permanent context for the session,
   * so it is spent on evidence of need rather than evidence of interest: a
   * search hit only means the model looked at something, a completed call means
   * it used it. So the first call goes through the proxy with the schema the
   * search inlined, and the tool is native from the second call on.
   */
  test("a called tool becomes natively callable on a list_changed client", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "run a database query" },
      });
      expect(res.content[0].text).toContain("mcp:fake/run_sql_query");
      // Searching is not using. Promoting here would spend the budget on the
      // four hits the model is about to ignore.
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(
        "fake__run_sql_query",
      );

      const proxied: any = await client.callTool({
        name: "call_capability",
        arguments: { id: "mcp:fake/run_sql_query", arguments: { sql: "select 1" } },
      });
      expect(proxied.isError).toBeFalsy();

      const promoted = (await client.listTools()).tools.find(
        (t) => t.name === "fake__run_sql_query",
      );
      expect(promoted).toBeDefined();
      // The schema has to be the real one — a promoted tool the host cannot
      // validate arguments against is no better than the proxy.
      expect(Object.keys(promoted!.inputSchema.properties ?? {})).toContain("sql");

      const direct: any = await client.callTool({
        name: "fake__run_sql_query",
        arguments: { sql: "select 1" },
      });
      expect(direct.isError).toBeFalsy();
    } finally {
      await cleanup();
    }
  }, 30_000);

  /**
   * A failed call is as likely to mean the model picked the wrong capability as
   * that it needs this one again — and the context a promotion occupies is
   * permanent either way.
   */
  test("a failed call does not promote", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "call_capability",
        arguments: { id: "mcp:fake/explode", arguments: {} },
      });
      expect(res.isError).toBeTruthy();
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("fake__explode");
    } finally {
      await cleanup();
    }
  }, 30_000);

  /**
   * Deferring promotion is only affordable if the search result carries enough
   * to make that first call. It has to, on every client — not just the ones
   * that cannot promote at all.
   */
  test("a list_changed client still gets inline schemas from search", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "run a database query" },
      });
      const text = res.content[0].text as string;
      expect(text).toContain("arguments:");
      expect(text).toContain('"sql"');
    } finally {
      await cleanup();
    }
  }, 30_000);

  /**
   * "off" is the setting for anyone who would rather every downstream call show
   * up as call_capability than carry any tool definitions at all. It has to
   * withdraw the activate/deactivate pair too, or the model is holding two tool
   * definitions for something the server will refuse to do.
   */
  test("activation: off never promotes and withdraws the activate tools", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240", { activation: "off" });
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain("activate_capabilities");

      const res: any = await client.callTool({
        name: "call_capability",
        arguments: { id: "mcp:fake/run_sql_query", arguments: { sql: "select 1" } },
      });
      expect(res.isError).toBeFalsy();
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(
        "fake__run_sql_query",
      );
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("a proxy-only client gets inline schemas instead", async () => {
    const { client, cleanup } = await connect("codex-mcp-client", "0.50.0");
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "run a database query" },
      });
      const text = res.content[0].text as string;
      // Codex ignores list_changed, so the tool can never appear in its list.
      // The schema must therefore travel in the search result itself, or the
      // model is left guessing argument names off a truncated description.
      expect(text).toContain("arguments:");
      expect(text).toContain('"sql"');
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("fake__run_sql_query");
    } finally {
      await cleanup();
    }
  }, 30_000);

  /**
   * The failure this guards against is the router quietly becoming the thing it
   * replaced. Capping the promoted list by *count* looks like a bound and is
   * not one: tool definitions differ by an order of magnitude in size, so N
   * tools is anywhere from a few hundred to tens of thousands of tokens
   * depending only on which ones the model searched for.
   */
  test("the promoted tool list stays inside its token budget", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      // bloated_report first and list_backups last: the tool promoted by the
      // call in flight is never evicted, so the order is what proves eviction
      // ran rather than the corpus simply fitting.
      for (const [id, args] of [
        ["mcp:fake/bloated_report", {}],
        ["mcp:fake/run_sql_query", { sql: "select 1" }],
        ["mcp:fake/render_bar_chart", { labels: [], values: [] }],
        ["mcp:fake/restart_container", { name: "api" }],
        ["mcp:fake/list_backups", {}],
      ] as const) {
        await client.callTool({ name: "call_capability", arguments: { id, arguments: args } });
      }

      const tools = (await client.listTools()).tools;
      const promoted = tools.filter((t) => t.name.startsWith("fake__"));
      const cost = promoted.reduce((sum, t) => sum + tokensOf(t), 0);
      expect(promoted.length).toBeGreaterThan(0);
      // The 400-property fixture alone busts the budget, so passing means
      // eviction actually ran rather than the corpus being too small.
      expect(promoted.map((t) => t.name)).not.toContain("fake__bloated_report");
      expect(cost).toBeLessThanOrEqual(3000);
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("a promoted tool keeps every property the host validates against", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      await client.callTool({
        name: "call_capability",
        arguments: { id: "mcp:fake/bloated_report", arguments: {} },
      });
      const tool = (await client.listTools()).tools.find((t) => t.name === "fake__bloated_report");
      expect(tool).toBeDefined();
      // Compaction may shorten prose; dropping a property would turn a valid
      // call into a rejected one.
      expect(Object.keys(tool!.inputSchema.properties ?? {}).length).toBe(400);
    } finally {
      await cleanup();
    }
  }, 30_000);
});

describe("slash commands via MCP prompts", () => {
  /**
   * A plugin adopted into the router loses its commands/*.md to the native
   * loader — Claude Code only reads those off disk. Republishing them as MCP
   * prompts is what keeps /mcp__autorouter__<name> working, so adoption is not
   * a silent downgrade.
   */
  async function withCommand(overrides: Record<string, unknown> = {}) {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-prompt-"));
    const skills = join(dir, "skills", "deploy-check");
    await mkdir(skills, { recursive: true });
    await writeFile(
      join(skills, "SKILL.md"),
      "---\nname: deploy-check\ndescription: Verify a deploy is healthy\nargument-hint: [service]\n---\n\nCheck the health of $1, then summarise.\n",
    );
    const config = join(dir, "autorouter.json");
    await writeFile(
      config,
      JSON.stringify({
        import: [],
        skillPaths: [join(dir, "skills")],
        selector: { mode: "off" },
        servers: { fake: { command: "bun", args: [FIXTURE] } },
        ...overrides,
      }),
    );
    const client = new Client({ name: "claude-code", version: "2.1.240" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: ["run", CLI, "serve"],
        env: { ...process.env, AUTOROUTER_CONFIG: config, AUTOROUTER_CACHE_DIR: join(dir, "cache"), AUTOROUTER_HOME: dir },
        stderr: "ignore",
      }),
    );
    return { client, cleanup: async () => { await client.close(); await rm(dir, { recursive: true, force: true }); } };
  }

  /**
   * Skills are off the prompt list by default because it is permanent context
   * and they are the bulk of it — a single plugin shipping 141 of them costs
   * ~11.5k tokens on every turn. They stay searchable, and a local skill keeps
   * its native /name, so what "commands" drops is the alias, not the skill.
   */
  test("skills are not published as prompts by default, but stay searchable", async () => {
    const { client, cleanup } = await withCommand();
    try {
      expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(["find"]);
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "verify a deploy is healthy" },
      });
      expect(res.content[0].text).toContain("skill:deploy-check");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("publishes skills as prompts and substitutes arguments under promptMode: all", async () => {
    const { client, cleanup } = await withCommand({ promptMode: "all" });
    try {
      const { prompts } = await client.listPrompts();
      const names = prompts.map((p) => p.name);
      expect(names).toContain("deploy-check");
      expect(names).toContain("find");

      const got = await client.getPrompt({ name: "deploy-check", arguments: { arguments: "api" } });
      const text = (got.messages[0]!.content as any).text as string;
      // $1 has to expand the way the native command loader expands it, or a body
      // written for Claude Code reads as a literal "$1" here.
      expect(text).toContain("Check the health of api");
      expect(text).not.toContain("$1");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("does not publish tools as prompts", async () => {
    const { client, cleanup } = await withCommand();
    try {
      const names = (await client.listPrompts()).prompts.map((p) => p.name);
      // A prompt returns text, never a tool result. A slash command for
      // run_sql_query would look callable and do nothing.
      expect(names.some((n) => n.includes("run_sql_query"))).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("the find prompt is a working search entry point", async () => {
    const { client, cleanup } = await withCommand();
    try {
      const got = await client.getPrompt({ name: "find", arguments: { query: "run a database query" } });
      expect((got.messages[0]!.content as any).text).toContain("mcp:fake/run_sql_query");
    } finally {
      await cleanup();
    }
  }, 30_000);
});

describe("adding a server from inside a session", () => {
  /**
   * A stdio entry is a command this machine will run on every launch from here
   * on. Letting one tool call write that is the same mistake as letting one tool
   * call run a shell command — so the first call reports and writes nothing.
   */
  test("add_server refuses to write without confirm", async () => {
    const { client, cleanup, configPath } = await connectWithConfig("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "add_server",
        arguments: { name: "second", command: "bun", args: [FIXTURE] },
      });
      const text = res.content[0].text as string;
      expect(text).toContain("Confirmation required");
      // The resolved command has to be in the message, not just the name — the
      // whole point is that the user sees what will run.
      expect(text).toContain(FIXTURE);

      const written = JSON.parse(await readFile(configPath, "utf8"));
      expect(written.servers.second).toBeUndefined();
    } finally {
      await cleanup();
    }
  }, 30_000);

  /**
   * Changing a server is gated like registering one: the first call shows what
   * would change (by field name, never by value) and what would then run.
   */
  test("add_server with update: true changes an entry only after confirm, keeping the rest of it", async () => {
    const { client, cleanup, configPath } = await connectWithConfig("claude-code", "2.1.240");
    try {
      const args = { name: "fake", update: true, env: { TOKEN: "s3cret-value" } };
      const asked: any = await client.callTool({ name: "add_server", arguments: args });
      const text = asked.content[0].text as string;
      expect(text).toContain('Confirmation required before changing "fake"');
      expect(text).toContain("Changes: env.TOKEN");
      expect(text).toContain(FIXTURE);
      expect(text).not.toContain("s3cret-value");
      expect(JSON.parse(await readFile(configPath, "utf8")).servers.fake.env).toBeUndefined();

      const done: any = await client.callTool({ name: "add_server", arguments: { ...args, confirm: true } });
      expect(done.isError).toBeFalsy();
      expect(done.content[0].text).not.toContain("s3cret-value");
      expect(JSON.parse(await readFile(configPath, "utf8")).servers.fake).toEqual({
        command: "bun",
        args: [FIXTURE],
        env: { TOKEN: "s3cret-value" },
      });

      const missing: any = await client.callTool({
        name: "add_server",
        arguments: { name: "nobody", update: true, url: "https://x.example/mcp", confirm: true },
      });
      expect(missing.isError).toBe(true);
      expect(missing.content[0].text).toContain('No server named "nobody"');
    } finally {
      await cleanup();
    }
  }, 60_000);

  test("add_server registers and the new tools are immediately findable", async () => {
    const { client, cleanup, configPath } = await connectWithConfig("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "add_server",
        arguments: { name: "second", command: "bun", args: [FIXTURE, "--second"], confirm: true },
      });
      expect(res.isError).toBeFalsy();

      const written = JSON.parse(await readFile(configPath, "utf8"));
      expect(written.servers.second).toEqual({ command: "bun", args: [FIXTURE, "--second"] });

      const found: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "restart a container", server: "second" },
      });
      expect(found.content[0].text).toContain("mcp:second/restart_container");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("add_server rejects an entry that would launch the router again", async () => {
    const { client, cleanup } = await connectWithConfig("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "add_server",
        arguments: { name: "loop", command: "npx", args: ["autorouter", "serve"], confirm: true },
      });
      expect(res.isError).toBeTruthy();
      expect(res.content[0].text).toContain("recurse");
    } finally {
      await cleanup();
    }
  }, 30_000);
});

describe("auto-adopt inside a running server", () => {
  /**
   * The whole point of the flow: `claude mcp add foo` is still the front door,
   * and the router closes it behind you. A running serve process notices the
   * harness config changed, moves the entry into its own config, and the server
   * is searchable — without the user ever running `autorouter adopt`.
   */
  test("a server added to the harness is moved behind the router", async () => {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-auto-"));
    const configPath = join(dir, "autorouter.json");
    const claudeConfig = join(dir, ".claude.json");
    await writeFile(configPath, JSON.stringify({ import: ["claude"], skillPaths: [], selector: { mode: "off" } }));
    await writeFile(claudeConfig, JSON.stringify({ mcpServers: {} }));

    const client = new Client({ name: "claude-code", version: "2.1.240" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: ["run", CLI, "serve"],
        env: { ...process.env, AUTOROUTER_CONFIG: configPath, AUTOROUTER_CACHE_DIR: join(dir, "cache"), AUTOROUTER_HOME: dir },
        stderr: "ignore",
      }),
    );

    try {
      // What `claude mcp add` does, with nothing else involved.
      await writeFile(
        claudeConfig,
        JSON.stringify({ mcpServers: { late: { command: "bun", args: [FIXTURE] } } }),
      );

      // Two searches: the first observes the config change and triggers the
      // move, the second sees the rebuilt catalog.
      await client.callTool({ name: "find_capabilities", arguments: { query: "anything" } });
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "run a database query" },
      });
      expect(res.content[0].text).toContain("mcp:late/run_sql_query");

      const harness = JSON.parse(await readFile(claudeConfig, "utf8"));
      expect(harness.mcpServers).toEqual({});
      const router = JSON.parse(await readFile(configPath, "utf8"));
      expect(router.servers.late).toEqual({ command: "bun", args: [FIXTURE] });
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);
});

describe("servers added while a session is running", () => {
  /** A serve process over a scratch dir the test keeps writing to. */
  async function session(dir: string, clientName: string, env: Record<string, string> = {}) {
    const client = new Client({ name: clientName, version: "2.1.240" }, { capabilities: {} });
    let listChanged = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      listChanged++;
    });
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: ["run", CLI, "serve"],
        env: {
          ...process.env,
          AUTOROUTER_CONFIG: join(dir, "autorouter.json"),
          AUTOROUTER_CACHE_DIR: join(dir, "cache"),
          AUTOROUTER_HOME: dir,
          ...env,
        },
        stderr: "ignore",
      }),
    );
    return { client, listChanged: () => listChanged };
  }

  const fake = (log: string) => ({ command: "bun", args: [FIXTURE], env: { FAKE_MCP_LAUNCH_LOG: log } });
  const config = (dir: string, servers: Record<string, unknown>) =>
    writeFile(
      join(dir, "autorouter.json"),
      JSON.stringify({ import: [], skillPaths: [], selector: { mode: "off" }, servers }),
    );
  const lines = async (path: string) => (await readFile(path, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  async function until(what: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (await what()) return true;
    return false;
  }

  /**
   * Nothing here searches before the server is expected to be there. That is
   * the case the watch exists for: `autorouter add` in a terminal, or an agent
   * in another session, while this one sits idle.
   */
  test("an idle session picks one up and tells the host its tools changed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-watch-"));
    await config(dir, { fake: fake(join(dir, "fake.log")) });
    const { client, listChanged } = await session(dir, "claude-code", { AUTOROUTER_WATCH_SEC: "0.2" });
    try {
      const find = async () =>
        (await client.listTools()).tools.find((t) => t.name === "find_capabilities")!.description!;
      expect(await find()).not.toContain("late");
      const before = listChanged();

      await config(dir, { fake: fake(join(dir, "fake.log")), late: fake(join(dir, "late.log")) });
      expect(await until(() => listChanged() > before)).toBe(true);
      // The name is how the model learns the server exists at all.
      expect(await find()).toContain("late");
      // The others were not launched again to learn that.
      expect(await lines(join(dir, "fake.log"))).toBe(1);

      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "list database backups", server: "late" },
      });
      expect(res.content[0].text).toContain("[autorouter] late was added: ");
      expect(res.content[0].text).toContain("mcp:late/list_backups");
      // Said once.
      const again: any = await client.callTool({ name: "find_capabilities", arguments: { query: "list database backups" } });
      expect(again.content[0].text).not.toContain("was added");
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  test("a host that never re-lists its tools still gets it on the next call, by id", async () => {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-miss-"));
    await config(dir, { fake: fake(join(dir, "fake.log")) });
    // Codex ignores tools/list_changed; with the watch off, nothing but this
    // call can notice the edit.
    const { client } = await session(dir, "codex-mcp-client", { AUTOROUTER_WATCH_SEC: "0" });
    try {
      await config(dir, { fake: fake(join(dir, "fake.log")), late: fake(join(dir, "late.log")) });
      const res: any = await client.callTool({
        name: "call_capability",
        arguments: { id: "mcp:late/list_backups", arguments: {} },
      });
      expect(res.isError).toBeFalsy();
      expect(JSON.stringify(res.content)).not.toContain("No capability with id");
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  test("a server that was added but cannot start is reported, not silently absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-broken-"));
    await config(dir, { fake: fake(join(dir, "fake.log")) });
    const { client } = await session(dir, "codex-mcp-client", { AUTOROUTER_WATCH_SEC: "0" });
    try {
      await config(dir, {
        fake: fake(join(dir, "fake.log")),
        broken: { command: "autorouter-no-such-binary" },
      });
      const res: any = await client.callTool({ name: "find_capabilities", arguments: { query: "list database backups" } });
      expect(res.content[0].text).toContain("[autorouter] broken was added but could not be indexed");
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  test("reindex: true asks every server again, here and in the other sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-reindex-"));
    const log = join(dir, "fake.log");
    await config(dir, { fake: fake(log) });
    const a = await session(dir, "codex-mcp-client", { AUTOROUTER_WATCH_SEC: "0" });
    const b = await session(dir, "claude-code", { AUTOROUTER_WATCH_SEC: "0.2" });
    try {
      // Both are up and settled; the second may have started from the first's cache.
      await a.client.callTool({ name: "find_capabilities", arguments: { query: "anything" } });
      await b.client.callTool({ name: "find_capabilities", arguments: { query: "anything" } });
      const before = await lines(log);

      const res: any = await a.client.callTool({
        name: "find_capabilities",
        arguments: { query: "list database backups", reindex: true },
      });
      expect(res.content[0].text).toContain("[autorouter] Reindexed: ");
      expect(res.content[0].text).toContain("mcp:fake/list_backups");
      // No file of b's moved; the request alone reaches it.
      expect(await until(async () => (await lines(log)) >= before + 2)).toBe(true);

      // A model that sets the flag on every search does not reconnect each time.
      const settled = await lines(log);
      const again: any = await a.client.callTool({ name: "find_capabilities", arguments: { query: "", reindex: true } });
      expect(again.content[0].text).toContain("not repeated");
      await Bun.sleep(600);
      expect(await lines(log)).toBe(settled);
    } finally {
      await a.client.close();
      await b.client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("large results", () => {
  /** Like connect(), but leaves the scratch dir in place until the test is done with it. */
  async function open(clientName: string, overrides: Record<string, unknown> = {}) {
    const dir = await mkdtemp(join(tmpdir(), "autorouter-spill-serve-"));
    const config = join(dir, "autorouter.json");
    await writeFile(
      config,
      JSON.stringify({
        import: [],
        skillPaths: [],
        selector: { mode: "off" },
        servers: { fake: { command: "bun", args: [FIXTURE] } },
        ...overrides,
      }),
    );
    const client = new Client({ name: clientName, version: "2.1.240" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: ["run", CLI, "serve"],
        env: { ...process.env, AUTOROUTER_CONFIG: config, AUTOROUTER_CACHE_DIR: join(dir, "cache"), AUTOROUTER_HOME: dir },
        stderr: "ignore",
      }),
    );
    return { client, dir, done: async () => rm(dir, { recursive: true, force: true }) };
  }

  const call = (client: Client, id: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name: "call_capability", arguments: { id, arguments: args } }) as Promise<any>;

  test("a 2,000-row result comes back as a card pointing at a private JSONL file", async () => {
    const { client, dir, done } = await open("claude-code");
    try {
      const res = await call(client, "mcp:fake/export_rows");
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toBe("[fake/export_rows]");
      const card = res.content[1].text as string;
      expect(card).toContain("2,000 rows, one JSON object per line");
      // The card is the whole point: a few hundred tokens instead of ~60k.
      expect(tokensOf(res)).toBeLessThan(1000);
      const path = /file:\s+(\S+)/.exec(card)![1]!;
      expect(path.startsWith(join(dir, "cache", "results"))).toBe(true);
      expect((await readFile(path, "utf8")).trimEnd().split("\n")).toHaveLength(2000);
      expect((await stat(path)).mode & 0o777).toBe(0o600);

      // The session's results go when the client hangs up.
      await client.close();
      await Bun.sleep(500);
      await expect(stat(path)).rejects.toThrow();
    } finally {
      await done();
    }
  }, 30_000);

  test("structuredContent is dropped when the result is saved, and images pass through", async () => {
    const { client, done } = await open("claude-code");
    try {
      const structured = await call(client, "mcp:fake/structured_rows");
      expect(structured.structuredContent).toBeUndefined();
      expect(structured.content[1].text).toContain("from .data");

      const mixed = await call(client, "mcp:fake/rows_and_image");
      expect(mixed.content.some((c: any) => c.type === "image")).toBe(true);
      expect(mixed.content.some((c: any) => c.type === "text" && c.text.includes("2,000 rows"))).toBe(true);
    } finally {
      await client.close();
      await done();
    }
  }, 30_000);

  test("a Supabase-wrapped result keeps its untrusted-data warning", async () => {
    const { client, done } = await open("claude-code");
    try {
      const res = await call(client, "mcp:fake/wrapped_rows");
      const card = res.content[1].text as string;
      expect(card).toContain("2,000 rows");
      expect(card).toContain("Untrusted data:");
    } finally {
      await client.close();
      await done();
    }
  }, 30_000);

  test("a client with no file tools pages through call_capability instead", async () => {
    const { client, dir, done } = await open("claude-ai");
    try {
      const first = await call(client, "mcp:fake/export_rows");
      const text = first.content[1].text as string;
      expect(text).toContain("too large to inline");
      const handle = /result:([0-9a-f]{8})/.exec(text)![1]!;
      const offset = Number(/offset: (\d+)/.exec(text)![1]);
      const next = await call(client, `result:${handle}`, { offset });
      expect(next.isError).toBeFalsy();
      expect(next.content[0].text).toContain("Showing characters");
      // Nothing is written in page mode.
      await expect(stat(join(dir, "cache", "results"))).rejects.toThrow();
    } finally {
      await client.close();
      await done();
    }
  }, 30_000);

  test("resultsMode: off inlines everything", async () => {
    const { client, done } = await open("claude-code", { resultsMode: "off" });
    try {
      const res = await call(client, "mcp:fake/export_rows", { count: 200 });
      expect(JSON.parse(res.content[1].text)).toHaveLength(200);
    } finally {
      await client.close();
      await done();
    }
  }, 30_000);
});

describe("find_capabilities auto", () => {
  test("runs a clear top hit whose arguments fit, in the same request", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "restart a container", arguments: { name: "api" }, auto: true },
      });
      expect(res.content[0].text).toContain("auto-ran mcp:fake/restart_container");
      expect(JSON.stringify(res.content)).toContain('called restart_container with {\\"name\\":\\"api\\"}');
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("arguments that do not fit fall back to a normal search, with the reason", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "restart a container", arguments: { name: 7 }, auto: true },
      });
      const text = res.content[0].text as string;
      expect(text).toContain("auto: not run");
      expect(text).toContain('"name" should be string');
      expect(text).toContain("mcp:fake/restart_container");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("never bypasses a confirm gate", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240", {
      confirm: ["mcp:fake/restart_container"],
    });
    try {
      const res: any = await client.callTool({
        name: "find_capabilities",
        arguments: { query: "restart a container", arguments: { name: "api" }, auto: true },
      });
      const text = res.content[0].text as string;
      expect(text).toContain("auto: not run");
      expect(text).toContain("requires confirmation");
      expect(text).not.toContain("called restart_container");
    } finally {
      await cleanup();
    }
  }, 30_000);
});

describe("instructions", () => {
  test("describe the activation mode actually in force", async () => {
    const lazy = await connect("claude-code", "2.1.240");
    const off = await connect("claude-code", "2.1.240", { activation: "off" });
    try {
      const a = lazy.client.getInstructions() ?? "";
      expect(a).toContain("first successful call");
      expect(a).not.toContain("more than once");
      expect(off.client.getInstructions() ?? "").not.toContain("joins your tool list");
    } finally {
      await lazy.cleanup();
      await off.cleanup();
    }
  }, 30_000);

  /**
   * "Search before deciding something can't be done" never fired: the model
   * had no way to know a given service or skill was behind the router, so it
   * worked around it. The names are what connect a request to a search.
   */
  test("name what is behind the router and say when to search", async () => {
    const { client, cleanup } = await connect("claude-code", "2.1.240");
    try {
      const text = client.getInstructions() ?? "";
      expect(text).toContain("Call find_capabilities first");
      expect(text).toContain("servers or plugins: fake");
      expect(text).toContain("before telling the user something can't be done");
      // Hosts truncate long server instructions (Claude Code at about 2,000 characters).
      expect(text.length).toBeLessThan(2048);
      const { tools } = await client.listTools();
      expect(tools.find((t) => t.name === "find_capabilities")!.description).toContain("Servers: fake.");
    } finally {
      await cleanup();
    }
  }, 30_000);

  test("stay within the host's limit however large the catalog is", async () => {
    const { instructionsFor } = await import("../src/server/index.ts");
    const { inventoryOf, clipNames } = await import("../src/router.ts");
    const caps: any[] = [];
    for (let i = 0; i < 300; i++) {
      caps.push({ id: `mcp:server-number-${i}/t`, kind: "tool", name: "t", server: `server-number-${i}` });
      caps.push({ id: `skill:s${i}-skill`, kind: "skill", name: `s${i}-skill` });
    }
    const inventory = inventoryOf(caps);
    expect(inventory.servers).toMatch(/^server-number-0, .* \+\d+ more$/);
    expect(inventory.skills).toMatch(/^s0-skill, .* \+\d+ more$/);
    // A family of skills is one entry, so it cannot crowd out the rest, and a
    // plugin's "plugin:server" is listed under the plugin's name once.
    const folded = inventoryOf([
      ...["cf-a", "cf-b", "cf-c", "docx"].map((name) => ({ id: `skill:${name}`, kind: "skill", name })),
      { id: "mcp:dd/t", kind: "tool", name: "t", server: "dd" },
      { id: "mcp:dd:mcp/t", kind: "tool", name: "t", server: "dd:mcp" },
    ] as any[]);
    expect(folded).toEqual({ servers: "dd", skills: "cf*, docx" });
    expect(instructionsFor("lazy", inventory).length).toBeLessThan(2048);
    // Nothing to name: no empty bullets, and the catch-all still stands.
    const bare = instructionsFor("off");
    expect(bare).not.toContain("servers or plugins");
    expect(bare).toContain("touches any outside system");
    expect(clipNames(["a", "a", "b"], 100)).toBe("a, b");
    // One name is always kept, even past the budget.
    expect(clipNames(["a-very-long-name", "b"], 4)).toBe("a-very-long-name +1 more");
  });
});
