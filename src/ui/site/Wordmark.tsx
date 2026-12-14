import { PRODUCT_NAME } from '@core/constants';

/** The Drop wordmark, as live text. Read aloud as the name. */
export function Wordmark() {
  return (
    <span className="wm" role="img" aria-label={PRODUCT_NAME}>
      <span aria-hidden="true">
        Net Worth<b>less</b>
      </span>
    </span>
  );
}
