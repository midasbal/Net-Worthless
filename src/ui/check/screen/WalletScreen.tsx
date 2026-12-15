'use client';

// One wallet on screen. This module and all it imports, the engine included, load with one import() once there is an address.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { createWalletView, IDLE_VIEW, type ReadFailure, type WalletViewController } from '@client/wallet-view';
import { yieldToBrowser } from '@client/yield-to-browser';
import { shortAddress } from '@core/address';
import { saleOffer } from '@core/part-sale';
import { tokenLabel } from '@core/token-label';
import { CHECK_TEXT } from '@core/copy/check';
import { timeOfDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import { EXAMPLE_WALLETS } from '@core/constants';
import { SHARE_TEXT } from '@core/copy/share-sheet';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import { formatUsd } from '@core/money';
import type { Receipt } from '@core/receipt';

import { Mark } from '../../landing/Mark';
import { BurnPanel } from '../burn/BurnPanel';
import { ClosePanel } from '../close/ClosePanel';
import { Toasts } from '../close/Toasts';
import { useClosing } from '../close/useClosing';
import { session, useWallet } from '../connect/store';
import { StateCard, type Tone } from '../StateCard';
import { Icon, type IconName } from '../../landing/Icon';
import type { ShareSheet } from '../share/ShareSheet';
import { WhoSees } from '../WhoSees';

import { Holdings } from './Holdings';
import { rowName } from './Row';
import { Notices } from './Notices';
import { Steps, Waiting } from './Steps';
import { Empty, RentOnly, Unpriced } from './States';
import { Summary } from './Summary';

const createController = (): WalletViewController =>
  createWalletView({
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    pause: yieldToBrowser,
  });

const FAILED_LOOK: Record<ReadFailure, { readonly tone: Tone; readonly icon: IconName }> = {
  'invalid-address': { tone: 'care', icon: 'question' },
  'rate-limited': { tone: 'care', icon: 'clock' },
  network: { tone: 'care', icon: 'unplug' },
  unreadable: { tone: 'refused', icon: 'alert' },
};

/** The focus to the field that checks another address. */
const anotherAddress = () => document.getElementById('lp-address')?.focus();
const openExample = () => {
  window.location.hash = EXAMPLE_WALLETS[0].address;
};

export function WalletScreen({ address }: { readonly address: string }) {
  const [controller] = useState(createController);
  const view = useSyncExternalStore(controller.subscribe, controller.view, () => IDLE_VIEW);
  useEffect(() => {
    void controller.open(address);
    return () => controller.close();
  }, [controller, address]);
  const openRecord = useCallback((mint: string) => void controller.openRecord(mint), [controller]);
  const refreshQuotes = useCallback(() => void controller.refreshQuotes(), [controller]);
  // The card and its drawing arrive when first asked for.
  const [sharing, setSharing] = useState<{ readonly Sheet: typeof ShareSheet } | null>(null);
  const openShare = () => void import('../share/ShareSheet').then((loaded) => setSharing({ Sheet: loaded.ShareSheet }));
  const wallet = useWallet().session;
  const connected = wallet?.status === 'connected' ? wallet.address : null;
  const closing = useClosing(view.reading ? view.reading.owner : null);
  const [shared, setShared] = useState<Receipt | null>(null);
  const choices = useMemo(() => ({ connected, receipt: shared ?? closing.receipt }), [connected, shared, closing.receipt]);
  const readAgain = () => {
    // The panel with the button that was pressed goes away: the focus stays on the page.
    document.getElementById('main')?.focus({ preventScroll: true });
    void controller.open(address);
  };

  const { phase, reading, valuation, rows, quoted } = view;
  // Burning is offered to the connected owner only, and never while CoinGecko is unavailable.
  const owns = reading !== null && session()?.mayAct({ address: reading.owner, ownerKind: reading.ownerKind }).allowed === true;
  const candidates = rows.filter((r) => r.holding.burn === 'if-gate-allows' && r.holding.status !== 'Sellable' && r.holding.status !== 'Blocked' && r.holding.status !== 'Collectible').length;
  const openBurn = () => {
    const inputs = controller.inputs();
    if (inputs) closing.openBurn({ accounts: inputs.reading.accounts, readings: inputs.readings, quotes: inputs.quotes }, () => controller.view().coingecko);
  };
  // The way into selling is the connected owner's, one row at a time. It reads the rows as they are when it is pressed.
  const openSale = closing.openSale;
  const coingeckoNow = useCallback(() => controller.view().coingecko, [controller]);
  const sell = useCallback(
    (mint: string) => {
      const row = controller.view().rows.find((r) => r.holding.mint === mint);
      const offer = row ? saleOffer(row.holding) : null;
      if (!row || !offer) return;
      const { holding } = row;
      const symbol = tokenLabel(mint, holding.reading.marketData === 'read' ? holding.reading.token.symbol : null);
      openSale(
        {
          request: { holding, rowQuote: offer.rowQuote, ...(offer.kind === 'part' ? { amount: offer.amount, offeredPart: true } : {}) },
          name: holding.marketData === 'unlisted' ? VIEW_TEXT.unlistedName : rowName(row),
          symbol,
        },
        coingeckoNow,
      );
    },
    [controller, openSale, coingeckoNow],
  );
  const failure = view.failure;
  const ready = phase === 'ready';
  const waitingForChain = phase === 'reading' || phase === 'idle';
  const noTokens = ready && rows.length === 0;
  const screen = failure ? 'failed' : noTokens ? (view.emptyAccounts === 0 ? 'empty' : 'rent') : 'figures';
  const unpriced = ready && rows.length > 0 && quoted.total === 0 && !view.coingecko.unavailable;
  const announced = failure
    ? VIEW_TEXT.states.failed[failure].title.join('')
    : ready && valuation?.couldSell.usd && valuation.listed.usd
      ? VIEW_TEXT.done(formatUsd(valuation.couldSell.usd, 'down'), formatUsd(valuation.listed.usd, 'half-up'))
      : '';

  return (
    <div className="ck-view ck-arrive">
      {screen === 'figures' && (
        <h1 className="ck-title">
          <Mark heading={VIEW_TEXT.heading} />
        </h1>
      )}
      {/* A new line for each kind of screen, so that it is placed and not slid when the title above it changes. */}
      <p key={screen} className="ck-meta">
        <span className="ck-address" title={address}>
          <span className="ck-address-long">{address}</span>
          <span className="ck-address-short">{shortAddress(address)}</span>
        </span>
        {/* Not `disabled`: a button that leaves the tab order while it is focused drops the reader to the top of the page. */}
        <button type="button" className="ck-small-button" onClick={() => (ready || phase === 'failed') && readAgain()} aria-disabled={!ready && phase !== 'failed'}>
          {VIEW_TEXT.readAgain}
        </button>
        {/* After the button, and as wide as it will be, so that its arrival moves nothing. */}
        <span className="ck-read">{reading ? VIEW_TEXT.readAt(timeOfDay(reading.readAt)) : '\u00a0'}</span>
      </p>
      {/* SPEC 4.8, on screen before the first quote is asked. A screen with nothing to quote has the tiles below instead. */}
      {screen === 'figures' && <p className="ck-note ck-directly">{CHECK_TEXT.directly}</p>}

      {failure && (
        <StateCard
          id="ck-failed"
          level={1}
          {...FAILED_LOOK[failure]}
          title={VIEW_TEXT.states.failed[failure].title}
          line={VIEW_TEXT.states.failed[failure].line}
          actions={
            <>
              {failure !== 'invalid-address' && (
                <button type="button" className="btn btn-primary" onClick={readAgain}>
                  {VIEW_TEXT.retry}
                </button>
              )}
              <button type="button" className="btn" onClick={anotherAddress}>
                {VIEW_TEXT.another}
              </button>
            </>
          }
        />
      )}

      {closing.resumed && (
        <div className="ck-banner ck-resumed">
          <Icon name="clock" />
          <span>
            <b>{CLOSE_SCREEN.receipt.resumedTitle}. </b>
            {closing.resumed.explanation}{' '}
            <button type="button" className="ck-link" onClick={() => closing.open(closing.resumed!.receipt)}>
              {CLOSE_SCREEN.receipt.view}
            </button>
          </span>
        </div>
      )}
      {screen === 'figures' && (
        <>
          <Steps view={view} />
          <Notices view={view} />
          {waitingForChain && <Waiting />}
          {unpriced ? (
            // The card stands on the figures it replaces, unseen beneath it: it takes their height, so nothing below moves.
            <div className="ck-stack">
              <div className="ck-ghost" aria-hidden="true">
                <Summary view={view} onRefresh={refreshQuotes} />
              </div>
              <Unpriced view={view} />
            </div>
          ) : (
            <Summary view={view} onRefresh={refreshQuotes} />
          )}
          {/* In its place from the start; what it opens says why when there is no card yet. With nothing priced there is no card
              to offer, and the line keeps its room, unseen, so that nothing below it moves when that becomes known. */}
          <p className="ck-actions" data-empty={unpriced ? '' : undefined}>
            <button type="button" className="ck-small-button" onClick={openShare}>
              <Icon name="share" />
              {SHARE_TEXT.open}
            </button>
          </p>
          {!waitingForChain && reading && valuation && <ClosePanel reading={reading} rent={valuation.rent} onReview={() => closing.open()} opening={closing.opening} />}
          {owns && !view.coingecko.unavailable && rows.length > 0 && <BurnPanel candidates={candidates} ready={ready} opening={closing.opening} onOpen={openBurn} />}
          <Holdings view={view} onRecord={openRecord} onRefresh={refreshQuotes} onSell={owns ? sell : undefined} />
        </>
      )}
      {(screen === 'empty' || screen === 'rent') && <Notices view={view} />}
      {screen === 'empty' && <Empty view={view} onExample={openExample} onAnother={anotherAddress} />}
      {screen === 'rent' && <RentOnly view={view} onAnother={anotherAddress} />}
      {screen === 'rent' && reading && valuation && <ClosePanel reading={reading} rent={valuation.rent} onReview={() => closing.open()} opening={closing.opening} />}

      {!waitingForChain && (
        <>
          <WhoSees />
          <p className="ck-said ck-phone">{CHECK_TEXT.phone}</p>
        </>
      )}
      {sharing && <sharing.Sheet inputs={controller.inputs()} choices={choices} onClose={() => setSharing(null)} />}
      {closing.sheet && reading && (
        <closing.sheet.Sheet
          flow={closing.sheet.flow}
          viewed={{ address: reading.owner, ownerKind: reading.ownerKind }}
          reading={reading}
          rows={rows}
          receipt={closing.sheet.receipt}
          onClose={closing.close}
          onDone={readAgain}
          onShare={(receipt) => {
            setShared(receipt);
            closing.close();
            openShare();
          }}
        />
      )}
      {closing.burning && reading && valuation && (
        <closing.burning.Sheet
          burn={closing.burning.burn}
          flow={closing.burning.flow}
          viewed={{ address: reading.owner, ownerKind: reading.ownerKind }}
          screen={closing.burning.screen}
          reading={reading}
          rows={rows}
          empties={valuation.rent}
          onClose={closing.closeBurn}
          onDone={readAgain}
          onShare={(receipt) => {
            setShared(receipt);
            closing.closeBurn();
            openShare();
          }}
        />
      )}
      {closing.selling && reading && (
        <closing.selling.Sheet
          sale={closing.selling.sale}
          flow={closing.selling.flow}
          viewed={{ address: reading.owner, ownerKind: reading.ownerKind }}
          target={closing.selling.target}
          onClose={closing.closeSale}
          onDone={readAgain}
          onShare={(receipt) => {
            setShared(receipt);
            closing.closeSale();
            openShare();
          }}
          onCloseAccounts={(accounts) => {
            closing.closeSale();
            closing.open(null, accounts);
          }}
        />
      )}
      {/* A modal sheet hides what is behind it, so what a run came to is told once the sheet is put away. */}
      <Toasts announced={closing.failed ? CLOSE_SCREEN.failedTitle : announced} toasts={closing.sheet || closing.burning || closing.selling ? [] : closing.toasts} onDismiss={closing.dismiss} />
    </div>
  );
}
