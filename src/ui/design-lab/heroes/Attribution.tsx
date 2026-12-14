import { ATTRIBUTION } from '@core/constants';

/** SPEC 5's line, once per data section, with Jupiter's where its quotes are shown. */
export function Attribution({ jupiter }: { readonly jupiter?: boolean }) {
  return (
    <div className="dl-attribution">
      <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
        {ATTRIBUTION.coingecko.text}
      </a>
      {jupiter === true && (
        <span>
          {ATTRIBUTION.jupiter.text} {'·'} {ATTRIBUTION.jupiter.apiLabel}
        </span>
      )}
    </div>
  );
}
