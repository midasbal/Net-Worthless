'use client';

// Burning, in one sheet (SPEC 4.5, 8.4): the gate's answers token by token, ticks made by hand, a review with the typed
// confirmations, the run, and what came of it. The controller decides everything; what it gives back is what is drawn.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { BurnReview, BurnScreen } from '@client/burn-controller';
import type { BurnFlow } from '@client/burn-flow';
import type { CloseFlow } from '@client/close-flow';
import type { ViewedWallet } from '@client/wallet/session';
import type { ViewRow } from '@client/wallet-view';
import { shortAddress, type Mint } from '@core/address';
import { BURN_TEXT } from '@core/copy/burn';
import { BURN_SCREEN } from '@core/copy/burn-screen';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import type { Receipt } from '@core/receipt';
import type { WalletReading } from '@core/wallet-reading';

import { ReceiptView } from '../close/ReceiptView';
import { RunPanel } from '../close/RunPanel';
import { formatSol, tokenAmount } from '../screen/format';
import { Sheet } from '../Sheet';
import { StateCard } from '../StateCard';

import { Candidate, nameOf } from './Candidate';
import { Review } from './Review';

/** The result already put away: opening the sheet again starts anew. */
let putAway: unknown = null;

interface Props {
  readonly burn: BurnFlow;
  readonly flow: CloseFlow;
  readonly viewed: ViewedWallet;
  /** What the screen read and quoted when the sheet was opened. */
  readonly screen: BurnScreen;
  readonly reading: WalletReading;
  readonly rows: readonly ViewRow[];
  /** The empty accounts that can be closed. */
  readonly empties: { readonly accounts: number; readonly lamports: bigint };
  readonly onClose: () => void;
  readonly onDone: () => void;
  readonly onShare: (receipt: Receipt) => void;
}

const NOTHING_TYPED: ReadonlyMap<Mint, string> = new Map();

export function BurnSheet({ burn, flow, viewed, screen, reading, rows, empties, onClose, onDone, onShare }: Props) {
  const { controller } = burn;
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [review, setReview] = useState<BurnReview | null>(null);
  const [typed, setTyped] = useState(NOTHING_TYPED);
  const [mismatched, setMismatched] = useState<ReadonlySet<Mint>>(new Set());
  const [failed, setFailed] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const confirmed = useRef(false);
  /** The screen as it was when the sheet opened: the step is about that, not about a list that changes under it. */
  const [opened] = useState(screen);

  const start = useCallback(async () => {
    putAway = controller.getState().result;
    setReview(null);
    setFailed(false);
    setSaid(null);
    try {
      controller.open(viewed, opened);
      await controller.check();
    } catch {
      setFailed(true);
    }
  }, [controller, viewed, opened]);

  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const { phase, result } = controller.getState();
    // A run or a check under way, or a run not yet seen to its end, is shown as it is.
    if (phase === 'running' || phase === 'checking' || (phase === 'finished' && result !== putAway)) return;
    queueMicrotask(() => void start());
  }, [controller, start]);

  const running = state.phase === 'running';
  const result = state.phase === 'finished' && state.result !== putAway ? state.result : null;
  const reviewing = !running && !result && review !== null && state.phase === 'review' ? review : null;
  const locked = state.reviewing || state.phase === 'checking';
  const ticked = state.rows.filter((r) => r.ticked);
  const offered = state.rows.filter((r) => r.state === 'offered');
  const kept = state.rows.filter((r) => r.state === 'kept' || r.state === 'sellable');
  const waiting = state.rows.filter((r) => r.state === 'not-checked');

  const amountOf = (mint: string) => {
    const shown = rows.find((r) => r.holding.mint === mint)?.holding.shown;
    return shown ? tokenAmount(shown.value) : null;
  };
  const rentOf = (mint: string) => reading.accounts.filter((a) => a.mint === mint).reduce((n, a) => n + (a.lamports ?? 0n), 0n);

  const openReview = async () => {
    if (ticked.length === 0 || locked) return;
    setSaid(null);
    try {
      const answer = await controller.review();
      if (answer.kind === 'nothing') return setSaid(answer.explanation);
      // Each review starts with empty fields: nothing typed is carried over.
      setTyped(NOTHING_TYPED);
      setMismatched(new Set());
      confirmed.current = false;
      setReview(answer.review);
    } catch {
      setFailed(true);
    }
  };

  const confirm = () => {
    if (!reviewing || confirmed.current) return;
    confirmed.current = true;
    void controller
      .confirm(reviewing, typed)
      .then((answer) => {
        if (answer.mismatched.length > 0) {
          // Nothing was signed and the same review stands: the fields that did not match say so.
          confirmed.current = false;
          setMismatched(new Set(answer.mismatched));
        } else if (controller.getState().phase !== 'finished') {
          // Refused before anything ran (out of date, switched off, another account): back to the list, with why.
          setReview(null);
          setSaid(answer.explanation);
        }
      })
      .catch(() => setFailed(true));
  };

  const finish = () => {
    putAway = controller.getState().result;
    onClose();
    if (result?.receipt) onDone();
  };

  const card = (row: (typeof state.rows)[number]) => (
    <Candidate key={row.mint} row={row} verdict={state.checks.get(row.mint)} amount={amountOf(row.mint)} rentLamports={rentOf(row.mint)} series={burn.series(row.mint)} locked={locked} onTick={(on) => controller.tick(row.mint, on)} />
  );
  // A receipt lists what is still there with each reason; beside one, this list is for a partial result only. A reason that is
  // the whole run's is said once, above.
  const notBurned = result && result.kept.length > 0 && (!result.receipt || result.kind === 'partial') && (
    <>
      <h3 className="sh-h">{BURN_SCREEN.keptTitle}</h3>
      <ul className="sh-accounts">
        {result.kept.map(({ mint, reason }) => (
          <li key={mint}>
            <span>
              <b>{nameOf(state.rows.find((r) => r.mint === mint) ?? { name: null, unlisted: true, mint })}</b>
              {/* Unlisted tokens share one name: the address says which. */}
              <small className="ck-figure">{shortAddress(mint)}</small>
              {reason !== result.explanation && <small>{reason}</small>}
            </span>
          </li>
        ))}
      </ul>
    </>
  );

  let title: string = BURN_SCREEN.title;
  let body;
  let footer;
  if (running) {
    title = BURN_SCREEN.runTitle;
    body = <RunPanel stage={state.stage} request={state.request?.text ?? null} />;
  } else if (result) {
    if (result.receipt) title = CLOSE_SCREEN.receipt.title;
    body = (
      <div role="status">
        {result.receipt ? (
          <ReceiptView flow={flow} receipt={result.receipt} onShare={() => onShare(result.receipt as Receipt)} />
        ) : (
          <StateCard id="ck-noburn" tone="care" icon="alert" title={BURN_SCREEN.nothingTitle} line={result.explanation === BURN_TEXT.nothingBurned ? BURN_SCREEN.whyBelow : result.explanation} />
        )}
        {notBurned}
      </div>
    );
    footer = (
      <>
        <button type="button" className="btn btn-primary" onClick={finish}>
          {BURN_SCREEN.done}
        </button>
        {!result.receipt && (
          <button type="button" className="btn" onClick={() => void start()}>
            {BURN_SCREEN.again}
          </button>
        )}
      </>
    );
  } else if (failed) {
    body = <StateCard id="ck-burn-failed" tone="care" icon="unplug" title={BURN_SCREEN.failedTitle} line={BURN_SCREEN.failedLine} />;
    footer = (
      <button type="button" className="btn btn-primary" onClick={() => void start()}>
        {BURN_SCREEN.again}
      </button>
    );
  } else if (reviewing) {
    title = BURN_SCREEN.reviewTitle;
    body = <Review review={reviewing} typed={typed} mismatched={mismatched} onType={(mint, text) => setTyped((all) => new Map(all).set(mint, text))} />;
    footer = (
      <>
        {reviewing.permission.allowed ? (
          <button type="button" className="btn bn-confirm" onClick={confirm}>
            {BURN_SCREEN.confirm(reviewing.items.length)}
          </button>
        ) : (
          <p className="ck-note">{reviewing.permission.explanation}</p>
        )}
        <button type="button" className="btn" onClick={() => setReview(null)}>
          {BURN_SCREEN.back}
        </button>
      </>
    );
  } else {
    const nothingAtAll = state.phase === 'choosing' && state.rows.length === 0;
    // Switched off while it was open: every row says so, and nothing is concluded about any market.
    const off = state.rows.length > 0 && state.rows.every((r) => r.text === FALLBACK_TEXT.burnOff);
    const noneFound = state.phase === 'choosing' && offered.length === 0 && state.checks.size > 0 && !off;
    body = (
      <>
        <ul className="bn-explains">
          {BURN_TEXT.explains.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="bn-progress" role="status">
          {state.progress ? (
            <>
              <b>{BURN_SCREEN.checking(state.progress.done, state.progress.total)}</b>
              <small>{BURN_SCREEN.askingTwo}</small>
              <svg className="ck-progress" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
                <rect width={(state.progress.done / Math.max(1, state.progress.total)) * 100} height="1" />
              </svg>
            </>
          ) : (
            state.checks.size > 0 && <b>{BURN_SCREEN.checked(offered.length, state.checks.size)}</b>
          )}
        </div>
        {said !== null && <p className="ck-banner">{said}</p>}
        {nothingAtAll && <StateCard id="ck-burn-none" tone="calm" icon="inbox" title={BURN_SCREEN.noneHere.title} line={BURN_SCREEN.noneHere.line} />}
        {/* While the check runs, rows only join the end of one list and nothing stands below them, so nothing is pushed about. */}
        {state.phase === 'checking' && <ul className="bn-list">{state.rows.filter((r) => r.state !== 'not-checked').map(card)}</ul>}
        {off && <p className="ck-banner">{FALLBACK_TEXT.burnOff}</p>}
        {noneFound && <StateCard id="ck-burn-nomatch" tone="calm" icon="tick" title={BURN_SCREEN.noneFound.title} line={BURN_SCREEN.noneFound.line} />}
        {state.phase !== 'checking' && offered.length > 0 && (
          <>
            <h3 className="sh-h">{BURN_SCREEN.group.offered}</h3>
            <ul className="bn-list">{offered.map(card)}</ul>
          </>
        )}
        {state.phase !== 'checking' && kept.length > 0 && (
          <details className="sh-staying" open={offered.length === 0}>
            <summary>
              {BURN_SCREEN.group.kept} ({kept.length})
            </summary>
            <ul className="bn-list">{kept.map(card)}</ul>
          </details>
        )}
        {state.phase !== 'checking' && waiting.length > 0 && (
          <details className="sh-staying">
            <summary>
              {BURN_SCREEN.group.waiting} ({waiting.length})
            </summary>
            <ul className="bn-list">{waiting.slice(0, 30).map(card)}</ul>
          </details>
        )}
        {state.phase === 'choosing' && waiting.length > 0 && state.checks.size > 0 && (
          <div className="bn-next">
            <button type="button" className="ck-small-button" onClick={() => void start()}>
              {BURN_SCREEN.next}
            </button>
            <p className="ck-note">{BURN_SCREEN.nextNote}</p>
          </div>
        )}
        {state.phase === 'choosing' && empties.accounts > 0 && offered.length > 0 && (
          <label className="sh-option bn-empties">
            <input type="checkbox" checked={state.emptiesTicked} aria-disabled={locked} onChange={(event) => !locked && controller.tickEmpties(event.target.checked)} />
            <span>{BURN_SCREEN.empties(empties.accounts, formatSol(empties.lamports))}</span>
          </label>
        )}
      </>
    );
    footer = (
      <>
        {offered.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => void openReview()} aria-disabled={ticked.length === 0 || locked}>
            {state.reviewing ? BURN_SCREEN.preparing : BURN_SCREEN.review(ticked.length)}
          </button>
        )}
        <button type="button" className="btn" onClick={onClose}>
          {offered.length > 0 ? BURN_SCREEN.cancel : BURN_SCREEN.close}
        </button>
      </>
    );
  }

  return (
    <Sheet id="ck-burn" title={title} closeLabel={BURN_SCREEN.close} onClose={result ? finish : onClose} {...(footer ? { footer } : {})}>
      {body}
    </Sheet>
  );
}
