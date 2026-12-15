'use client';

// What will be sold, read before anything is signed: the token and amount, what comes back and the least that does, the slippage
// to choose, what the second check found, and the confirmations the price calls for. Everything shown is read from the review
// the controller made from the checked transaction; nothing here is computed again.
import { reviewExpiresAt, type SaleReview as Review } from '@client/sale-controller';
import type { SaleScreenState, Slippage } from '@client/sale-screen';
import { SALE_SCREEN } from '@core/copy/sale-screen';

import { formatSol } from '../screen/format';

interface Props {
  readonly review: Review;
  readonly state: SaleScreenState;
  /** The amount sold, written as a wallet shows it, and the token's name for the sentences. */
  readonly amount: string;
  readonly name: string;
  readonly symbol: string;
  readonly onSlippage: (bps: Slippage) => void;
  readonly onAccept: (which: 'impact' | 'moved', on: boolean) => void;
}

const words = SALE_SCREEN;

export function SaleReview({ review, state, amount, name, symbol, onSlippage, onAccept }: Props) {
  const least = formatSol(review.minimumLamports, 9);
  const expired = state.expired;
  const time = new Date(reviewExpiresAt(review)).toISOString().slice(11, 19);
  return (
    <div className="sl-review" data-expired={expired ? '' : undefined}>
      {state.notice !== null && <p className="ck-banner sl-notice">{words.newReview(state.notice)}</p>}
      <div className="sl-token">
        <b>{name}</b>
        <small>
          <span className="ck-figure">{amount}</span> {symbol}
        </small>
      </div>
      {review.partNote !== null && (
        <section className="sl-part">
          <h3>{words.part.title}</h3>
          <p>{words.part.note}</p>
          <p>
            <b>{review.partNote}</b>
          </p>
        </section>
      )}
      <div className="sl-hero">
        <p className="st-label">{words.you.get}</p>
        <p className="st-figure">
          {formatSol(review.expectedLamports, 6)} <small>SOL</small>
        </p>
        {review.expectedUsd !== null && <p className="st-meta">{words.usd(review.expectedUsd)}</p>}
      </div>
      <dl className="sh-totals sl-figures">
        <div>
          <dt>{words.you.sell}</dt>
          <dd>
            {amount} {symbol}
          </dd>
        </div>
        <div>
          <dt>{words.you.least}</dt>
          <dd>
            {least} SOL
            <small>{words.leastNote}</small>
          </dd>
        </div>
      </dl>

      <fieldset className="sl-slippage">
        <legend>{words.slippage.label}</legend>
        <div className="sl-segments" role="radiogroup" aria-label={words.slippage.label}>
          {words.slippage.options.map(({ bps, label }) => (
            <label key={bps} data-on={review.slippageBps === bps ? '' : undefined}>
              <input type="radio" name="sale-slippage" value={bps} checked={review.slippageBps === bps} onChange={() => onSlippage(bps as Slippage)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <p className="ck-note">{words.slippage.note}</p>
      </fieldset>

      <ul className="sl-facts">
        {review.facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>

      <section className="sl-check">
        <h3>{words.check.title}</h3>
        <p>{words.check.line(amount, symbol, least)}</p>
        <p className="ck-note">{words.check.sees}</p>
      </section>

      {expired ? (
        <p className="ck-banner sl-expired" role="status">
          <span>
            <b>{words.expiry.title}.</b> {words.expiry.line}
          </span>
        </p>
      ) : (
        <p className="ck-note sl-until">{words.expiry.until(time)}</p>
      )}

      {(review.confirmImpact !== null || review.confirmMoved !== null) && (
        <section className="sl-confirms" aria-labelledby="sl-confirms-h">
          <h3 id="sl-confirms-h">{words.confirmHeading}</h3>
          {review.confirmImpact !== null && (
            <label className="sh-option">
              <input type="checkbox" checked={state.accepted.impact} aria-disabled={expired} onChange={(event) => onAccept('impact', event.target.checked)} />
              <span>{review.confirmImpact}</span>
            </label>
          )}
          {review.confirmMoved !== null && (
            <label className="sh-option">
              <input type="checkbox" checked={state.accepted.moved} aria-disabled={expired} onChange={(event) => onAccept('moved', event.target.checked)} />
              <span>{review.confirmMoved}</span>
            </label>
          )}
        </section>
      )}

      <div className="sh-facts">
        <section>
          <h3>{words.will}</h3>
          <ul>
            {words.willLines(amount, symbol, least).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <section>
          <h3>{words.willNot}</h3>
          <ul>
            {words.willNotLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
