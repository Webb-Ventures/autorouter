/**
 * A company's mark (lib/logos.ts), in the colour of the text around it. Decorative:
 * the name is always written beside it.
 */
export function Logo({ path }: { path: string }) {
  return (
    <svg className="logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}
