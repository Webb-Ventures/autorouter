// Browser-only helper shared by the client components. public/boot.js decides, before
// first paint, whether the page animates (`motion` on <html>).

export const allowsMotion = () => document.documentElement.classList.contains("motion");
