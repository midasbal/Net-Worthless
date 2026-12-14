// The highlight motif: one word of a heading on a flat, hand-cut block of the accent, fitted to that word's own letters, which
// sweeps in from the left. A second copy of the word, in ink, rides inside the block and is held still while the block moves, so
// the letters turn to ink exactly where the block has passed and only transforms move. As served, the block is in place; Reveal or
// StoryMotion sweeps it in. The copy is hidden from a reader. Each word's box is set in landing.css by its data-word.
export function Mark({ heading }: { readonly heading: readonly [string, string, string] }) {
  const [lead, word, tail] = heading;
  return (
    <>
      {lead}
      <span className="lp-mark" data-word={word}>
        {word}
        <span className="lp-mark-clip" aria-hidden="true">
          <span className="lp-mark-mover">
            <span className="lp-mark-ink">{word}</span>
          </span>
        </span>
      </span>
      {tail}
    </>
  );
}
