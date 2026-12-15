'use client';

// The receipt, from the network's record (SPEC 4.7). Its headline is the receipt's own status; both totals carry their
// definitions; a link is made only where the receipt has an explorer address for a signature.
import { useState } from 'react';

import type { CloseFlow } from '@client/close-flow';
import { shortAddress } from '@core/address';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import { SALE_SCREEN } from '@core/copy/sale-screen';
import { LINK_LABEL } from '@core/copy/evidence';
import { linkTo } from '@core/links';
import { fromBaseUnits } from '@core/money';
import type { Receipt } from '@core/receipt';

import { formatSol, tokenAmount } from '../screen/format';
import { StateCard } from '../StateCard';

const words = CLOSE_SCREEN.receipt;
const signed = (lamports: bigint) => `${lamports < 0n ? '-' : '+'}${formatSol(lamports < 0n ? -lamports : lamports, 9)}`;

/** What a landed sale paid against what it was quoted and what it could not go under: said as it was, never smoothed. */
function paidLine(paid: bigint, quoted: bigint, least: bigint): string {
  const [p, q, l] = [formatSol(paid, 9), formatSol(quoted, 9), formatSol(least, 9)];
  if (paid > quoted) return SALE_SCREEN.result.aboveQuote(p, q);
  if (paid === quoted) return SALE_SCREEN.result.atQuote(p);
  return paid >= least ? SALE_SCREEN.result.belowQuote(p, q, l) : SALE_SCREEN.result.belowLeast(p, q);
}

/** `names`: a token's own name where the receipt has none (a sale knows what it sold). */
export function ReceiptView({ flow, receipt, onShare, names }: { readonly flow: CloseFlow; readonly receipt: Receipt; readonly onShare: () => void; readonly names?: ReadonlyMap<string, string> }) {
  const [forgotten, setForgotten] = useState<'kept' | 'forgotten' | 'blocked'>('kept');
  const complete = receipt.status === 'complete';
  const burned = receipt.transactions.filter((t) => t.outcome === 'confirmed').flatMap((t) => t.burned);
  const sales = receipt.transactions.filter((t) => t.outcome === 'confirmed' && t.sold.length > 0);
  const paid = sales.reduce((n, t) => n + (t.received?.lamports ?? 0n), 0n);
  const anySale = receipt.transactions.some((t) => t.purpose === 'swap');
  const read = sales.length > 0 && sales.every((t) => t.received !== null);
  return (
    <div className="sh-receipt">
      <StateCard id="ck-receipt" tone={complete ? 'calm' : receipt.status === 'nothing' ? 'refused' : 'care'} icon={complete ? 'tick' : receipt.status === 'unknown' ? 'clock' : 'alert'} title={receipt.headline}>
        {read && (
          <div className="st-hero">
            <p className="st-label">{SALE_SCREEN.result.paid}</p>
            <p className="st-figure">
              {formatSol(paid, 9)} <small>SOL</small>
            </p>
            {sales.length === 1 && sales[0]!.quoted !== null && sales[0]!.received !== null && <p className="st-meta">{paidLine(sales[0]!.received.lamports, sales[0]!.quoted.lamports, sales[0]!.quoted.minimumLamports)}</p>}
          </div>
        )}
        {receipt.closedAccounts > 0 && (
          <div className="st-hero">
            <p className="st-label">{words.gross}</p>
            <p className="st-figure">
              {formatSol(receipt.grossReturnedLamports)} <small>SOL</small>
            </p>
            <p className="st-meta">{words.closed(receipt.closedAccounts)}</p>
          </div>
        )}
      </StateCard>
      {!receipt.figuresComplete && <p className="ck-banner">{words.incomplete}</p>}
      <dl className="sh-totals">
        {receipt.closedAccounts > 0 || !anySale ? (
          <div>
            <dt>{words.gross}</dt>
            <dd>{CLOSE_SCREEN.sol(formatSol(receipt.grossReturnedLamports, 9))}</dd>
          </div>
        ) : null}

        <div>
          <dt>{words.net}</dt>
          <dd>{CLOSE_SCREEN.sol(signed(receipt.netChangeLamports))}</dd>
        </div>
      </dl>
      {(receipt.closedAccounts > 0 || !anySale) && <p className="ck-note">{receipt.definitions.gross}</p>}
      {sales.flatMap((t) => (t.received?.note ? [t.received.note] : [])).map((note) => (
        <p key={note} className="ck-note">
          {note}
        </p>
      ))}
      <p className="ck-note">{receipt.definitions.net}</p>
      {burned.length > 0 && (
        <>
          <h3 className="sh-h">{words.burned}</h3>
          <ul className="sh-accounts">
            {burned.map((token) => (
              <li key={token.account}>
                <span>
                  <b>{token.symbol ?? CLOSE_SCREEN.token(shortAddress(token.mint))}</b>
                  <small>{CLOSE_SCREEN.account(shortAddress(token.account))}</small>
                </span>
                <span className="sh-amount">{tokenAmount(fromBaseUnits(token.rawAmount, token.decimals))}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {sales.length > 0 && (
        <>
          <h3 className="sh-h">{SALE_SCREEN.result.sold}</h3>
          <ul className="sh-accounts">
            {sales.flatMap((t) => t.sold).map((token) => (
              <li key={token.account}>
                <span>
                  <b>{token.symbol ?? names?.get(token.mint) ?? CLOSE_SCREEN.token(shortAddress(token.mint))}</b>
                  <small>{CLOSE_SCREEN.account(shortAddress(token.account))}</small>
                </span>
                <span className="sh-amount">{tokenAmount(fromBaseUnits(token.rawAmount, token.decimals))}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {receipt.transactions.length > 0 && (
        <>
          <h3 className="sh-h">{words.transactions}</h3>
          <ul className="sh-accounts">
            {receipt.transactions.map((t, i) => (
              <li key={t.signature ?? i}>
                <span>
                  <b>{words.transaction(i + 1, t.accounts.length)}</b>
                  <small>{t.explanation}</small>
                  {t.explorerUrl !== null && (
                    <a
                      // @ts-expect-error rendered only when the receipt has the address linkTo builds
                      href={linkTo('tx', t.signature)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {LINK_LABEL.tx}
                    </a>
                  )}
                </span>
                <span className="sh-outcome" data-outcome={t.outcome}>
                  {CLOSE_SCREEN.outcome[t.outcome]}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {receipt.undone !== null && receipt.undone.length > 0 && (
        <>
          <h3 className="sh-h">{words.undone}</h3>
          <ul className="sh-accounts">
            {receipt.undone.map(({ account, reason }) => (
              <li key={account}>
                <span>
                  <b>{CLOSE_SCREEN.account(shortAddress(account))}</b>
                  <small>{reason}</small>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="sh-after">
        <button type="button" className="ck-small-button" onClick={onShare}>
          {words.share}
        </button>
        <button type="button" className="ck-small-button" onClick={() => forgotten === 'kept' && void flow.forget(receipt.owner).then((done) => setForgotten(done ? 'forgotten' : 'blocked'))} aria-disabled={forgotten !== 'kept'}>
          {words.forget}
        </button>
      </div>
      <p className="ck-note" role="status">
        {forgotten === 'forgotten' ? words.forgotten : forgotten === 'blocked' ? words.forgetBlocked : ''}
      </p>
    </div>
  );
}
