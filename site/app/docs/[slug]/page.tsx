import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsMenu } from "@/components/DocsMenu";
import { Footer } from "@/components/Footer";
import { JsonLd } from "@/components/JsonLd";
import { Masthead } from "@/components/Masthead";
import { DOCS, DOCS_HOME } from "@/lib/docs";
import { OG_IMAGE, SITE } from "@/lib/site";

type Props = { params: Promise<{ slug: string }> };

// One page per file in content/docs, and no others.
export const dynamicParams = false;
export const generateStaticParams = () => DOCS.map((doc) => ({ slug: doc.slug }));

const find = (slug: string) => DOCS.find((doc) => doc.slug === slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const doc = find((await params).slug);
  if (!doc) return {};
  const url = `/docs/${doc.slug}`;
  return {
    title: doc.title,
    description: doc.description,
    alternates: { canonical: url },
    openGraph: { type: "article", siteName: SITE.name, url, title: doc.title, description: doc.description, images: [OG_IMAGE] },
    twitter: { card: "summary_large_image", title: doc.title, description: doc.description, images: [OG_IMAGE.url] },
  };
}

export default async function DocPage({ params }: Props) {
  const doc = find((await params).slug);
  if (!doc) notFound();
  const url = `${SITE.url}/docs/${doc.slug}`;
  const at = DOCS.indexOf(doc);
  const [before, after] = [DOCS[at - 1], DOCS[at + 1]];

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${url}#page`,
        mainEntityOfPage: url,
        url,
        headline: doc.title,
        description: doc.description,
        inLanguage: "en",
        articleSection: doc.section,
        image: `${SITE.url}${OG_IMAGE.url}`,
        author: { "@type": "Organization", name: SITE.publisher.name, url: SITE.publisher.url },
        publisher: { "@type": "Organization", name: SITE.publisher.name, url: SITE.publisher.url },
        isPartOf: { "@id": `${SITE.url}/docs#docs` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: SITE.name, item: `${SITE.url}/` },
          { "@type": "ListItem", position: 2, name: DOCS_HOME.title, item: `${SITE.url}/docs` },
          { "@type": "ListItem", position: 3, name: doc.title, item: url },
        ],
      },
    ],
  };

  return (
    <>
      <JsonLd data={structuredData} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead current="/docs" />
      <div className="docs">
        {/* The same menu twice: beside the page where there is room, folded above it where
            there is not. Only one of the two is ever displayed. */}
        <details className="docs-drawer">
          <summary>All documentation</summary>
          <nav aria-label="Documentation">
            <DocsMenu current={doc.slug} />
          </nav>
        </details>
        <nav className="docs-side" aria-label="Documentation">
          <DocsMenu current={doc.slug} />
        </nav>

        <main id="main" className="doc">
          <article>
            <header>
              <p className="post-meta">
                <a href="/docs">Docs</a>
                <span>{doc.section}</span>
                <span>{doc.minutes} min read</span>
              </p>
              <h1>{doc.title}</h1>
              <p className="lede">{doc.description}</p>
            </header>
            {/* Markdown from content/docs, rendered at build time (lib/docs.ts). */}
            <div className="prose" dangerouslySetInnerHTML={{ __html: doc.html }} />
          </article>
          <p className="doc-foot">
            Something wrong or missing? <a href={`${SITE.repo}/blob/main/site/content/docs/${doc.slug}.md`}>Edit this page on GitHub</a> or{" "}
            <a href={`${SITE.repo}/issues`}>open an issue</a>.
          </p>
          {(before || after) && (
            <nav className="post-nav" aria-label="More documentation">
              {before && (
                <a href={`/docs/${before.slug}`}>
                  <span>Previous</span>
                  {before.label}
                </a>
              )}
              {after && (
                <a className="newer" href={`/docs/${after.slug}`}>
                  <span>Next</span>
                  {after.label}
                </a>
              )}
            </nav>
          )}
        </main>

        {doc.sections.length > 1 && (
          <nav className="doc-toc" aria-label="On this page">
            <p className="docs-menu-title">On this page</p>
            <ul>
              {doc.sections.map((section) => (
                <li key={section.id}>
                  <a href={`#${section.id}`}>{section.title}</a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      <Footer />
    </>
  );
}
