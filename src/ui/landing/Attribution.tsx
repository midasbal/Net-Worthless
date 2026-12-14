import { ATTRIBUTION } from '@core/constants';

/** CoinGecko's approved text attribution (its attribution guide), with Jupiter's where its quotes are shown. */
export function Attribution({ jupiter }: { readonly jupiter?: boolean }) {
  return (
    <p className="lp-attribution">
      <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
        {ATTRIBUTION.coingecko.text}
      </a>
      {jupiter === true && (
        <span>
          {ATTRIBUTION.jupiter.text} {'·'} {ATTRIBUTION.jupiter.apiLabel}
        </span>
      )}
    </p>
  );
}
