import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { InstallCommand } from "@/components/InstallCommand";
import { JsonLd } from "@/components/JsonLd";
import { Masthead } from "@/components/Masthead";
import { DOCS, DOCS_HOME, DOC_GROUPS } from "@/lib/docs";
import { OG_IMAGE, SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: DOCS_HOME.title,
  description: DOCS_HOME.description,
  alternates: { canonical: "/docs" },
  openGraph: { type: "website", siteName: SITE.name, url: "/docs", title: `${SITE.name} documentation`, description: DOCS_HOME.description, images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: `${SITE.name} documentation`, description: DOCS_HOME.description, images: [OG_IMAGE.url] },
};

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "CollectionPage",
      "@id": `${SITE.url}/docs#docs`,
      url: `${SITE.url}/docs`,
      name: `${SITE.name} documentation`,
      description: DOCS_HOME.description,
      inLanguage: "en",
      hasPart: DOCS.map((doc) => ({ "@type": "TechArticle", headline: doc.title, url: `${SITE.url}/docs/${doc.slug}` })),
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE.name, item: `${SITE.url}/` },
        { "@type": "ListItem", position: 2, name: DOCS_HOME.title, item: `${SITE.url}/docs` },
      ],
    },
  ],
};

export default function Docs() {
  return (
    <>
      <JsonLd data={structuredData} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead current="/docs" />
      <main id="main" className="blog docs-home">
        <header>
          <h1>Documentation</h1>
          <p className="lede">{DOCS_HOME.description}</p>
          <InstallCommand command={SITE.install} />
        </header>
        {DOC_GROUPS.map((group) => (
          <section className="doc-group" key={group.name} aria-labelledby={`docs-${group.name.toLowerCase()}`}>
            <h2 id={`docs-${group.name.toLowerCase()}`}>{group.name}</h2>
            <ul>
              {group.pages.map((doc) => (
                <li key={doc.slug}>
                  <h3>
                    <a href={`/docs/${doc.slug}`}>{doc.title}</a>
                  </h3>
                  <p>{doc.description}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
      <Footer />
    </>
  );
}
