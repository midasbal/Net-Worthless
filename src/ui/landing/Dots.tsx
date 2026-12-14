/** A faint dot grid: an SVG pattern (flat dots, no gradient, nothing loaded from anywhere). `id` must be unique on the page. */
export function Dots({ id }: { readonly id: string }) {
  return (
    <svg className="lp-dots" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={id} width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
