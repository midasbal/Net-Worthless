// The highlight motif: one word of a heading on a flat block of the accent, which sweeps in from the left. A second copy of the
// word, in ink, rides inside the block and is held still while the block moves, so only transforms move and the word is readable at
// every moment. As served, the block is in place; Reveal or StoryMotion sweeps it in. The copy is hidden from a reader.
export function Mark({ heading }: { readonly heading: readonly [string, string, string] }) {
  const [lead, word, tail] = heading;
  return (
    <>
      {lead}
      <span className="lp-mark">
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
