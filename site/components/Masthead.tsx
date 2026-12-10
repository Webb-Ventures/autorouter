import { NAV } from "@/lib/content";
import * as logos from "@/lib/logos";
import { SITE } from "@/lib/site";
import { Logo } from "./Logo";

/** The mark: nine squares, one kept. The centre square is the fifth child; globals.css counts on that. */
export function Mark() {
  const at = [0, 7.5, 15];
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      {at.flatMap((y) =>
        at.map((x) => (
          <rect key={`${x}-${y}`} className={x === 7.5 && y === 7.5 ? "on" : undefined} x={x} y={y} width="5" height="5" />
        )),
      )}
    </svg>
  );
}

/** `current` names the page being read, when it is one the nav links to. */
export function Masthead({ current }: { current?: "/docs" | "/blog" }) {
  return (
    <header className="masthead">
      <a className="wordmark" href="/" aria-label="autorouter home">
        <Mark />
        <span className="wordmark-name">autorouter</span>
      </a>
      <nav aria-label="Sections">
        {NAV.map((item) => (
          <a key={item.href} href={item.href} aria-current={item.href === current ? "page" : undefined}>
            {item.label}
          </a>
        ))}
      </nav>
      <div className="masthead-actions">
        {SITE.donate.url && (
          <a className="quiet" href={SITE.donate.url} rel="noopener">
            Donate
          </a>
        )}
        <a className="quiet" href={SITE.repo}>
          <Logo path={logos.github} />
          GitHub
        </a>
        <a className="btn btn-primary btn-small" href="/#get-started">
          Get started
        </a>
      </div>
    </header>
  );
}
