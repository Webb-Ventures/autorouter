"use client";

import { useEffect, useRef, useState } from "react";
import { CLIENTS } from "@/lib/content";
import * as logos from "@/lib/logos";
import { allowsMotion, playsIntro, whenReady } from "@/lib/motion";
import { Logo } from "./Logo";
import { Mark } from "./Masthead";

// What a setup might hold: vendors' MCP servers, shown with their marks, and your own
// servers and skills, shown with a square. The three without a mark are the README's
// example search results; USED is the one its example goes on to call.
const SOURCES: ReadonlyArray<{ name: string; logo?: string }> = [
  { name: "linear", logo: logos.linear },
  { name: "deployments" },
  { name: "supabase", logo: logos.supabase },
  { name: "playwright", logo: logos.playwright },
  { name: "github", logo: logos.github },
  { name: "stripe", logo: logos.stripe },
  { name: "sentry", logo: logos.sentry },
  { name: "notion", logo: logos.notion },
  { name: "incident-triage" },
  { name: "figma", logo: logos.figma },
  { name: "monitoring" },
];
const USED = SOURCES.findIndex((source) => source.name === "deployments");

// When the hero's panel enters during the opening (globals.css), so this starts after.
const INTRO_LEAD_MS = 1360;

type Wires = { w: number; h: number; sources: string[]; out: string };

const half = (n: number) => Math.round(n) + 0.5; // a 1px rule drawn on the pixel

/**
 * The hero's picture of what the router does: everything you have connected goes into
 * one server, and the agent searches it and calls one tool. A rule runs from each chip
 * to the router; they are measured here because the chips reflow with the panel.
 * Rendered on the server in its finished state, which is also what a static page shows.
 * The moment itself is in globals.css, timed from when `play` is added.
 */
export function Flow() {
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<"still" | "held" | "play">("still");
  const [run, setRun] = useState(0);
  const [wires, setWires] = useState<Wires | null>(null);

  const figure = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);

  // offsetLeft and offsetTop are the laid-out places, so a chip that is mid-entrance
  // is measured where it will rest.
  useEffect(() => {
    const measure = () => {
      const root = stage.current;
      const list = root?.querySelector<HTMLElement>(".flow-sources");
      const router = root?.querySelector<HTMLElement>(".flow-router");
      const agent = root?.querySelector<HTMLElement>(".flow-agent");
      if (!root || !list || !router || !agent) return;

      const below = list.offsetTop + list.offsetHeight + 6;
      const x = half(router.offsetLeft + router.offsetWidth / 2);
      const top = router.offsetTop + 1;
      const fall = top - below;
      const next: Wires = {
        w: root.offsetWidth,
        h: root.offsetHeight,
        // Straight down the chip's column, then a curve into the top of the router.
        sources: [...list.children].map((chip) => {
          const el = chip as HTMLElement;
          if (!el.offsetParent) return ""; // not shown at this width
          const cx = half(el.offsetLeft + el.offsetWidth / 2);
          const cy = Math.round(el.offsetTop + el.offsetHeight / 2);
          return `M${cx} ${cy}V${below}C${cx} ${below + fall * 0.6} ${x} ${below + fall * 0.4} ${x} ${top}`;
        }),
        out: `M${x} ${router.offsetTop + router.offsetHeight - 1}V${agent.offsetTop + 1}`,
      };
      setWires((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    measure();
    const watch = new ResizeObserver(measure);
    if (figure.current) watch.observe(figure.current);
    document.fonts?.ready.then(measure);
    return () => watch.disconnect();
  }, []);

  // One moment, when the figure is first on screen.
  useEffect(() => {
    setReady(true);
    if (!allowsMotion() || !figure.current) return;
    setPhase("held");

    const lead = playsIntro() ? INTRO_LEAD_MS : 0;
    let timer = 0;
    let stopWaiting = () => {};
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        // Wait for a painted frame as well, so a tab opened in the background plays
        // this when it is first looked at.
        stopWaiting = whenReady(() =>
          requestAnimationFrame(() => {
            timer = window.setTimeout(() => setPhase("play"), lead + 250);
          }),
        );
      },
      { threshold: 0.3 },
    );
    seen.observe(figure.current);
    return () => {
      seen.disconnect();
      stopWaiting();
      clearTimeout(timer);
    };
  }, []);

  // A new key gives the stage new elements, so every animation starts from the top.
  const replay = () => {
    setRun((n) => n + 1);
    setPhase("play");
  };

  const classes = ["flow", ready && "ready", phase !== "still" && "live", phase === "play" && "play"]
    .filter(Boolean)
    .join(" ");

  return (
    <figure className={classes} ref={figure} aria-labelledby="flow-title">
      <figcaption id="flow-title" className="visually-hidden">
        Your MCP servers, skills and plugins go into autorouter. Your agent searches it and calls one tool.
      </figcaption>

      <div key={run} ref={stage} className="flow-stage">
        {wires && (
          <svg
            className="flow-wires"
            width={wires.w}
            height={wires.h}
            viewBox={`0 0 ${wires.w} ${wires.h}`}
            aria-hidden="true"
            focusable="false"
          >
            {/* One group per chip, in the chips' order: globals.css counts on that. */}
            {wires.sources.map((d, i) => (
              <g key={i}>
                <path className="wire" d={d} pathLength={100} />
                <path className="pulse" d={d} pathLength={100} />
              </g>
            ))}
            <g className="out">
              <path className="wire" d={wires.out} pathLength={100} />
              <path className="pulse ask" d={wires.out} pathLength={100} />
              <path className="pulse" d={wires.out} pathLength={100} />
            </g>
            {/* Last, so it is drawn over the rules that share its column. */}
            <g className="used">
              <path className="wire" d={wires.sources[USED]} pathLength={100} />
              <path className="pulse back" d={wires.sources[USED]} pathLength={100} />
            </g>
          </svg>
        )}

        <p className="flow-label">Your MCP servers, skills and plugins</p>
        <ul className="flow-sources">
          {SOURCES.map((source, i) => (
            <li key={source.name} className={i === USED ? "used" : undefined}>
              {source.logo ? <Logo path={source.logo} /> : <i aria-hidden="true" />}
              <span>{source.name}</span>
            </li>
          ))}
          <li className="more">
            <span>and more</span>
          </li>
        </ul>

        <div className="flow-router">
          <Mark />
          <strong>autorouter</strong>
          <span>4 tools in context</span>
        </div>

        <div className="flow-agent">
          <p className="agent-head">
            Your agent
            <span className="agent-clients" aria-hidden="true">
              {CLIENTS.map((client) => (
                <Logo key={client.id} path={client.logo} />
              ))}
            </span>
          </p>
          <p className="agent-ask">
            <span>inspect recent deployment errors</span>
          </p>
          <p className="agent-row find">
            <code>find_capabilities</code>
            <span className="arrow" aria-hidden="true">
              →
            </span>
            <code className="hit">mcp:deployments/get_logs</code>
            <span className="tag">tool</span>
          </p>
          <p className="agent-row call">
            <code>call_capability</code>
            <span className="arrow" aria-hidden="true">
              →
            </span>
            <code className="hit">get_logs</code>
            <span className="tag">called</span>
          </p>
        </div>
      </div>

      <div className="flow-foot">
        <p className="fine">
          Everything you connect moves behind one server. Your agent searches it, then calls the tool it needs.
        </p>
        <button type="button" className="flow-replay" onClick={replay}>
          Replay
        </button>
      </div>
    </figure>
  );
}
