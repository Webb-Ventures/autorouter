"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { allowsMotion } from "@/lib/motion";

/** Adding a class again does not replay its animation; removing it and reading layout first does. */
export function replay(element: HTMLElement | null, name: string) {
  if (!element) return;
  element.classList.remove(name);
  void element.offsetWidth;
  element.classList.add(name);
}

/**
 * Copies `text` and says so on its own label. Where the clipboard is not available it
 * selects `selects` instead, so one keystroke copies it.
 */
export function CopyButton({
  text,
  selects,
  onCopied,
}: {
  text: string;
  selects?: RefObject<HTMLElement | null>;
  onCopied?: () => void;
}) {
  const [label, setLabel] = useState("Copy");
  const button = useRef<HTMLButtonElement>(null);
  const timers = useRef<number[]>([]);
  const shown = useRef("Copy");

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // The label rolls over to its new word, which is swapped in at the midpoint.
  const say = (next: string) => {
    if (shown.current === next) return;
    shown.current = next;
    if (!allowsMotion()) return setLabel(next);
    replay(button.current, "swap");
    timers.current.push(window.setTimeout(() => setLabel(next), 150));
  };

  const copy = async () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    try {
      await navigator.clipboard.writeText(text);
      say("Copied");
      onCopied?.();
    } catch {
      const range = document.createRange();
      if (selects?.current) range.selectNodeContents(selects.current);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      say(/Mac|iPhone|iPad/.test(navigator.platform) ? "Press ⌘C" : "Press Ctrl+C");
    }
    timers.current.push(window.setTimeout(() => say("Copy"), 1800));
  };

  return (
    <button type="button" className="copy" ref={button} onClick={copy}>
      <span className="copy-label">{label}</span>
    </button>
  );
}
