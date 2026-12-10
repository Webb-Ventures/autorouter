import type { Metadata } from "next";
import { Fragment } from "react";
import { Flow } from "@/components/Flow";
import { Footer } from "@/components/Footer";
import { Glyph } from "@/components/Glyph";
import { InstallCommand } from "@/components/InstallCommand";
import { JsonLd } from "@/components/JsonLd";
import { Logo } from "@/components/Logo";
import { Masthead } from "@/components/Masthead";
import { Meter } from "@/components/Meter";
import { NoteRef } from "@/components/NoteRef";
import { Quickstart } from "@/components/Quickstart";
import { Rich } from "@/components/Rich";
import { CLIENTS, FAQ, plain } from "@/lib/content";
import * as logos from "@/lib/logos";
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

const STATS = [
  { value: "99%", label: "less context spent on tool definitions", note: 1 },
  { value: "4", label: "tools in your prompt, however many servers you connect", note: 2 },
  { value: "0", label: "API keys to buy. Ranking uses the model you already pay for", note: 3 },
  { value: "1", label: "command to put everything back, byte for byte", note: null },
];

const PROBLEMS = [
  {
    title: "You pay on every turn",
    body: "Each MCP server puts its tool names, descriptions and JSON schemas into the system prompt on every request. Five servers and a handful of skills is routinely 20 to 30 thousand tokens, whether or not the task touches any of them.",
  },
  {
    title: "More tools, worse picks",
    body: "A longer tool list does not make an agent more capable. More candidates means more wrong picks, and the tool the task needs is harder to find among the ones it does not.",
  },
  {
    title: "Skills and plugins add up too",
    body: "Every skill adds its name and description to the prompt. An enabled plugin loads its skills, commands and servers just by being installed.",
  },
];

const FEATURES = [
  {
    glyph: [0, 1, 2, 4],
    title: "Real schemas, not summaries",
    body: "A search hit carries the tool's full description and input schema, the same detail a native listing has. The model never has to guess an argument name.",
  },
  {
    glyph: [1, 3, 4, 5, 7],
    title: "One sign-in for OAuth servers",
    body: "`autorouter login` runs its own authorization flow, so a remote server works under every client. Ask for read-only scopes with `--read-only`.",
  },
  {
    glyph: [0, 3, 6, 7, 8],
    title: "Aware of the repo you are in",
    body: "Open a repo and its `.mcp.json` servers and `.claude/skills` become searchable there, and never show up in another project.",
  },
];

const MORE_FEATURES = [
  {
    glyph: [0, 2, 4, 6, 8],
    title: "Guardrails you set",
    body: "Put a tool under `confirm` and its first call is held until the model asks again with the target spelled out. Put it under `exclude` and it is never surfaced.",
  },
  {
    glyph: [2, 4, 5, 6],
    title: "Undo in one command",
    body: "Every config change is backed up verbatim before it is written. `autorouter restore` puts it back byte for byte.",
  },
  {
    glyph: [3, 4, 5],
    title: "Works from a shell too",
    body: "Agents with a terminal and no MCP support use the same engine: `autorouter search`, `autorouter describe` and `autorouter call`.",
  },
];

const HITS = [
  { id: "mcp:deployments/get_logs", kind: "tool" },
  { id: "mcp:monitoring/search_events", kind: "tool" },
  { id: "skill:incident-triage", kind: "skill" },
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
          {/* The opening's squares: they gather on the mark before it settles (globals.css). */}
          <div className="swarm" aria-hidden="true">
            {Array.from({ length: 14 }, (_, i) => (
              <i key={i} />
            ))}
          </div>
          <div className="hero-main">
            <div className="hero-copy">
              <a className="pill" href={SITE.repo}>
                Open source, MIT licensed
              </a>
              {/* One word per mask, so the headline can rise word by word. */}
              <h1>
                {SITE.headline.split(" ").map((word, i) => (
                  <Fragment key={i}>
                    {i > 0 && " "}
                    <span className="w">
                      <span>{word}</span>
                    </span>
                  </Fragment>
                ))}
              </h1>
              <p className="lede">
                Every MCP server you connect loads its whole tool list into the prompt on every turn. autorouter keeps
                four tools in context and finds the rest when your agent asks for them.
              </p>
              <InstallCommand command={SITE.install} />
              <div className="cta-row">
                <a className="btn btn-primary" href="#get-started">
                  Get started
                </a>
                <a className="btn btn-ghost" href={SITE.repo}>
                  <Logo path={logos.github} />
                  View on GitHub
                </a>
              </div>
            </div>
            <div className="hero-visual">
              <Flow />
            </div>
          </div>
          <div className="hero-foot">
            <p>Works with</p>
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

        <section className="stats" aria-label="At a glance">
          {STATS.map((stat) => (
            <p key={stat.value} className="stat reveal">
              <strong>{stat.value}</strong>
              <span>
                {stat.label}
                {stat.note && <NoteRef n={stat.note} first />}
              </span>
            </p>
          ))}
        </section>

        <section id="why" className="section">
          <div className="lead">
            <header className="section-head reveal">
              <h2>Your context is spent before the task starts</h2>
              <p>
                Agents get better with more tools, until the tool list itself becomes the problem. Three things fill a
                prompt that the task never asked for.
              </p>
            </header>
            <div className="panel reveal">
              <Meter />
            </div>
          </div>
          <div className="trio">
            {PROBLEMS.map((item) => (
              <article key={item.title} className="reveal">
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="features" className="section">
          <header className="section-head reveal">
            <h2>Everything your agent can reach, behind one search</h2>
            <p>
              autorouter indexes the tools, prompts and resources of every MCP server you have, plus your skills and
              plugin commands. The model asks for what it needs and gets it.
            </p>
          </header>

          <div className="bento">
            <article className="card wide reveal">
              <div className="card-text">
                <h3>Search in plain language</h3>
                <p>
                  The model describes the job and gets back a few ranked candidates. Ranking is BM25 over every
                  capability, optional embeddings, then a rerank by the cheapest model in the harness you are signed
                  in to.
                </p>
              </div>
              <div className="demo">
                <p className="demo-query">
                  <span>Search</span>
                  inspect recent deployment errors
                </p>
                <ol className="demo-hits">
                  {HITS.map((hit) => (
                    <li key={hit.id}>
                      <code>{hit.id}</code>
                      <span className="tag">{hit.kind}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </article>

            <article className="card narrow reveal">
              <div className="card-text">
                <h3>Tools you use become real tools</h3>
                <p>
                  After its first successful call a tool is promoted into your tool list. From then on it is an
                  ordinary call under its real name, and the router is out of the path.
                  <NoteRef n={4} first />
                </p>
              </div>
              <div className="demo">
                <p className="demo-title">Your tool list</p>
                <ul className="demo-tools">
                  <li>
                    <code>find_capabilities</code>
                  </li>
                  <li>
                    <code>describe_capability</code>
                  </li>
                  <li>
                    <code>call_capability</code>
                  </li>
                  <li className="promoted">
                    <code>get_logs</code>
                    <span className="tag">promoted</span>
                  </li>
                </ul>
              </div>
            </article>

            {FEATURES.map((feature) => (
              <article key={feature.title} className="card third reveal">
                <Glyph on={feature.glyph} />
                <h3>{feature.title}</h3>
                <p>
                  <Rich text={feature.body} />
                </p>
              </article>
            ))}

            <article className="card narrow reveal">
              <div className="card-text">
                <h3>Large results stay out of context</h3>
                <p>
                  A result over 3,000 tokens is saved to a file, and the model gets a card with the fields, a sample
                  and how to query it. Nothing is re-read on every later turn.
                </p>
              </div>
              <pre>
                <code>
                  <span className="fn">[supabase/execute_sql]</span>
                  {"\n~65,660 tokens — saved to a file\ninstead of inlined.\n"}
                  <span className="dim">{"fields: id  email  plan  created_at"}</span>
                </code>
              </pre>
            </article>

            <article className="card wide reveal">
              <div className="card-text">
                <h3>Measure before you believe it</h3>
                <p>
                  <code>autorouter doctor</code> reports what your setup costs with and without the router, per
                  client. <code>autorouter audit</code> reads your Claude Code transcripts and shows what actually
                  filled each session.
                  <NoteRef n={1} />
                </p>
              </div>
              <pre>
                <code>
                  <span className="dim">## Context cost</span>
                  {"\n  exposing everything: ~87,524 tokens\n  router surface:      ~752 tokens\n  best case:           "}
                  <span className="fn">~86,772 tokens saved (99%)</span>
                </code>
              </pre>
            </article>

            {MORE_FEATURES.map((feature) => (
              <article key={feature.title} className="card third reveal">
                <Glyph on={feature.glyph} />
                <h3>{feature.title}</h3>
                <p>
                  <Rich text={feature.body} />
                </p>
              </article>
            ))}
          </div>
        </section>

        <section id="how" className="section split band">
          <div className="split-text reveal">
            <h2>How a call goes</h2>
            <p>Three steps the first time. After that the tool is in your list, and the router steps aside.</p>
          </div>
          <ol className="steps">
            <li className="reveal">
              <h3>The model searches</h3>
              <p>It says what it needs in plain language and gets back a few ranked candidates.</p>
              <pre>
                <code>
                  <span className="fn">find_capabilities</span>
                  {'({\n  query: "inspect recent deployment errors"\n})\n'}
                  {HITS.map((hit, i) => (
                    <span key={hit.id} className="hit">
                      {`  ${hit.id.padEnd(31)}`}
                      <span className="dim">{hit.kind}</span>
                      {i < HITS.length - 1 ? "\n" : ""}
                    </span>
                  ))}
                </code>
              </pre>
            </li>
            <li className="reveal">
              <h3>It reads the real schema</h3>
              <p>The full description and input schema, so every argument is named and typed before the call.</p>
              <pre>
                <code>
                  <span className="fn">describe_capability</span>
                  {'({ id: "mcp:deployments/get_logs" })'}
                </code>
              </pre>
            </li>
            <li className="reveal">
              <h3>It calls the tool</h3>
              <p>
                The router runs it on the server that owns it, starting that server only now. Where the client
                supports it, the tool is then promoted to your tool list.
                <NoteRef n={4} />
              </p>
              <pre>
                <code>
                  <span className="fn">call_capability</span>
                  {'({\n  id: "mcp:deployments/get_logs",\n  arguments: { lines: 50 }\n})'}
                </code>
              </pre>
            </li>
          </ol>
        </section>

        <section id="get-started" className="section split">
          <div className="split-text reveal">
            <h2>Set up in three commands</h2>
            <p>
              A one-time move of what you already have. Servers you add later go behind the router on their own.
            </p>
            <ul className="checks">
              <li>Every change is backed up before it is written</li>
              <li>
                <code>--dry-run</code> previews the move and changes nothing
              </li>
              <li>
                <code>autorouter restore</code> puts it all back
              </li>
              <li>Needs Node 18 or later</li>
            </ul>
          </div>
          <div className="reveal">
            <Quickstart />
            <p className="fine after">
              Then run <code>autorouter doctor</code> to see what you saved.{" "}
              <a href={`${SITE.repo}#readme`}>Read the docs</a>
            </p>
          </div>
        </section>

        <section id="compatibility" className="section band">
          <header className="section-head reveal">
            <h2>Works with the agents you already use</h2>
            <p>Your existing server configs are imported, not duplicated, from each client you have installed.</p>
          </header>
          <div className="trio cards">
            <article className="card reveal">
              <h3>One-command setup</h3>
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
            </article>
            <article className="card reveal">
              <h3>Tool promotion</h3>
              <p>Used tools join your tool list under their real names.</p>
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
            </article>
            <article className="card reveal">
              <h3>Any MCP client</h3>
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
            </article>
          </div>
        </section>

        <section id="pricing" className="section">
          <header className="section-head reveal">
            <h2>Free and open source</h2>
            <p>The router runs on your machine and costs nothing. A hosted version for teams is coming soon.</p>
          </header>
          <div className="plans">
            <article className="plan featured reveal">
              <h3>Local</h3>
              <p className="price">
                <strong>$0</strong> forever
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
                <strong>Coming soon</strong> for teams
              </p>
              <p>One hosted endpoint for clients that cannot run a local process.</p>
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
                autorouter is free, and donations pay for the time to build it. Payment is handled by Stripe, and you
                choose the amount.
              </p>
              <a className="btn btn-ghost" href={SITE.donate.url} rel="noopener">
                Donate
              </a>
            </div>
          )}
        </section>

        <section id="faq" className="section split faq">
          <div className="split-text reveal">
            <h2>Questions</h2>
            <p>
              Anything else is in the <a href={`${SITE.repo}#readme`}>documentation</a>, or ask in{" "}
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
          <h2>Give your context window back to the task</h2>
          <p>Install the router, adopt what you have, and see the difference in one report.</p>
          <InstallCommand command={SITE.install} />
          <div className="cta-row">
            <a className="btn btn-primary" href="#get-started">
              Get started
            </a>
            <a className="btn btn-ghost" href={`${SITE.repo}#readme`}>
              Read the docs
            </a>
          </div>
        </section>
      </main>

      <Footer notes />
    </>
  );
}
