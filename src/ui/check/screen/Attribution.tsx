// CoinGecko's approved text attribution with Jupiter's, once above the data they cover (SPEC 4.2, 5).
import { ATTRIBUTION } from '@core/constants';

/** `jupiter`: false where nothing of Jupiter's is on screen. */
export function Attribution({ coingecko, jupiter = true }: { readonly coingecko: boolean; readonly jupiter?: boolean }) {
  return (
    <p className="ck-attribution">
      {coingecko && (
        <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
          {ATTRIBUTION.coingecko.text}
        </a>
      )}
      {jupiter && (
        <span>
          {ATTRIBUTION.jupiter.text} {'·'} {ATTRIBUTION.jupiter.apiLabel}
        </span>
      )}
    </p>
  );
}
