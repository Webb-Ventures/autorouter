import { ImageResponse } from "next/og";
import { SITE } from "@/lib/site";

// The image shown when the page is shared. Drawn once, at build time, as out/og.png.
export const dynamic = "force-static";

const { paper, ink, accent, rule, muted, night } = SITE.colors;

// The search the home page shows, at a size that still reads in a feed.
const HITS = ["mcp:deployments/get_logs", "mcp:monitoring/search_events", "skill:incident-triage"];

export function GET() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          background: paper,
          color: ink,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 32, fontWeight: 600 }}>
          <div style={{ display: "flex", flexWrap: "wrap", width: 40, gap: 4 }}>
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} style={{ width: 10, height: 10, background: i === 4 ? accent : rule }} />
            ))}
          </div>
          {SITE.name}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: 68, lineHeight: 1.05, letterSpacing: -2, maxWidth: 1000 }}>{SITE.headline}</div>
          <div style={{ fontSize: 28, lineHeight: 1.35, color: muted, maxWidth: 960 }}>
            An open-source MCP router for Claude Code, Codex, Cursor, VS Code and Antigravity.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: "24px 28px",
            borderRadius: 14,
            background: night,
            color: "#e9e9e4",
            fontSize: 24,
          }}
        >
          <div style={{ display: "flex", color: "#9a9ca3" }}>find_capabilities “inspect recent deployment errors”</div>
          <div style={{ display: "flex", gap: 40 }}>
            {HITS.map((hit, i) => (
              <div key={hit} style={{ display: "flex", color: i === 0 ? accent : "#e9e9e4" }}>
                {hit}
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
