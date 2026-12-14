import { SECTION_TEXT } from '@core/copy/landing';

/** A section's number and name, as two tiles. */
export function SectionLabel({ id }: { readonly id: keyof typeof SECTION_TEXT }) {
  const number = Object.keys(SECTION_TEXT).indexOf(id) + 1;
  return (
    <p className="lp-label">
      <span className="lp-label-n">{String(number).padStart(2, '0')}</span>
      <span className="lp-label-name">{SECTION_TEXT[id]}</span>
    </p>
  );
}
