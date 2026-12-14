'use client';

// One wallet on screen. This module and all it imports, the engine included, load with one import() once there is an address.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { createWalletView, IDLE_VIEW, type WalletView, type WalletViewController } from '@client/wallet-view';
import { yieldToBrowser } from '@client/yield-to-browser';
import { shortAddress } from '@core/address';
import { CHECK_TEXT } from '@core/copy/check';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import { timeOfDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import { formatUsd } from '@core/money';
import { lamportsUsd } from '@core/sellable';

import { Mark } from '../../landing/Mark';

import { Attribution } from './Attribution';
import { formatSol } from './format';
import { Holdings } from './Holdings';
import { Summary } from './Summary';

const createController = (): WalletViewController =>
  createWalletView({
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    pause: yieldToBrowser,
  });

/** What is being done now, in words that are true of it. */
function phaseLine(view: WalletView): string | null {
  const { phase, quoted } = view;
  if (view.refreshing) return VIEW_TEXT.phase.refreshing(quoted.done, quoted.total);
  if (phase === 'reading' || phase === 'idle') return VIEW_TEXT.phase.reading(view.accountsRead);
  if (phase === 'pricing') return VIEW_TEXT.phase.pricing;
  if (phase === 'quoting') return VIEW_TEXT.phase.quoting(quoted.done, quoted.total);
  if (phase === 'ready' && quoted.total > 0) return VIEW_TEXT.phase.ready(quoted.done, quoted.total);
  return null;
}

/** A wallet with nothing in it: said once, calmly, with the one figure there is. */
function Nothing({ view }: { readonly view: WalletView }) {
  const lamports = view.reading?.solLamports ?? null;
  const price = view.sol;
  return (
    <section className="ck-panel">
      <h2>{VIEW_TEXT.empty.title}</h2>
      <p>{VIEW_TEXT.empty.text}</p>
      {lamports !== null && (
        <p className="ck-panel-figure">
          {VIEW_TEXT.sol} <b>{formatSol(lamports)} SOL</b>
          {price && <span> {formatUsd(lamportsUsd(lamports, price.usd), 'down')}</span>}
        </p>
      )}
      {price && <p className="ck-note">{VIEW_TEXT.solSource(VIEW_TEXT.priceSource[price.source], timeOfDay(price.at))}</p>}
      {price?.source === 'coingecko' && <Attribution coingecko jupiter={false} />}
    </section>
  );
}

/** The shape of the screen while the chain is read: still, so that nothing moves and nothing is pretended. */
const Waiting = () => (
  <div className="ck-waiting" aria-hidden="true">
    <div className="ck-headlines">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="ck-still ck-still-figure" />
      ))}
    </div>
    {[0, 1, 2, 3, 4].map((i) => (
      <span key={i} className="ck-still ck-still-row" />
    ))}
  </div>
);

export function WalletScreen({ address }: { readonly address: string }) {
  const [controller] = useState(createController);
  const view = useSyncExternalStore(controller.subscribe, controller.view, () => IDLE_VIEW);
  useEffect(() => {
    void controller.open(address);
    return () => controller.close();
  }, [controller, address]);
  const openRecord = useCallback((mint: string) => void controller.openRecord(mint), [controller]);
  const readAgain = () => void controller.open(address);

  const { phase, reading, valuation, rows } = view;
  const line = phaseLine(view);
  const delegated = rows.filter((row) => row.delegated).length;
  const failed = view.failure ? VIEW_TEXT.failed[view.failure] : null;
  const ready = phase === 'ready';
  const nothing = ready && rows.length === 0 && view.emptyAccounts === 0;
  const announced = failed ? failed.title : ready && valuation?.couldSell.usd && valuation.listed.usd ? VIEW_TEXT.done(formatUsd(valuation.couldSell.usd, 'down'), formatUsd(valuation.listed.usd, 'half-up')) : '';

  return (
    <div className="ck-view ck-arrive">
      <h1 className="ck-title">
        <Mark heading={VIEW_TEXT.heading} />
      </h1>
      <p className="ck-meta">
        <span className="ck-address" title={address}>
          <span className="ck-address-long">{address}</span>
          <span className="ck-address-short">{shortAddress(address)}</span>
        </span>
        <button type="button" className="ck-small-button" onClick={readAgain} disabled={!ready && phase !== 'failed'}>
          {VIEW_TEXT.readAgain}
        </button>
        {/* After the button, and as wide as it will be, so that its arrival moves nothing. */}
        <span className="ck-read">{reading ? VIEW_TEXT.readAt(timeOfDay(reading.readAt)) : '\u00a0'}</span>
      </p>
      {/* SPEC 4.8, on screen before the first quote is asked. */}
      <p className="ck-note ck-directly">{CHECK_TEXT.directly}</p>
      {!failed && <p className="ck-phase">{line}</p>}

      {failed && (
        <section className="ck-panel ck-panel-refused">
          <h2>{failed.title}</h2>
          <p>{failed.text}</p>
          {view.failure !== 'invalid-address' && (
            <button type="button" className="btn btn-primary" onClick={readAgain}>
              {VIEW_TEXT.retry}
            </button>
          )}
        </section>
      )}

      {view.coingecko.unavailable && <p className="ck-banner">{FALLBACK_TEXT.bannerReadOnly(view.coingecko.keyEnded)}</p>}
      {reading?.notices.map((notice) => (
        <p key={notice} className="ck-banner">
          {notice}
        </p>
      ))}
      {delegated > 0 && <p className="ck-banner">{VIEW_TEXT.delegates(delegated)}</p>}
      {!view.coingecko.unavailable && valuation?.health.coingecko === 'partial' && phase !== 'pricing' && <p className="ck-banner">{VIEW_TEXT.partialData}</p>}
      {(phase === 'reading' || phase === 'idle') && <Waiting />}

      {nothing ? (
        <Nothing view={view} />
      ) : (
        <>
          <Summary view={view} />
          {ready && rows.length === 0 && <p className="ck-note">{VIEW_TEXT.noTokens}</p>}
          <Holdings view={view} onRecord={openRecord} onRefresh={() => void controller.refreshQuotes()} />
        </>
      )}

      {phase !== 'idle' && phase !== 'reading' && (
        <div className="ck-said">
          <p>{CHECK_TEXT.travels}</p>
          <p className="ck-phone">{CHECK_TEXT.phone}</p>
        </div>
      )}
      <p className="lp-sr" role="status">
        {announced}
      </p>
    </div>
  );
}
