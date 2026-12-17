"use client";

import { useEffect, useRef, useState } from "react";
import { COLS, KEPT, PER_SQUARE, SQUARES, TOKENS, formatTokens } from "@/lib/meter";
import { allowsMotion, whenReady } from "@/lib/motion";
import { NoteRef } from "./NoteRef";

type Choice = "all" | "routed";

const STEP_MS = 16;
// Steps from the top-left corner, where the kept squares are.
const DISTANCE = Array.from({ length: SQUARES }, (_, i) => (i % COLS) + Math.floor(i / COLS));
const FARTHEST = Math.max(...DISTANCE);

/**
 * The context meter: 350 squares at 250 tokens each. On first view it fills with
 * the whole bill, then drains to what is left once it is routed; the switch replays either.
 * Rendered on the server in its routed state, which is also what a static page shows.
 */
export function Meter() {
  const [choice, setChoice] = useState<Choice>("routed");
  const [filled, setFilled] = useState<Choice | "empty">("routed");
  const [ready, setReady] = useState(false);
  const [thumbLive, setThumbLive] = useState(false);

  const grid = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLFieldSetElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const shown = useRef<number>(TOKENS.routed);
  const frame = useRef(0);
  const settle = useRef(0);
  const touched = useRef(false);

  // The number counts to its new value. It is written straight to the element: a state
  // update per frame would re-render 350 squares sixty times a second.
  const count = (to: number, ms: number) => {
    cancelAnimationFrame(frame.current);
    const write = (n: number) => {
      shown.current = n;
      if (readout.current) readout.current.textContent = formatTokens(n);
    };
    if (!ms) return write(to);
    const from = shown.current;
    const began = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - began) / ms);
      write(Math.round(from + (to - from) * (1 - (1 - p) ** 4)));
      if (p < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const show = (next: Choice, animate: boolean) => {
    const cells = grid.current?.children;
    clearTimeout(settle.current);
    if (animate && cells) {
      // Filling spreads out from the corner; draining falls back to it, and the kept
      // squares turn last. --d is each square's place in that wave.
      const routed = next === "routed";
      for (let i = 0; i < cells.length; i++) {
        const steps = routed && i < KEPT ? FARTHEST + 6 : routed ? FARTHEST - DISTANCE[i]! : DISTANCE[i]!;
        (cells[i] as HTMLElement).style.setProperty("--d", `${steps * STEP_MS}ms`);
      }
      // Clear the delays once the wave has passed, so hovering a square answers at once.
      settle.current = window.setTimeout(
        () => {
          for (const cell of cells) (cell as HTMLElement).style.removeProperty("--d");
        },
        (FARTHEST + 6) * STEP_MS + 700,
      );
    }
    setChoice(next);
    setFilled(next);
    count(TOKENS[next], animate ? 950 : 0);
  };

  // One moment, when the meter is first on screen.
  useEffect(() => {
    setReady(true);
    if (!allowsMotion() || !grid.current) return;
    setChoice("all");
    setFilled("empty");
    count(0, 0);

    const timers: number[] = [];
    let stopWaiting = () => {};
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        // Wait for a painted frame as well, so a tab opened in the background plays
        // this when it is first looked at.
        stopWaiting = whenReady(() =>
          requestAnimationFrame(() => {
            timers.push(
              window.setTimeout(() => !touched.current && show("all", true), 450),
              window.setTimeout(() => !touched.current && show("routed", true), 2300),
            );
          }),
        );
      },
      { threshold: 0.5 },
    );
    seen.observe(grid.current);
    return () => {
      seen.disconnect();
      stopWaiting();
      timers.forEach(clearTimeout);
      clearTimeout(settle.current);
      cancelAnimationFrame(frame.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The light pill slides to the chosen option.
  useEffect(() => {
    const place = () => {
      const label = toggle.current?.querySelector<HTMLElement>(`input[value="${choice}"]`)?.parentElement;
      if (!thumb.current || !label) return;
      thumb.current.style.setProperty("--x", `${label.offsetLeft}px`);
      thumb.current.style.setProperty("--w", `${label.offsetWidth}px`);
      setThumbLive(true);
    };
    place();
    window.addEventListener("resize", place);
    document.fonts?.ready.then(place);
    return () => window.removeEventListener("resize", place);
  }, [choice]);

  const choose = (next: Choice) => {
    touched.current = true;
    show(next, allowsMotion());
  };

  const classes = ["meter", ready && "ready"].filter(Boolean).join(" ");
  return (
    <figure className={classes} aria-labelledby="meter-title">
      <figcaption>
        <span id="meter-title" className="meter-title">
          Tool definitions in context, every turn
        </span>
        <span className="readout">
          <strong ref={readout} aria-hidden="true">
            {formatTokens(TOKENS.routed)}
          </strong>
          <span className="visually-hidden" aria-live="polite">
            {formatTokens(TOKENS[choice])}
          </span>{" "}
          tokens
        </span>
      </figcaption>

      <div
        ref={grid}
        className="grid"
        role="img"
        aria-label={`${SQUARES} squares, ${choice === "routed" ? KEPT : SQUARES} filled`}
      >
        {DISTANCE.map((_, i) => (
          <i key={i} className={filled === "all" ? "full" : filled === "routed" && i < KEPT ? "kept" : undefined} />
        ))}
      </div>

      <div className="meter-controls">
        <fieldset ref={toggle} className={thumbLive ? "switch live" : "switch"}>
          <legend className="visually-hidden">Compare</legend>
          <span ref={thumb} className="thumb" aria-hidden="true" />
          <label>
            <input type="radio" name="meter" value="all" checked={choice === "all"} onChange={() => choose("all")} />
            <span>Everything loaded</span>
          </label>
          <label>
            <input
              type="radio"
              name="meter"
              value="routed"
              checked={choice === "routed"}
              onChange={() => choose("routed")}
            />
            <span>Routed</span>
          </label>
        </fieldset>
        <ul className="legend">
          <li>
            <i className="full" />
            Loaded on every turn
          </li>
          <li>
            <i className="kept" />
            Kept by the router
          </li>
        </ul>
      </div>

      <p className="fine">
        Each square is {PER_SQUARE} tokens.
        <NoteRef n={1} />
      </p>
    </figure>
  );
}
