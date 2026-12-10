import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { PageMotion } from "@/components/PageMotion";
import { SITE } from "@/lib/site";
import "./globals.css";

// Both faces are variable fonts under the SIL Open Font Licence (public/fonts/*.LICENSE.txt).
const sans = localFont({
  src: "./fonts/bricolage-grotesque.woff2",
  variable: "--font-sans",
  weight: "200 800",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "75% 100%" }],
  fallback: ["Helvetica Neue", "Arial", "sans-serif"],
});

const mono = localFont({
  src: "./fonts/martian-mono.woff2",
  variable: "--font-mono",
  weight: "100 800",
  display: "swap",
  preload: false, // only the install command uses it above the fold
  fallback: ["ui-monospace", "SF Mono", "Menlo", "Consolas", "monospace"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: SITE.title, template: `%s | ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  authors: [SITE.publisher],
  creator: SITE.publisher.name,
  publisher: SITE.publisher.name,
  category: "technology",
  keywords: [
    "MCP",
    "Model Context Protocol",
    "MCP server",
    "MCP router",
    "tool search",
    "context window",
    "Claude Code",
    "Codex",
    "Cursor",
    "VS Code",
    "Antigravity",
  ],
  openGraph: {
    type: "website",
    siteName: SITE.name,
    title: SITE.title,
    description: SITE.description,
    url: "/",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: `${SITE.name}: ${SITE.headline}` }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE.title,
    description: SITE.description,
    images: ["/og.png"],
  },
  // Written out rather than left to app/icon.*: both files are in public/, under names
  // that never change. The .ico is what browsers ask for by name; those that can use the SVG.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 },
  },
};

export const viewport: Viewport = {
  themeColor: SITE.colors.paper,
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // boot.js adds classes to <html> before React hydrates, hence suppressHydrationWarning.
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* Blocking on purpose: it must run before first paint. See public/boot.js. */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/boot.js" />
      </head>
      <body>
        {children}
        <PageMotion />
      </body>
    </html>
  );
}
