"use client";

import { useEffect } from "react";
import { allowsMotion } from "@/lib/motion";

declare global {
  interface Window {
    __autorouter?: boolean;
  }
}

/**
 * What the page does as it is scrolled. It renders nothing: the sections are server
 * components, and this marks them (`in`, `lit`, `scrolled`, aria-current) for globals.css.
 */
export function PageMotion() {
  useEffect(() => {
    window.__autorouter = true; // boot.js gives up on motion if this never appears
    const undo: Array<() => void> = [];

    // The masthead draws its rule once the page has moved.
    const masthead = document.querySelector(".masthead");
    if (masthead) {
      const onScroll = () => masthead.classList.toggle("scrolled", window.scrollY > 8);
      window.addEventListener("scroll", onScroll, { passive: true });
      onScroll();
      undo.push(() => window.removeEventListener("scroll", onScroll));
    }

    // The nav marks the section being read.
    const links = new Map<Element, Element>();
    for (const link of document.querySelectorAll('.masthead nav a[href^="/#"]')) {
      const section = document.getElementById(link.getAttribute("href")!.slice(2));
      if (section) links.set(section, link);
    }
    // Two sections can straddle the reading line; the later one is the one being read.
    const reading = new Set<Element>();
    const spy = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) reading.add(entry.target);
          else reading.delete(entry.target);
        }
        const current = [...links.keys()].filter((section) => reading.has(section)).pop();
        for (const [section, link] of links) {
          if (section === current) link.setAttribute("aria-current", "location");
          else link.removeAttribute("aria-current");
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const section of links.keys()) spy.observe(section);
    undo.push(() => spy.disconnect());

    if (allowsMotion()) {
      // What is marked `reveal` arrives as it is scrolled to; things arriving together
      // follow each other a beat apart (--i).
      const targets = document.querySelectorAll<HTMLElement>(".reveal");
      const reveal = new IntersectionObserver(
        (entries) => {
          let order = 0;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            (entry.target as HTMLElement).style.setProperty("--i", String(order++));
            entry.target.classList.add("in");
            reveal.unobserve(entry.target);
          }
        },
        { rootMargin: "0px 0px -4% 0px", threshold: 0.02 },
      );
      for (const target of targets) reveal.observe(target);

      // At the end of the page nothing may stay hidden, whatever the viewport's shape.
      const atEnd = () => {
        if (window.innerHeight + window.scrollY < document.documentElement.scrollHeight - 2) return;
        for (const target of targets) target.classList.add("in");
      };
      window.addEventListener("scroll", atEnd, { passive: true });

      // A step lights when the reading line reaches it.
      const light = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.classList.add("lit");
            light.unobserve(entry.target);
          }
        },
        { rootMargin: "0px 0px -42% 0px" },
      );
      for (const step of document.querySelectorAll(".steps > li")) light.observe(step);

      undo.push(() => {
        reveal.disconnect();
        light.disconnect();
        window.removeEventListener("scroll", atEnd);
      });
    }

    return () => undo.forEach((fn) => fn());
  }, []);

  return null;
}
