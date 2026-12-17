// Runs before first paint (small and blocking on purpose). It decides whether the page
// animates and whether the opening plays, and holds the opening until the headline font
// is in, so it never plays in the fallback face. Without this file, or with reduced
// motion, the page is static.
(() => {
  const root = document.documentElement;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;

  // The opening is for arriving at the top of the home page: not for another page, not for
  // a link to a section, and not for coming back with the back button.
  const entry = performance.getEntriesByType("navigation")[0];
  const intro = location.pathname === "/" && !location.hash && !(entry && entry.type === "back_forward");

  root.classList.add("motion", "loading");
  if (intro) {
    root.classList.add("intro");
    history.scrollRestoration = "manual"; // a reload replays it from the top
  }

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    root.classList.remove("loading");
    performance.mark("intro-start");
    document.dispatchEvent(new Event("ar:ready"));
    // Coming back to this page later should return to where the reader was.
    setTimeout(() => {
      history.scrollRestoration = "auto";
    }, 2000);
  };

  const family = getComputedStyle(root).getPropertyValue("--font-sans").trim();
  const font = family && document.fonts && document.fonts.load ? document.fonts.load(`700 1em ${family}`) : Promise.resolve();
  font.then(start, start);
  setTimeout(start, 1000);

  // If the page's own script never arrives, nothing stays hidden.
  setTimeout(() => {
    if (!window.__autorouter) root.classList.remove("motion", "intro", "loading");
  }, 4000);
})();
