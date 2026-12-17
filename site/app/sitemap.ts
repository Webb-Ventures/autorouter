import type { MetadataRoute } from "next";
import { POSTS } from "@/lib/blog";
import { DOCS } from "@/lib/docs";
import { SITE } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const newest = POSTS.map((post) => post.updated).sort().pop();
  return [
    { url: `${SITE.url}/`, lastModified: new Date(), changeFrequency: "monthly", priority: 1 },
    { url: `${SITE.url}/docs`, changeFrequency: "monthly", priority: 0.9 },
    // A doc carries no date of its own, so none is claimed for it.
    ...DOCS.map((doc) => ({ url: `${SITE.url}/docs/${doc.slug}`, changeFrequency: "monthly" as const, priority: 0.8 })),
    { url: `${SITE.url}/blog`, lastModified: newest ?? new Date(), changeFrequency: "weekly", priority: 0.7 },
    ...POSTS.map((post) => ({
      url: `${SITE.url}/blog/${post.slug}`,
      lastModified: post.updated,
      changeFrequency: "yearly" as const,
      priority: 0.6,
    })),
  ];
}
