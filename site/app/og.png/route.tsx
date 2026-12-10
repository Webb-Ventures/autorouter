import { ImageResponse } from "next/og";
import { SITE } from "@/lib/site";

// The image shown when the page is shared. Drawn once, at build time, as out/og.png.
export const dynamic = "force-static";

const { paper, ink, peach, rule, muted } = SITE.colors;
const COLS = 30;
const ROWS = 2;
const KEPT = 3;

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
          padding: 72,
          background: paper,
          color: ink,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 34 }}>
          <div style={{ display: "flex", flexWrap: "wrap", width: 46, gap: 5 }}>
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} style={{ width: 12, height: 12, background: i === 4 ? peach : rule }} />
            ))}
          </div>
          {SITE.name}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 92, lineHeight: 1, letterSpacing: -3 }}>{SITE.headline}</div>
          <div style={{ fontSize: 32, lineHeight: 1.35, color: muted, maxWidth: 940 }}>
            An MCP server that keeps a handful of tools in context and puts everything else behind a search.
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {Array.from({ length: COLS * ROWS }, (_, i) => (
            <div
              key={i}
              style={{
                width: 29,
                height: 29,
                borderRadius: 3,
                background: i < KEPT ? peach : "transparent",
                border: i < KEPT ? "none" : `2px solid ${rule}`,
              }}
            />
          ))}
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
