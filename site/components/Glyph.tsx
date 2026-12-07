/**
 * A feature's mark: the nine squares of the logo with a different set lit.
 * `on` lists the lit squares, 0 to 8, left to right and top to bottom.
 */
export function Glyph({ on }: { on: readonly number[] }) {
  const at = [0, 7.5, 15];
  return (
    <span className="glyph" aria-hidden="true">
      <svg viewBox="0 0 20 20" width="20" height="20">
        {at.flatMap((y, row) =>
          at.map((x, col) => (
            <rect key={`${x}-${y}`} className={on.includes(row * 3 + col) ? "on" : undefined} x={x} y={y} width="5" height="5" />
          )),
        )}
      </svg>
    </span>
  );
}
