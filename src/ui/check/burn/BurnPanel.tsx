'use client';

// The way into burning, for the connected owner of the wallet on screen: how many holdings the check may consider, and nothing
// about any of them until it has been asked.
import { BURN_SCREEN } from '@core/copy/burn-screen';

import { Icon } from '../../landing/Icon';

interface Props {
  readonly candidates: number;
  /** Every quote is in: which holdings the check may consider is settled. */
  readonly ready: boolean;
  readonly opening: boolean;
  readonly onOpen: () => void;
}

export function BurnPanel({ candidates, ready, opening, onOpen }: Props) {
  const words = BURN_SCREEN.panel;
  const none = ready && candidates === 0;
  return (
    <section className="ck-close ck-burn" data-kind={none ? 'none' : 'offer'} aria-labelledby="ck-burn-h">
      <span className="ck-close-mark" aria-hidden="true">
        <Icon name={none ? 'tick' : 'flame'} />
      </span>
      <div className="ck-close-words">
        <h2 id="ck-burn-h">{none ? words.noneTitle : words.title}</h2>
        <p>{none ? words.none : ready ? words.line(candidates) : words.waiting}</p>
        {!none && <p className="ck-close-phone">{words.phone}</p>}
      </div>
      {!none && (
        <div className="ck-close-act">
          <button type="button" className="btn" onClick={() => ready && onOpen()} aria-disabled={!ready || opening}>
            {words.button}
          </button>
        </div>
      )}
    </section>
  );
}
