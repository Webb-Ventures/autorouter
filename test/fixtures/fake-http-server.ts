#!/usr/bin/env bun
/**
 * A downstream MCP server over streamable HTTP, launched by the router itself
 * in the managed-server tests. Each boot appends a line to $BOOT_LOG, which is
 * how a test counts how many times it was really started.
 *
 *   bun fake-http-server.ts <port> [--delay ms] [--die]
 */
import { appendFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const [portArg, ...flags] = process.argv.slice(2);
const delay = flags.includes("--delay") ? Number(flags[flags.indexOf("--delay") + 1]) : 0;

if (process.env.BOOT_LOG) appendFileSync(process.env.BOOT_LOG, `${process.pid}\n`);
if (flags.includes("--die")) {
  console.error("refusing to start: --die");
  process.exit(3);
}
if (delay) await new Promise((r) => setTimeout(r, delay));

function build(): Server {
  const server = new Server({ name: "fake-http", version: "0.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "whoami",
        description: "Report the greeting this process was started with.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({
    content: [{ type: "text", text: `${process.env.GREETING ?? "unset"} from ${process.pid}` }],
  }));
  return server;
}

Bun.serve({
  port: Number(portArg),
  hostname: "127.0.0.1",
  // Stateless: one transport per request, so the test needs no session plumbing.
  async fetch(req) {
    if (new URL(req.url).pathname !== "/mcp") return new Response("not found", { status: 404 });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await build().connect(transport);
    return transport.handleRequest(req);
  },
});
