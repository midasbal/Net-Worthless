'use client';

// Selling one token, in one sheet (SPEC 4.6): a fresh review with the stages it really has, the second confirmations the price
// calls for, the run, and what came of it. The screen model decides everything; what it gives back is what is drawn.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import type { CloseFlow } from '@client/close-flow';
import type { SaleRequest } from '@client/sale-controller';
import type { SaleFlow } from '@client/sale-flow';
import type { SaleStage } from '@client/sale-controller';
import type { SaleScreenState } from '@client/sale-screen';
import type { ViewedWallet } from '@client/wallet/session';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import { SALE_BLOCKED_MESSAGE } from '@core/copy/run';
import { SALE_SCREEN } from '@core/copy/sale-screen';
import type { Receipt } from '@core/receipt';
import { fromBaseUnits } from '@core/money';

import { ReceiptView } from '../close/ReceiptView';
import { RunPanel } from '../close/RunPanel';
import { formatSol, tokenAmount } from '../screen/format';
import { Sheet } from '../Sheet';
import { StateCard } from '../StateCard';
import { Icon } from '../../landing/Icon';

import { SaleReview } from './SaleReview';

/** What the reader chose to sell: the request the engine takes, and the names its sentences and this sheet use. */
export interface SaleTarget {
  readonly request: SaleRequest;
  readonly name: string;
  readonly symbol: string;
}

/** The result already put away: opening the sheet again starts anew. */
let putAway: unknown = null;

interface Props {
  readonly sale: SaleFlow;
  readonly flow: CloseFlow;
  readonly viewed: ViewedWallet;
  readonly target: SaleTarget;
  readonly onClose: () => void;
  readonly onDone: () => void;
  readonly onShare: (receipt: Receipt) => void;
  /** Closing empty accounts, as the close step's own review: the one a sale emptied, or those that would cover its fee. */
  readonly onCloseAccounts: (accounts: readonly string[]) => void;
}

const STEPS = ['account', 'quote', 'build', 'check'] as const;

function Preparing({ progress }: { readonly progress: SaleStage | null }) {
  const at = progress ? STEPS.indexOf(progress.step) : 0;
  return (
    <div className="sh-run" role="status">
      <p className="sh-strong">{SALE_SCREEN.preparing}</p>
      <p className="ck-note">{SALE_SCREEN.preparingNote}</p>
      <ol className="sh-stages">
        {STEPS.map((step, i) => (
          <li key={step} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>
            <span className="ck-step-mark" aria-hidden="true">
              {i < at && <Icon name="tick" />}
            </span>
            <span>{SALE_SCREEN.steps[step]}</span>
          </li>
        ))}
      </ol>
      {/* Held whether or not there is a second try, so that the list above never moves. */}
      <p className="sl-second" data-empty={progress?.attempt === 2 ? undefined : ''}>
        {SALE_SCREEN.secondTry}
      </p>
    </div>
  );
}

export function SaleSheet({ sale, flow, viewed, target, onClose, onDone, onShare, onCloseAccounts }: Props) {
  const { screen } = sale;
  const state = useSyncExternalStore(screen.subscribe, screen.getState, screen.getState);
  const { request, name, symbol } = target;
  const { holding } = request;
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const { phase, result } = screen.getState();
    // A sale under way, or one not yet seen to its end, is shown as it is.
    if (phase === 'running' || phase === 'preparing' || (phase === 'finished' && result !== putAway)) return;
    queueMicrotask(() => void screen.open(viewed, request));
  }, [screen, viewed, request]);

  // After a new quote for another slippage, the focus returns to the choice that was made.
  const chose = useRef(false);
  useEffect(() => {
    if (state.phase === 'review' && chose.current) {
      chose.current = false;
      document.querySelector<HTMLInputElement>('input[name="sale-slippage"]:checked')?.focus();
    }
  }, [state.phase, state.review]);

  const leave = useCallback(() => {
    screen.reset();
    onClose();
  }, [screen, onClose]);
  const finish = () => {
    putAway = screen.getState().result;
    const receipt = state.result?.receipt ?? null;
    screen.reset();
    onClose();
    if (receipt) onDone();
  };

  const amountOf = (raw: bigint) => (holding.decimals === null ? raw.toString() : tokenAmount(fromBaseUnits(raw, holding.decimals)));
  let title: string = SALE_SCREEN.title(name);
  let body = <Preparing progress={null} />;
  let footer;

  if (state.phase === 'running' && state.progress !== null) {
    body = <Preparing progress={state.progress} />;
  } else if (state.phase === 'running') {
    title = SALE_SCREEN.run.title;
    const amount = state.review ? amountOf(state.review.amount) : '';
    body = <RunPanel stage={state.stage} request={state.stage === 'awaiting-signature' ? SALE_SCREEN.run.asking(amount, symbol) : null} />;
  } else if (state.phase === 'preparing' || state.phase === 'idle') {
    body = <Preparing progress={state.progress} />;
    footer = (
      <button type="button" className="btn" onClick={leave}>
        {SALE_SCREEN.cancel}
      </button>
    );
  } else if (state.phase === 'failed') {
    body = <StateCard id="ck-sale-failed" tone="care" icon="unplug" title={SALE_SCREEN.failed.title} line={SALE_SCREEN.failed.line} />;
    footer = (
      <>
        <button type="button" className="btn btn-primary" onClick={() => void screen.renew()}>
          {SALE_SCREEN.failed.again}
        </button>
        <button type="button" className="btn" onClick={leave}>
          {SALE_SCREEN.close}
        </button>
      </>
    );
  } else if (state.phase === 'refused' && state.refused) {
    const { refused } = state;
    const blocked = refused.explanation === SALE_BLOCKED_MESSAGE;
    body = (
      <div role="status">
        <StateCard
          id="ck-sale-refused"
          tone={blocked ? 'refused' : 'care'}
          icon={blocked ? 'alert' : refused.lowSol ? 'coin' : 'question'}
          title={blocked ? SALE_SCREEN.refused.blocked : refused.lowSol ? SALE_SCREEN.refused.needsSol : refused.kind === 'not-offered' ? SALE_SCREEN.refused.notOffered : SALE_SCREEN.refused.notSold}
          line={refused.explanation}
        />
        {blocked && refused.attempts && (
          <section className="sl-evidence">
            <h3 className="sh-h">{SALE_SCREEN.refused.evidence}</h3>
            <ul className="sh-accounts">
              {refused.attempts.map((attempt, i) => (
                <li key={i}>
                  <span>
                    <b>{SALE_SCREEN.refused.attempt(i + 1)}</b>
                    <small>{attempt.reason === 'violation' ? SALE_SCREEN.refused.violation : SALE_SCREEN.refused.error}</small>
                    {attempt.codes.length > 0 && (
                      <small>
                        {SALE_SCREEN.refused.codes}: <code className="ck-figure">{attempt.codes.join(', ')}</code>
                      </small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="ck-note">{SALE_SCREEN.refused.noFallback}</p>
          </section>
        )}
        {refused.closeFirst && (
          <section className="sl-closefirst">
            <button type="button" className="btn" onClick={() => onCloseAccounts(refused.closeFirst!.accounts)}>
              {SALE_SCREEN.refused.closeFirst(refused.closeFirst.accounts.length)}
            </button>
            <p className="ck-note">{SALE_SCREEN.refused.closeFirstNote}</p>
          </section>
        )}
      </div>
    );
    footer = (
      <>
        {refused.kind === 'not-sold' && (
          <button type="button" className="btn btn-primary" onClick={() => void screen.renew()}>
            {SALE_SCREEN.refused.tryAgain}
          </button>
        )}
        <button type="button" className="btn" onClick={leave}>
          {SALE_SCREEN.close}
        </button>
      </>
    );
  } else if (state.phase === 'finished' && state.result && state.result !== putAway) {
    const { result } = state;
    const receipt = result.receipt;
    title = receipt ? CLOSE_SCREEN.receipt.title : title;
    body = (
      <div role="status">
        {receipt ? (
          <ReceiptView flow={flow} receipt={receipt} onShare={() => onShare(receipt)} names={new Map([[holding.mint, symbol]])} />
        ) : (
          <StateCard id="ck-sale-end" tone={result.outcome === 'refused' || result.outcome === 'failed' ? 'refused' : 'care'} icon={result.outcome === 'not-signed' ? 'question' : 'alert'} title={endTitle(result)} line={result.explanation} />
        )}
        {result.closeOffer && (
          <section className="sl-closefirst">
            <h3 className="sh-h">{SALE_SCREEN.result.closeTitle}</h3>
            {result.lines.map((line) => (
              <p key={line} className="ck-note">
                {line}
              </p>
            ))}
            <button type="button" className="btn" onClick={() => onCloseAccounts([result.closeOffer!.account])}>
              {SALE_SCREEN.result.closeButton(formatSol(result.closeOffer.rentLamports, 8))}
            </button>
            <p className="ck-note">{SALE_SCREEN.result.closeNote}</p>
          </section>
        )}
      </div>
    );
    footer = (
      <>
        <button type="button" className="btn btn-primary" onClick={finish}>
          {SALE_SCREEN.done}
        </button>
        {!receipt && (
          <button type="button" className="btn" onClick={() => void screen.open(viewed, request)}>
            {SALE_SCREEN.result.again}
          </button>
        )}
      </>
    );
  } else if (state.review) {
    const review = state.review;
    const needs = (review.confirmImpact !== null && !state.accepted.impact) || (review.confirmMoved !== null && !state.accepted.moved);
    body = (
      <SaleReview
        review={review}
        state={state}
        amount={amountOf(review.amount)}
        name={name}
        symbol={symbol}
        onSlippage={(bps) => {
          chose.current = true;
          void screen.setSlippage(bps);
        }}
        onAccept={screen.accept}
      />
    );
    footer = (
      <>
        {!review.permission.allowed ? (
          <p className="ck-note">{review.permission.explanation}</p>
        ) : state.expired ? (
          <button type="button" className="btn btn-primary sl-confirm" onClick={() => void screen.renew()}>
            {SALE_SCREEN.expiry.renew}
          </button>
        ) : (
          <>
            <button type="button" className="btn sl-confirm" onClick={() => void screen.confirm()} aria-disabled={needs}>
              {SALE_SCREEN.sell(amountOf(review.amount), symbol)}
            </button>
            {needs && <p className="ck-note">{SALE_SCREEN.confirmFirst}</p>}
          </>
        )}
        <button type="button" className="btn" onClick={leave}>
          {SALE_SCREEN.cancel}
        </button>
      </>
    );
  }

  return (
    <Sheet id="ck-sale" title={title} closeLabel={SALE_SCREEN.close} onClose={state.phase === 'finished' ? finish : leave} {...(footer ? { footer } : {})}>
      {body}
    </Sheet>
  );
}

/** What a sale that has no receipt came to, titled by what happened to the transaction and never by the engine's `kind`. */
function endTitle(result: Extract<SaleScreenState['result'], object>): string {
  switch (result.outcome) {
    case 'not-signed':
      return SALE_SCREEN.result.declined;
    case 'refused':
      return SALE_SCREEN.result.refused;
    case 'held':
      return SALE_SCREEN.result.held;
    case 'failed':
      return SALE_SCREEN.result.failed;
    case 'expired':
      return SALE_SCREEN.result.expired;
    case 'unresolved':
      return SALE_SCREEN.result.unresolved;
    default:
      return SALE_SCREEN.result.declined;
  }
}
