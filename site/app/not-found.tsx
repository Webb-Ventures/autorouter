import type { Metadata } from "next";
import { SITE } from "@/lib/site";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="lost">
      <h1>No page at this address.</h1>
      <p className="lede">
        <a href="/">Go to autorouter.dev</a>, read the <a href="/blog">blog</a>, or open the{" "}
        <a href={`${SITE.repo}#readme`}>docs on GitHub</a>.
      </p>
    </main>
  );
}
