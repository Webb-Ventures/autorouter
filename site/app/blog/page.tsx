import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { JsonLd } from "@/components/JsonLd";
import { Masthead } from "@/components/Masthead";
import { BLOG, POSTS, longDate } from "@/lib/blog";
import { OG_IMAGE, SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: BLOG.title,
  description: BLOG.description,
  alternates: { canonical: "/blog", types: { "application/rss+xml": "/blog/rss.xml" } },
  openGraph: { type: "website", siteName: SITE.name, url: "/blog", title: `${SITE.name} blog`, description: BLOG.description, images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: `${SITE.name} blog`, description: BLOG.description, images: [OG_IMAGE.url] },
};

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Blog",
      "@id": `${SITE.url}/blog#blog`,
      url: `${SITE.url}/blog`,
      name: `${SITE.name} blog`,
      description: BLOG.description,
      inLanguage: "en",
      publisher: { "@type": "Organization", name: SITE.publisher.name, url: SITE.publisher.url },
      blogPost: POSTS.map((post) => ({
        "@type": "BlogPosting",
        headline: post.title,
        url: `${SITE.url}/blog/${post.slug}`,
        datePublished: post.date,
        dateModified: post.updated,
      })),
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE.name, item: `${SITE.url}/` },
        { "@type": "ListItem", position: 2, name: BLOG.title, item: `${SITE.url}/blog` },
      ],
    },
  ],
};

export default function Blog() {
  return (
    <>
      <JsonLd data={structuredData} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead current="/blog" />
      <main id="main" className="blog">
        <header className="blog-head">
          <h1>Blog</h1>
          <p className="lede">{BLOG.description}</p>
        </header>
        <ol className="posts">
          {POSTS.map((post) => (
            <li key={post.slug}>
              <article>
                <time dateTime={post.date}>{longDate(post.date)}</time>
                <h2>
                  <a href={`/blog/${post.slug}`}>{post.title}</a>
                </h2>
                <p>{post.description}</p>
              </article>
            </li>
          ))}
        </ol>
      </main>
      <Footer />
    </>
  );
}
