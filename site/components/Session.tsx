import * as logos from "@/lib/logos";
import { Logo } from "./Logo";

// The README's example: a search for deployment errors, its three ranked results, and
// the call to the one that fits.
const HITS = [
  { id: "mcp:deployments/get_logs", kind: "tool", picked: true },
  { id: "mcp:monitoring/search_events", kind: "tool", picked: false },
  { id: "skill:incident-triage", kind: "skill", picked: false },
];

// The router's own tools (note 2 in lib/content.ts names them).
const TOOLS = ["find_capabilities", "describe_capability", "call_capability", "activate_capabilities"];

// What a setup might hold: vendors' MCP servers, shown with their marks.
const SOURCES = [
  { name: "linear", logo: logos.linear },
  { name: "github", logo: logos.github },
  { name: "supabase", logo: logos.supabase },
  { name: "stripe", logo: logos.stripe },
  { name: "sentry", logo: logos.sentry },
  { name: "notion", logo: logos.notion },
  { name: "figma", logo: logos.figma },
  { name: "playwright", logo: logos.playwright },
];

/**
 * The hero's picture: what an agent does with the router, written as the session it is.
 * On the left it searches and calls one tool; on the right is what that leaves in the
 * prompt, and what stays behind the router until it is asked for. Rendered finished;
 * where motion is allowed, globals.css plays it in once.
 */
export function Session() {
  return (
    <figure className="session" aria-labelledby="session-title">
      <figcaption className="session-bar">
        <span className="session-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span id="session-title">Example: your agent looks for a tool</span>
      </figcaption>

      <div className="session-body">
        <div className="session-search">
          <p className="session-call">
            <code>find_capabilities</code>
          </p>
          <p className="session-query">
            <span>“inspect recent deployment errors”</span>
          </p>
          <ol className="session-hits" aria-label="Ranked results">
            {HITS.map((hit) => (
              <li key={hit.id} className={hit.picked ? "picked" : undefined}>
                <code>{hit.id}</code>
                <span className="kind">{hit.kind}</span>
              </li>
            ))}
          </ol>
          <p className="session-call session-then">
            <code>call_capability</code> → <code>get_logs</code> <span className="args">{"{ lines: 50 }"}</span>
          </p>
        </div>

        <div className="session-context">
          <p className="session-label">In the prompt</p>
          <ul className="session-tools">
            {TOOLS.map((tool) => (
              <li key={tool}>
                <code>{tool}</code>
              </li>
            ))}
            <li className="promoted">
              <code>get_logs</code>
              <span>added after its first use</span>
            </li>
          </ul>

          <p className="session-label">Behind the router, until asked for</p>
          <ul className="session-sources">
            {SOURCES.map((source) => (
              <li key={source.name}>
                <Logo path={source.logo} />
                {source.name}
              </li>
            ))}
            <li className="more">your own servers and skills</li>
          </ul>
        </div>
      </div>
    </figure>
  );
}
