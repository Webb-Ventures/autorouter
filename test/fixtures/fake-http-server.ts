#!/usr/bin/env -S node --import tsx
/**
 * A downstream MCP server over streamable HTTP, launched by the router itself
 * in the managed-server tests. Each boot appends a line to $BOOT_LOG, which is
 * how a test counts how many times it was really started.
 *
 *   node --import tsx fake-http-server.ts <port> [--delay ms] [--die]
 */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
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

createServer(async (req, res) => {
  if (new URL(req.url ?? "/", "http://127.0.0.1").pathname !== "/mcp") {
    res.writeHead(404).end("not found");
    return;
  }
  // Stateless: one transport per request, so the test needs no session plumbing.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await build().connect(transport);
  await transport.handleRequest(req, res);
}).listen(Number(portArg), "127.0.0.1");
