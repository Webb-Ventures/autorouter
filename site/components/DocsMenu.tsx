import { DOC_GROUPS } from "@/lib/docs";

/** The documentation's pages by section; `current` is the one being read. */
export function DocsMenu({ current }: { current?: string }) {
  return (
    <>
      {DOC_GROUPS.map((group) => (
        <div key={group.name}>
          <p className="docs-menu-title">{group.name}</p>
          <ul>
            {group.pages.map((doc) => (
              <li key={doc.slug}>
                <a href={`/docs/${doc.slug}`} aria-current={doc.slug === current ? "page" : undefined}>
                  {doc.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
