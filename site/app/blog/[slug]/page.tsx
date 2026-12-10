import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Footer } from "@/components/Footer";
import { InstallCommand } from "@/components/InstallCommand";
import { JsonLd } from "@/components/JsonLd";
import { Masthead } from "@/components/Masthead";
import { BLOG, POSTS, longDate } from "@/lib/blog";
import { OG_IMAGE, SITE } from "@/lib/site";

type Props = { params: Promise<{ slug: string }> };

// One page per file in content/blog, and no others.
export const dynamicParams = false;
export const generateStaticParams = () => POSTS.map((post) => ({ slug: post.slug }));

const find = (slug: string) => POSTS.find((post) => post.slug === slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = find((await params).slug);
  if (!post) return {};
  const url = `/blog/${post.slug}`;
  return {
    title: post.title,
    description: post.description,
    keywords: post.keywords,
    alternates: { canonical: url, types: { "application/rss+xml": "/blog/rss.xml" } },
    openGraph: {
      type: "article",
      siteName: SITE.name,
      url,
      title: post.title,
      description: post.description,
      publishedTime: post.date,
      modifiedTime: post.updated,
      authors: [SITE.publisher.name],
      images: [OG_IMAGE],
    },
    twitter: { card: "summary_large_image", title: post.title, description: post.description, images: [OG_IMAGE.url] },
  };
}

export default async function PostPage({ params }: Props) {
  const post = find((await params).slug);
  if (!post) notFound();
  const url = `${SITE.url}/blog/${post.slug}`;
  const at = POSTS.indexOf(post);
  // POSTS is newest first, so the one after it in the list is the one written before it.
  const [newer, older] = [POSTS[at - 1], POSTS[at + 1]];

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BlogPosting",
        "@id": `${url}#post`,
        mainEntityOfPage: url,
        url,
        headline: post.title,
        description: post.description,
        datePublished: post.date,
        dateModified: post.updated,
        inLanguage: "en",
        keywords: post.keywords.join(", "),
        image: `${SITE.url}${OG_IMAGE.url}`,
        author: { "@type": "Organization", name: SITE.publisher.name, url: SITE.publisher.url },
        publisher: { "@type": "Organization", name: SITE.publisher.name, url: SITE.publisher.url },
        isPartOf: { "@id": `${SITE.url}/blog#blog` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: SITE.name, item: `${SITE.url}/` },
          { "@type": "ListItem", position: 2, name: BLOG.title, item: `${SITE.url}/blog` },
          { "@type": "ListItem", position: 3, name: post.title, item: url },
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
      <Masthead current="/blog" />
      <main id="main" className="blog">
        <article className="post">
          <header>
            <p className="post-meta">
              <a href="/blog">Blog</a>
              <time dateTime={post.date}>{longDate(post.date)}</time>
              <span>{post.minutes} min read</span>
            </p>
            <h1>{post.title}</h1>
            <p className="lede">{post.description}</p>
          </header>
          {/* Markdown from content/blog, rendered at build time (lib/blog.ts). */}
          <div className="prose" dangerouslySetInnerHTML={{ __html: post.html }} />
        </article>

        <aside className="post-next" aria-label="Try autorouter">
          <h2>Try it on your own setup</h2>
          <p>Install the router, adopt what you have, and run <code>autorouter doctor</code> to see the difference.</p>
          <InstallCommand command={SITE.install} />
          <div className="cta-row">
            <a className="btn btn-primary" href="/#get-started">
              Get started
            </a>
            <a className="btn btn-ghost" href={`${SITE.repo}#readme`}>
              Read the docs
            </a>
          </div>
        </aside>

        {(newer || older) && (
          <nav className="post-nav" aria-label="More posts">
            {older && (
              <a href={`/blog/${older.slug}`}>
                <span>Previous post</span>
                {older.title}
              </a>
            )}
            {newer && (
              <a className="newer" href={`/blog/${newer.slug}`}>
                <span>Next post</span>
                {newer.title}
              </a>
            )}
          </nav>
        )}
      </main>
      <Footer />
    </>
  );
}
