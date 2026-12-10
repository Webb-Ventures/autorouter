// Browser-only helpers shared by the client components. public/boot.js decides, before
// first paint, whether the page animates (`motion` on <html>), whether the opening plays
// (`intro`), and when it may start (`loading` comes off, and `ar:ready` fires).

export const allowsMotion = () => document.documentElement.classList.contains("motion");
export const playsIntro = () => document.documentElement.classList.contains("intro");

/** Runs once the opening may start. */
export function whenReady(fn: () => void): () => void {
  if (!document.documentElement.classList.contains("loading")) {
    fn();
    return () => {};
  }
  document.addEventListener("ar:ready", fn, { once: true });
  return () => document.removeEventListener("ar:ready", fn);
}
