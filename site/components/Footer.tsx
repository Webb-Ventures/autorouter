import { NAV, NOTES } from "@/lib/content";
import { SITE } from "@/lib/site";
import { Mark } from "./Masthead";
import { Rich } from "./Rich";

const COLUMNS = [
  { title: "Product", links: [...NAV.filter((item) => item.href.startsWith("/#")), { href: "/#get-started", label: "Get started" }] },
  {
    title: "Resources",
    links: [
      { href: `${SITE.repo}#readme`, label: "Documentation" },
      { href: "/blog", label: "Blog" },
      { href: `${SITE.repo}/blob/main/CHANGELOG.md`, label: "Changelog" },
      { href: SITE.npm, label: "npm package" },
    ],
  },
  {
    title: "Project",
    links: [
      { href: SITE.repo, label: "GitHub" },
      { href: `${SITE.repo}/issues`, label: "Issues" },
      { href: `${SITE.repo}/blob/main/SECURITY.md`, label: "Security" },
      { href: `${SITE.repo}/blob/main/LICENSE`, label: "Licence" },
      ...(SITE.donate.url ? [{ href: SITE.donate.url, label: "Donate" }] : []),
    ],
  },
];

/** `notes`: the home page's caveats, which only it cites. */
export function Footer({ notes = false }: { notes?: boolean }) {
  return (
    <footer className="footer">
      <div className="footer-top">
        <div className="footer-brand">
          <a className="wordmark" href="/" aria-label="autorouter home">
            <Mark />
            <span>autorouter</span>
          </a>
          <p>One tool instead of every tool. An open-source MCP router for coding agents.</p>
        </div>
        {COLUMNS.map((column) => (
          <nav key={column.title} aria-label={column.title}>
            <h2>{column.title}</h2>
            <ul>
              {column.links.map((link) => (
                <li key={link.href}>
                  <a href={link.href} rel={link.href === SITE.donate.url ? "noopener" : undefined}>
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      {/* The caveats the page's superscripts point at. Each links back to where it is cited. */}
      {notes && (
        <section className="footnotes" aria-labelledby="notes-title">
          <h2 id="notes-title">Notes</h2>
          <ol>
            {NOTES.map((note, i) => (
              <li key={i} id={`note-${i + 1}`}>
                <Rich text={note} />{" "}
                <a href={`#note-ref-${i + 1}`} aria-label={`Back to where note ${i + 1} is cited`}>
                  Back to text
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}
      <p className="footer-legal">
        © {new Date().getFullYear()} {SITE.publisher.name}. Released under the MIT licence. Other product names and
        logos belong to their owners.
      </p>
    </footer>
  );
}
