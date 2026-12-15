'use client';

// What will be destroyed, read before anything is signed. Where the engine asks for typing, the full token address is shown and
// the field starts empty; what is typed lives only while this screen does.
import { shortAddress } from '@core/address';
import type { BurnReview } from '@client/burn-controller';
import type { Mint } from '@core/address';
import { BURN_TEXT } from '@core/copy/burn';
import { BURN_SCREEN } from '@core/copy/burn-screen';
import { VIEW_TEXT } from '@core/copy/wallet-screen';
import { formatUsd } from '@core/money';

import { formatSol } from '../screen/format';

interface Props {
  readonly review: BurnReview;
  readonly typed: ReadonlyMap<Mint, string>;
  readonly mismatched: ReadonlySet<Mint>;
  readonly onType: (mint: Mint, text: string) => void;
}

export function Review({ review, typed, mismatched, onType }: Props) {
  // The engine's last line is SPEC 8.4's confirmation: it stands first and apart. The others say what closes first and the fees.
  const warning = review.lines.at(-1);
  const facts = review.lines.slice(0, -1);
  return (
    <div className="bn-review">
      <h3 className="bn-h">{BURN_SCREEN.destroyed(review.items.length)}</h3>
      <p className="bn-warning">{warning}</p>
      <ul className="bn-items">
        {review.items.map((item) => {
          const name = item.name ?? (item.unlisted ? VIEW_TEXT.unlistedName : shortAddress(item.mint));
          const id = `bn-typed-${item.mint}`;
          const wrong = mismatched.has(item.mint);
          return (
            <li key={item.mint}>
              <div className="bn-item">
                <span className="bn-name">
                  <b>{name}</b>
                  <small>
                    <span className="ck-figure">{item.amount}</span> {item.symbol ?? shortAddress(item.mint)} · {item.valueUsd ? BURN_SCREEN.value(formatUsd(item.valueUsd, 'half-up')) : BURN_SCREEN.noValue}
                  </small>
                </span>
                <span className="sh-amount">{BURN_SCREEN.deposit(formatSol(item.rentLamports, 6))}</span>
              </div>
              {item.warning !== null && <p className="bn-text">{item.warning}</p>}
              {item.ask !== null && (
                <div className="bn-typed" data-wrong={wrong ? '' : undefined}>
                  <p className="bn-mint">
                    <span>{BURN_SCREEN.mint}</span> <code>{item.mint}</code>
                  </p>
                  <label htmlFor={id}>{item.ask}</label>
                  <input id={id} type="text" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} value={typed.get(item.mint) ?? ''} aria-invalid={wrong} {...(wrong ? { 'aria-describedby': `${id}-wrong` } : {})} onChange={(event) => onType(item.mint, event.target.value)} />
                  {wrong && (
                    <p className="bn-wrong" id={`${id}-wrong`} role="alert">
                      {BURN_SCREEN.typed}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="bn-requests">{BURN_TEXT.requests(review.walletRequests)}</p>
      <div className="sh-facts">
        <section>
          <h3>{BURN_SCREEN.will}</h3>
          <ul>
            {[...BURN_SCREEN.willLines, ...facts].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <section>
          <h3>{BURN_SCREEN.willNot}</h3>
          <ul>
            {BURN_SCREEN.willNotLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
