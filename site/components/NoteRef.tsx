/**
 * A superscript number that points at a note in the footer (NOTES in lib/content.ts).
 * `first` marks the one reference the note links back to; a note cited twice gets it once.
 */
export function NoteRef({ n, first = false }: { n: number; first?: boolean }) {
  return (
    <sup className="note-ref">
      <a href={`#note-${n}`} id={first ? `note-ref-${n}` : undefined} aria-label={`Note ${n}`}>
        {n}
      </a>
    </sup>
  );
}
