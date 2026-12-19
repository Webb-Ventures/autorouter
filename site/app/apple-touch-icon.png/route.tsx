import { ImageResponse } from "next/og";
import { SITE } from "@/lib/site";

// The home-screen icon: the mark on its stage colour. Drawn once, at build time.
export const dynamic = "force-static";

export function GET() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: SITE.colors.night }}>
        <div style={{ display: "flex", flexWrap: "wrap", width: 116, gap: 10 }}>
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} style={{ width: 32, height: 32, background: i === 4 ? SITE.colors.accent : "#454850" }} />
          ))}
        </div>
      </div>
    ),
    { width: 180, height: 180 },
  );
}
