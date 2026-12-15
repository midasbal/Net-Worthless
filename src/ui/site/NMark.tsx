/** The favicon's N, drawn once more for the header: an N whose right half has stepped down, in the accent, on the ink square. */
export function NMark() {
  return (
    <svg className="nb-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="7" fill="var(--bg)" />
      <path fill="var(--accent)" d="M6 4h6l8 12v-6h6v18h-6l-8-12v6H6z" />
    </svg>
  );
}
