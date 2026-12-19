import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { Masthead } from "@/components/Masthead";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      <Masthead />
      <main className="lost">
        <h1>No page at this address.</h1>
        <p className="lede">
          <a href="/">Go to the home page</a>, read the <a href="/docs">documentation</a>, or see the{" "}
          <a href="/blog">blog</a>.
        </p>
      </main>
      <Footer />
    </>
  );
}
