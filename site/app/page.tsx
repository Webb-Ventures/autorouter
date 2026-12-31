import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { InstallCommand } from "@/components/InstallCommand";
import { JsonLd } from "@/components/JsonLd";
import { Logo } from "@/components/Logo";
import { Masthead } from "@/components/Masthead";
import { Meter } from "@/components/Meter";
import { NoteRef } from "@/components/NoteRef";
import { Quickstart } from "@/components/Quickstart";
import { Rich } from "@/components/Rich";
import { Session } from "@/components/Session";
import { CLIENTS, FAQ, plain } from "@/lib/content";
import * as logos from "@/lib/logos";
import { TOKENS, formatTokens } from "@/lib/meter";
import { SITE } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/" } };

// What search engines read about the page beyond its text: who publishes it, what the
// software is, and the questions it answers. Only facts the page itself states; no
// ratings or reviews.
const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": `${SITE.url}/#publisher`, name: SITE.publisher.name, url: SITE.publisher.url },
    {
      "@type": "WebSite",
      "@id": `${SITE.url}/#website`,
      url: `${SITE.url}/`,
      name: SITE.name,
      description: SITE.description,
      inLanguage: "en",
      publisher: { "@id": `${SITE.url}/#publisher` },
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE.url}/#software`,
      name: SITE.name,
      alternateName: "autorouter-mcp",
      description: SITE.description,
      url: `${SITE.url}/`,
      image: `${SITE.url}/og.png`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS, Linux, Windows",
      downloadUrl: SITE.npm,
      installUrl: SITE.npm,
      license: "https://opensource.org/license/mit",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      sameAs: [SITE.repo, SITE.npm],
      author: { "@id": `${SITE.url}/#publisher` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE.url}/#faq`,
      mainEntity: FAQ.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: plain(item.a) },
      })),
    },
  ],
};

// Why a long tool list costs more than it looks. Every figure is the README's.
const COSTS = [
  {
    title: "You pay on every turn.",
    body: "Five servers and a handful of skills is often 20 to 30 thousand tokens, whether or not the task touches them.",
  },
  {
    title: "More tools, worse picks.",
    body: "A longer list gives the model more wrong choices, and the tool it needs is harder to find.",
  },
  {
    title: "Skills and plugins add up too.",
    body: "Each skill adds its description. An enabled plugin loads its skills, commands and servers just by being installed.",
  },
];

// What the router does beyond keeping the list short. `note` points at its caveat.
const FEATURES = [
  {
    title: "Full schemas in every result",
    body: "A search result carries the tool's whole description and input schema, so the model never guesses an argument name.",
  },
  {
    title: "No second API key",
    body: "Search runs on a local index. The shortlist is reranked by the cheapest model in the agent you are already signed in to.",
    note: 3,
  },
  {
    title: "Tools you use become real tools",
    body: "After its first successful call, a tool joins your tool list under its own name, and the router is out of the path.",
  },
  {
    title: "One sign-in for OAuth servers",
    body: "`autorouter login` runs its own sign-in, so a remote server works in every client. Add `--read-only` to ask for read scopes only.",
  },
  {
    title: "Knows which repo you are in",
    body: "A repo's `.mcp.json` servers and `.claude/skills` are searchable inside that repo, and never show up in another one.",
  },
  {
    title: "Large results go to a file",
    body: "A result over 3,000 tokens is saved to disk. The model gets its fields, a sample and how to query it, instead of the whole thing.",
  },
  {
    title: "Measure what it saves",
    body: "`autorouter doctor` reports what your setup costs with and without the router, per client. `autorouter audit` shows what filled each Claude Code session.",
    note: 1,
    // Note 1 is first cited in the section above.
    repeat: true,
  },
  {
    title: "Works from a shell too",
    body: "Agents with a terminal and no MCP support use the same search: `autorouter search`, `autorouter describe` and `autorouter call`.",
  },
];

// Why it is safe to point at a working setup.
const SAFEGUARDS = [
  {
    title: "Preview first",
    body: "`--dry-run` shows every change `adopt` would make, and writes nothing.",
  },
  {
    title: "Backed up before every write",
    body: "Each config file is copied verbatim to `~/.autorouter/adopted/` before it changes.",
  },
  {
    title: "Undo in one command",
    body: "`autorouter restore` puts every file back, byte for byte.",
  },
  {
    title: "Stays on your machine",
    body: "A local process your client starts. No account and no hosted service. OAuth tokens are kept in `~/.autorouter/oauth`, readable only by you.",
  },
  {
    title: "Your rules for risky tools",
    body: "List a tool under `confirm` and its first call waits for a second, explicit one. List it under `exclude` and it is never offered.",
  },
];

const STEPS = [
  {
    title: "The model searches",
    body: "It describes the job in plain words and gets back a few ranked matches.",
    code: (
      <>
        <span className="fn">find_capabilities</span>
        {'({ query:\n  "inspect recent deployment errors"\n})'}
      </>
    ),
  },
  {
    title: "It reads the real schema",
    body: "The full description and input schema, so every argument is named and typed before the call.",
    code: (
      <>
        <span className="fn">describe_capability</span>
        {'({\n  id: "mcp:deployments/get_logs"\n})'}
      </>
    ),
  },
  {
    title: "It calls the tool",
    body: "The router starts the server that owns the tool, only now, and runs it. Where the client supports it, the tool then joins your tool list.",
    note: 4,
    code: (
      <>
        <span className="fn">call_capability</span>
        {'({\n  id: "mcp:deployments/get_logs",\n  arguments: { lines: 50 }\n})'}
      </>
    ),
  },
];

export default function Home() {
  return (
    <>
      <JsonLd data={structuredData} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead />

      <main id="main">
        <section className="hero">
          <div className="hero-copy">
            {/* Two sentences, each starting its own line where there is room. */}
            <h1>
              {SITE.headline
                .split(/(?<=\.) /)
                .map((sentence, i) => (
                  <span key={i}>
                    {i > 0 && " "}
                    {sentence}
                  </span>
                ))}
            </h1>
          </div>
          <div className="hero-lede">
            <p className="lede">
              autorouter is an open-source MCP router for Claude Code, Codex, Cursor, VS Code and Antigravity. It keeps
              four tools in your agent&rsquo;s prompt
              <NoteRef n={2} first /> and finds the server, skill or plugin a task needs when the agent asks for it.
            </p>
          </div>
          <div className="hero-action">
            <InstallCommand command={SITE.install} />
            <div className="cta-row">
              <a className="btn btn-primary" href="#get-started">
                Get started
              </a>
              <a className="btn btn-ghost" href={SITE.repo}>
                <Logo path={logos.github} />
                View source
              </a>
            </div>
            <ul className="assurances">
              <li>MIT licence</li>
              <li>Runs on your machine</li>
              <li>No account needed</li>
            </ul>
          </div>
          <div className="hero-visual">
            <Session />
          </div>
          <div className="clients">
            <p>Sets itself up in</p>
            <ul>
              {CLIENTS.map((client) => (
                <li key={client.id}>
                  <Logo path={client.logo} />
                  {client.label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="why" className="section cost">
          <div className="cost-text reveal">
            <h2>Tool definitions fill the prompt before the task starts</h2>
            <p className="section-lede">
              Each MCP server sends its tool names, descriptions and schemas with every request. On one example setup
              that is {formatTokens(TOKENS.all)} tokens. Behind the router it is {formatTokens(TOKENS.routed)}.
              <NoteRef n={1} first />
            </p>
            <ul className="costs">
              {COSTS.map((item) => (
                <li key={item.title}>
                  <strong>{item.title}</strong> {item.body}
                </li>
              ))}
            </ul>
          </div>
          <div className="cost-figure reveal">
            <Meter />
          </div>
        </section>

        <section id="how" className="section how">
          <header className="section-head reveal">
            <h2>How a call works</h2>
            <p className="section-lede">
              Three steps the first time a tool is needed. After that it is in your tool list, and the router steps
              aside.
            </p>
          </header>
          <ol className="steps">
            {STEPS.map((step) => (
              <li key={step.title} className="reveal">
                <h3>{step.title}</h3>
                <p>
                  {step.body}
                  {step.note && <NoteRef n={step.note} first />}
                </p>
                <pre>
                  <code>{step.code}</code>
                </pre>
              </li>
            ))}
          </ol>
        </section>

        <section id="features" className="section features">
          <header className="section-head reveal">
            <h2>Everything your agent can reach, behind one search</h2>
            <p className="section-lede">
              autorouter indexes the tools, prompts and resources of every MCP server you have, plus your skills and
              plugin commands.
            </p>
          </header>
          <ul className="feature-list">
            {FEATURES.map((feature) => (
              <li key={feature.title} className="reveal">
                <h3>{feature.title}</h3>
                <p>
                  <Rich text={feature.body} />
                  {feature.note && <NoteRef n={feature.note} first={!feature.repeat} />}
                </p>
              </li>
            ))}
          </ul>
        </section>

        <section id="safety" className="section safety">
          <div className="safety-text reveal">
            <h2>Safe to try on the setup you have</h2>
            <p className="section-lede">
              Adopting moves your servers out of each client&rsquo;s config and into the router&rsquo;s. You can see the
              change first and take it back at any time.
            </p>
            <dl className="safeguards">
              {SAFEGUARDS.map((item) => (
                <div key={item.title}>
                  <dt>{item.title}</dt>
                  <dd>
                    <Rich text={item.body} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="safety-figure reveal">
            <pre className="night">
              <code>
                <span className="dim"># See what would change. Nothing is written.</span>
                {"\nautorouter adopt --target claude --dry-run\n\n"}
                <span className="dim"># Move servers, skills and plugins behind the router.</span>
                {"\n"}
                <span className="dim"># Every file is backed up first.</span>
                {"\nautorouter adopt --target claude\n\n"}
                <span className="dim"># Put everything back, byte for byte.</span>
                {"\nautorouter restore --target claude"}
              </code>
            </pre>
            <p className="fine">
              The code is on <a href={SITE.repo}>GitHub</a> under the MIT licence. Security reports go to the{" "}
              <a href={`${SITE.repo}/blob/main/SECURITY.md`}>security policy</a>.
            </p>
          </div>
        </section>

        <section id="get-started" className="section start">
          <header className="section-head reveal">
            <h2>Set up in three commands</h2>
            <p className="section-lede">
              A one-time move of what you already have. Servers you add later go behind the router on their own.
            </p>
          </header>
          <div className="start-figure reveal">
            <Quickstart />
            <ul className="checks">
              <li>Needs Node 18 or later</li>
              <li>
                <code>--dry-run</code> previews the move
              </li>
              <li>
                <code>autorouter restore</code> undoes it
              </li>
              <li>
                Then <code>autorouter doctor</code> shows what you saved
              </li>
            </ul>
            <p className="fine">
              Step by step, with every client: <a href="/docs/getting-started">the getting started guide</a>.
            </p>
          </div>
        </section>

        <section id="compatibility" className="section compat">
          <header className="section-head reveal">
            <h2>Works with the agents you already use</h2>
            <p className="section-lede">
              Your existing server configs are imported from each client you have installed.
            </p>
          </header>
          <div className="compat-grid reveal">
            <div>
              <h3>Set up with one command</h3>
              <p>
                <code>init</code> and <code>adopt</code> write the config for you.
              </p>
              <ul className="names">
                {CLIENTS.map((client) => (
                  <li key={client.id}>
                    <Logo path={client.logo} />
                    {client.label}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3>Used tools join the tool list</h3>
              <p>Promoted tools are called under their real names.</p>
              <ul className="names">
                <li>
                  <Logo path={logos.claude} />
                  Claude Code 2.1.232 or later
                </li>
                <li>
                  <Logo path={logos.copilot} />
                  GitHub Copilot
                </li>
                <li>
                  <Logo path={logos.opencode} />
                  opencode
                </li>
              </ul>
            </div>
            <div>
              <h3>Any other MCP client</h3>
              <p>Search, describe and call work over standard MCP.</p>
              <ul className="names">
                <li>
                  <Logo path={logos.gemini} />
                  Gemini CLI
                </li>
                <li>
                  <Logo path={logos.claude} />
                  Claude Desktop
                </li>
                <li>
                  <Logo path={logos.vercel} />
                  Vercel AI SDK
                </li>
              </ul>
            </div>
          </div>
        </section>

        <section id="pricing" className="section pricing">
          <header className="pricing-head reveal">
            <h2>Free and open source</h2>
            <p className="section-lede">
              The router runs on your machine and costs nothing. A hosted version for teams is planned.
            </p>
          </header>
          <div className="plans">
            <article className="plan featured reveal">
              <h3>Local</h3>
              <p className="price">
                <strong>$0</strong>
              </p>
              <p>Everything on this page, MIT licensed.</p>
              <ul className="checks">
                <li>Unlimited servers, skills and plugins</li>
                <li>Claude Code, Codex, Cursor, VS Code and Antigravity</li>
                <li>
                  <code>doctor</code> and <code>audit</code> reports
                </li>
                <li>Its own OAuth sign-in for remote servers</li>
                <li>No account</li>
              </ul>
              <a className="btn btn-primary" href="#get-started">
                Get started
              </a>
            </article>
            <article className="plan reveal">
              <h3>Cloud</h3>
              <p className="price">
                <strong>Planned</strong>
              </p>
              <p>One hosted address for clients that cannot run a local process.</p>
              <ul className="checks">
                <li>A remote MCP address for web, mobile and CI agents</li>
                <li>Sign in to each server once, on every device</li>
                <li>A shared catalog for your team</li>
                <li>Access policy and an audit log</li>
              </ul>
              <a className="btn btn-ghost" href={SITE.repo}>
                <Logo path={logos.github} />
                Follow on GitHub
              </a>
            </article>
          </div>
          {SITE.donate.url && (
            <div className="support reveal">
              <p>
                autorouter is free. Donations pay for the time to build it. Stripe handles the payment, and you choose
                the amount.
              </p>
              <a className="btn btn-ghost" href={SITE.donate.url} rel="noopener">
                Donate
              </a>
            </div>
          )}
        </section>

        <section id="faq" className="section faq">
          <div className="faq-head reveal">
            <h2>Questions</h2>
            <p>
              Anything else is in the <a href="/docs">documentation</a>, or ask in{" "}
              <a href={`${SITE.repo}/issues`}>GitHub issues</a>.
            </p>
          </div>
          <div className="faq-list">
            {FAQ.map((item) => (
              <details key={item.q} className="reveal">
                <summary>
                  <h3>{item.q}</h3>
                </summary>
                <p>
                  <Rich text={item.a} />
                </p>
              </details>
            ))}
          </div>
        </section>

        <section className="closing reveal">
          <h2>Try it on the setup you already have</h2>
          <p>Install it, preview the move with <code>--dry-run</code>, and see the difference in one report.</p>
          <InstallCommand command={SITE.install} />
          <div className="cta-row">
            <a className="btn btn-primary" href="#get-started">
              Get started
            </a>
            <a className="btn btn-ghost" href="/docs">
              Read the docs
            </a>
          </div>
        </section>
      </main>

      <Footer notes />
    </>
  );
}
