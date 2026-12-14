import { PRODUCT_NAME } from '@core/constants';

import type { WordmarkId } from './options';

/** The wordmarks, set as live text in the pairing's display face (the italic one always in Instrument Serif). Read aloud as the name. */
export function Wordmark({ id, className }: { readonly id: WordmarkId; readonly className?: string }) {
  return (
    <span className={`dl-wm dl-wm-${id}${className ? ` ${className}` : ''}`} role="img" aria-label={PRODUCT_NAME}>
      {id === 'less' && (
        <span aria-hidden="true">
          NetWorth<em>less</em>
        </span>
      )}
      {id === 'struck' && (
        <span aria-hidden="true">
          Net <s>Worth</s>less
        </span>
      )}
      {id === 'total' && (
        <span aria-hidden="true">
          Net Worth<b>less</b>
        </span>
      )}
      {id === 'letter' && (
        <span aria-hidden="true">
          Net Worth<b>l</b>ess
        </span>
      )}
      {id === 'minus' && (
        <span aria-hidden="true">
          Net Worth<b />less
        </span>
      )}
      {id === 'drop' && (
        <span aria-hidden="true">
          Net Worth<b>less</b>
        </span>
      )}
    </span>
  );
}
