'use client';

// The close review, the run and its receipt, in one sheet (SPEC 4.4, 4.7). What is confirmed is the very review object that was
// shown. The stages are those the executor reports, and no others. Nothing here retries: every new attempt is the reader's own.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { ReviewResult } from '@client/action-controller';
import type { CloseFlow } from '@client/close-flow';
import type { ViewRow } from '@client/wallet-view';
import { shortAddress } from '@core/address';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import type { Receipt } from '@core/receipt';
import type { ViewedWallet } from '@client/wallet/session';
import type { WalletReading } from '@core/wallet-reading';

import { Icon } from '../../landing/Icon';
import { formatSol } from '../screen/format';
import { rowName } from '../screen/Row';
import { Sheet } from '../Sheet';
import { StateCard } from '../StateCard';

import { ReceiptView } from './ReceiptView';

/** The result the reader has already put away: opening the sheet again reviews anew. */
let putAway: unknown = null;

const STAGES = ['planning', 'simulating', 'awaiting-signature', 'sending', 'confirming'] as const;

interface Props {
  readonly flow: CloseFlow;
  readonly viewed: ViewedWallet;
  readonly reading: WalletReading;
  readonly rows: readonly ViewRow[];
  /** A receipt to show instead of a review: what was found after a reload. */
  readonly receipt?: Receipt | null;
  readonly onClose: () => void;
  /** The reader is done with a run: the wallet on screen is out of date. */
  readonly onDone: () => void;
  readonly onShare: (receipt: Receipt) => void;
}

export function CloseSheet({ flow, viewed, reading, rows, receipt, onClose, onDone, onShare }: Props) {
  const { controller } = flow;
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [prepared, setPrepared] = useState<ReviewResult | 'failed' | null>(null);
  const confirmed = useRef(false);

  const prepare = useCallback(async () => {
    putAway = controller.getState().result;
    confirmed.current = false;
    setPrepared(null);
    try {
      setPrepared(await controller.prepare(viewed));
    } catch {
      setPrepared('failed');
    }
  }, [controller, viewed]);

  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || receipt) return;
    asked.current = true;
    const { phase, result } = controller.getState();
    // A run under way, or one not yet seen to its end, is shown as it is.
    if (phase === 'running' || phase === 'preparing' || (phase === 'finished' && result !== putAway)) return;
    queueMicrotask(() => void prepare());
  }, [controller, prepare, receipt]);

  const running = state.phase === 'running';
  const result = state.phase === 'finished' && state.result !== putAway ? state.result : null;
  const shownReceipt = receipt ?? result?.receipt ?? null;
  const review = !running && !result && prepared !== null && prepared !== 'failed' && prepared.kind === 'offer' ? prepared.review : null;

  const confirm = () => {
    if (!review || confirmed.current) return;
    confirmed.current = true;
    void controller.confirm(review).catch(() => setPrepared('failed'));
  };
  const finish = () => {
    putAway = state.result;
    onClose();
    if (result?.receipt) onDone();
  };

  const nameOf = (mint: string): string => {
    const row = rows.find((r) => r.holding.mint === mint);
    return row ? rowName(row) : CLOSE_SCREEN.token(shortAddress(mint));
  };
  const account = (address: string) => reading.accounts.find((a) => a.address === address);

  let body;
  let footer;
  if (shownReceipt) {
    body = (
      <div role="status">
        <ReceiptView flow={flow} receipt={shownReceipt} onShare={() => onShare(shownReceipt)} />
      </div>
    );
    footer = (
      <button type="button" className="btn btn-primary" onClick={finish}>
        {CLOSE_SCREEN.done}
      </button>
    );
  } else if (result) {
    // Nothing was signed: the engine says why, and whether anything was sent.
    body = (
      <div role="status">
        <StateCard id="ck-notsent" tone="care" icon="alert" title={CLOSE_SCREEN.notSentTitle} line={result.explanation} />
      </div>
    );
    footer = (
      <>
        <button type="button" className="btn btn-primary" onClick={() => void prepare()}>
          {CLOSE_SCREEN.reviewAgain}
        </button>
        <button type="button" className="btn" onClick={finish}>
          {CLOSE_SCREEN.close}
        </button>
      </>
    );
  } else if (running) {
    const at = STAGES.indexOf(state.stage as (typeof STAGES)[number]);
    body = (
      <div className="sh-run">
        <ol className="sh-stages">
          {STAGES.map((stage, i) => (
            <li key={stage} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>
              <span className="ck-step-mark" aria-hidden="true">
                {i < at && <Icon name="tick" />}
              </span>
              <span>{CLOSE_SCREEN.stages[stage]}</span>
            </li>
          ))}
        </ol>
        {state.request && <p className="sh-request">{state.request.text}</p>}
        <p className="ck-note">{CLOSE_SCREEN.keepOpen}</p>
      </div>
    );
  } else if (prepared === 'failed') {
    body = <StateCard id="ck-check-failed" tone="care" icon="unplug" title={CLOSE_SCREEN.failedTitle} line={CLOSE_SCREEN.failedLine} />;
    footer = (
      <button type="button" className="btn btn-primary" onClick={() => void prepare()}>
        {CLOSE_SCREEN.reviewAgain}
      </button>
    );
  } else if (!prepared) {
    body = (
      <div className="sh-run" role="status">
        <p className="sh-strong">{CLOSE_SCREEN.preparing}</p>
        <p className="ck-note">{CLOSE_SCREEN.preparingNote}</p>
        {[0, 1, 2].map((i) => (
          <span key={i} className="ck-still ck-still-row" />
        ))}
      </div>
    );
  } else if (prepared.kind !== 'offer') {
    body = (
      // A refusal is the one thing said assertively.
      <div role={prepared.kind === 'cannot' ? 'alert' : 'status'}>
        <StateCard
          id="ck-noclose"
          tone={prepared.kind === 'cannot' || prepared.leftOut.length > 0 ? 'care' : 'calm'}
          icon={prepared.kind === 'cannot' || prepared.leftOut.length > 0 ? 'alert' : 'tick'}
          title={prepared.kind === 'cannot' ? CLOSE_SCREEN.cannotTitle : prepared.leftOut.length > 0 ? CLOSE_SCREEN.noneNowTitle : CLOSE_SCREEN.nothingTitle}
          line={prepared.kind === 'nothing' && prepared.leftOut.length > 0 ? CLOSE_SCREEN.noneNowLine : prepared.explanation}
        />
        <Staying leftOut={prepared.leftOut} />
      </div>
    );
    footer = (
      <button type="button" className="btn" onClick={() => void prepare()}>
        {CLOSE_SCREEN.reviewAgain}
      </button>
    );
  } else {
    const { review: shown } = prepared;
    body = (
      <>
        <div className="sh-hero">
          <p className="st-label">{CLOSE_SCREEN.net}</p>
          <p className="st-figure">
            {formatSol(shown.netLamports)} <small>SOL</small>
          </p>
        </div>
        <dl className="sh-totals">
          <div>
            <dt>{CLOSE_SCREEN.total}</dt>
            <dd>{CLOSE_SCREEN.sol(formatSol(shown.rentLamports))}</dd>
          </div>
          <div>
            <dt>{CLOSE_SCREEN.fee}</dt>
            <dd>{CLOSE_SCREEN.sol(formatSol(shown.feeLamports, 9))}</dd>
          </div>
          <div>
            <dt>{CLOSE_SCREEN.feeMost}</dt>
            <dd>{CLOSE_SCREEN.sol(formatSol(shown.maxFeeLamports, 9))}</dd>
          </div>
        </dl>
        <div className="sh-facts">
          <section>
            <h3>{CLOSE_SCREEN.will}</h3>
            <ul>
              {/* The engine's first two lines say what the rows above say: the sum held and the fees. */}
              {[...CLOSE_SCREEN.willLines, ...shown.lines.slice(2)].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
          <section>
            <h3>{CLOSE_SCREEN.willNot}</h3>
            <ul>
              {CLOSE_SCREEN.willNotLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        </div>
        <h3 className="sh-h">{CLOSE_SCREEN.accounts(shown.accounts.length)}</h3>
        <ul className="sh-accounts">
          {shown.accounts.map((address) => {
            const held = account(address);
            return (
              <li key={address}>
                <span>
                  <b>{held?.mint ? nameOf(held.mint) : CLOSE_SCREEN.account(shortAddress(address))}</b>
                  <small>{CLOSE_SCREEN.account(shortAddress(address))}</small>
                </span>
                <span className="sh-amount">{held?.lamports !== undefined && held?.lamports !== null ? CLOSE_SCREEN.sol(formatSol(held.lamports, 6)) : ''}</span>
              </li>
            );
          })}
        </ul>
        <Staying leftOut={shown.leftOut} />
      </>
    );
    footer = (
      <>
        {shown.permission.allowed ? (
          <button type="button" className="btn btn-primary sh-confirm" onClick={confirm}>
            {shown.button}
          </button>
        ) : (
          <p className="ck-note">{shown.permission.explanation}</p>
        )}
        <button type="button" className="btn" onClick={onClose}>
          {CLOSE_SCREEN.cancel}
        </button>
      </>
    );
  }

  return (
    <Sheet id="ck-close" title={shownReceipt ? CLOSE_SCREEN.receipt.title : CLOSE_SCREEN.title} closeLabel={CLOSE_SCREEN.close} onClose={shownReceipt || result ? finish : onClose} {...(footer ? { footer } : {})}>
      {body}
    </Sheet>
  );
}

function Staying({ leftOut }: { readonly leftOut: readonly { readonly account: string; readonly reason: string }[] }) {
  if (leftOut.length === 0) return null;
  return (
    <details className="sh-staying" open={leftOut.length <= 4}>
      <summary>{CLOSE_SCREEN.staying(leftOut.length)}</summary>
      <ul className="sh-accounts">
        {leftOut.map(({ account, reason }) => (
          <li key={account}>
            <span>
              <b>{CLOSE_SCREEN.account(shortAddress(account))}</b>
              <small>{reason}</small>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
