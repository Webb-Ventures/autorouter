// Runs before first paint (small and blocking on purpose). It decides whether the page
// animates: with reduced motion, or without IntersectionObserver, the page is static.
// What arrives on scroll is hidden only under `motion`, so a page whose own script never
// loads is shown whole after a few seconds.
(() => {
  const root = document.documentElement;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  root.classList.add("motion");
  setTimeout(() => {
    if (!window.__autorouter) root.classList.remove("motion");
  }, 4000);
})();
