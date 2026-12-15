'use client';

// The close flow as the wallet screen holds it: loading it on the first action, keeping the sheet, telling each outcome once, and
// settling a run a reload interrupted.
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CloseFlow } from '@client/close-flow';
import { burnNoticesOf, noticesOf, saleNoticesOf, type Notice } from '@client/close-notices';
import type { BurnController, BurnScreen } from '@client/burn-controller';
import type { BurnFlow } from '@client/burn-flow';
import type { SaleFlow } from '@client/sale-flow';
import type { CoinGeckoState } from '@core/fallback';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import type { Receipt } from '@core/receipt';

import { loadSession } from '../connect/store';

import type { BurnSheet } from '../burn/BurnSheet';
import type { SaleSheet, SaleTarget } from '../sell/SaleSheet';
import type { CloseSheet } from './CloseSheet';
import type { Toast } from './Toasts';

export interface Closing {
  readonly Sheet: typeof CloseSheet;
  readonly flow: CloseFlow;
  /** A receipt to show instead of a review. */
  readonly receipt: Receipt | null;
  /** Only these accounts (the one a sale emptied, or those that would pay for one); every empty account when null. */
  readonly only: readonly string[] | null;
}

export interface Selling {
  readonly Sheet: typeof SaleSheet;
  readonly sale: SaleFlow;
  readonly flow: CloseFlow;
  readonly target: SaleTarget;
}

export interface Burning {
  readonly Sheet: typeof BurnSheet;
  readonly burn: BurnFlow;
  readonly flow: CloseFlow;
  /** What the screen read and quoted when the sheet was asked for. */
  readonly screen: BurnScreen;
}

/** What was found of a run from before a reload. */
export interface Resumed {
  readonly explanation: string;
  readonly receipt: Receipt;
}

/**
 * Wallets whose browser record this page has already dealt with. A run is "from before a reload" only if its record was there
 * when the page first showed the wallet, and nothing had been run on this page: what this page runs itself, it tells itself.
 */
const looked = new Set<string>();

/** Results already told, however often the screen is drawn anew. */
const told = new WeakSet<object>();
let toastId = 0;

/** Whether this browser holds a record of a run for this wallet: looked at without loading anything. */
function hasRecord(owner: string): boolean {
  try {
    return [window.localStorage.getItem('net-worthless.run.v1'), window.sessionStorage.getItem('net-worthless.receipt.v1')].some((kept) => kept?.includes(owner) === true);
  } catch {
    return false;
  }
}

async function load() {
  const session = await loadSession();
  const entry = await import('./entry');
  return { entry, flow: entry.startCloseFlow(session) };
}

/** `owner`: the wallet on screen, once it has been read. */
export function useClosing(owner: string | null) {
  const [sheet, setSheet] = useState<Closing | null>(null);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [resumed, setResumed] = useState<Resumed | null>(null);
  const unwatch = useRef<(() => void) | null>(null);
  const shown = useRef<typeof CloseSheet | null>(null);

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const tell = useCallback((notices: readonly Notice[]) => setToasts((all) => [...all, ...notices.map((notice) => ({ ...notice, id: ++toastId }))]), []);
  const [burning, setBurning] = useState<Burning | null>(null);
  const unwatchBurn = useRef<(() => void) | null>(null);
  const watchBurn = useCallback(
    (controller: BurnController) => {
      unwatchBurn.current ??= controller.subscribe(({ phase, result }) => {
        if (phase !== 'finished' || !result || told.has(result)) return;
        told.add(result);
        if (result.receipt) setReceipt(result.receipt);
        tell(burnNoticesOf(result, CLOSE_SCREEN.burnedTokens));
      });
    },
    [tell],
  );
  useEffect(() => () => unwatchBurn.current?.(), []);

  const watch = useCallback((flow: CloseFlow) => {
    unwatch.current ??= flow.controller.subscribe(({ phase, result }) => {
      if (phase !== 'finished' || !result || told.has(result)) return;
      told.add(result);
      if (result.receipt) setReceipt(result.receipt);
      tell(noticesOf(result, CLOSE_SCREEN.landed));
    });
  }, [tell]);
  useEffect(() => () => unwatch.current?.(), []);

  const [selling, setSelling] = useState<Selling | null>(null);
  const unwatchSale = useRef<(() => void) | null>(null);
  const watchSale = useCallback(
    (sale: SaleFlow) => {
      unwatchSale.current ??= sale.screen.subscribe(({ phase, result }) => {
        if (phase !== 'finished' || !result || told.has(result)) return;
        told.add(result);
        if (result.receipt) setReceipt(result.receipt);
        tell(saleNoticesOf(result));
      });
    },
    [tell],
  );
  useEffect(() => () => unwatchSale.current?.(), []);

  const open = useCallback(
    (kept: Receipt | null = null, only: readonly string[] | null = null) => {
      if (owner) looked.add(owner);
      setOpening(true);
      setFailed(false);
      void load()
        .then(
          ({ entry, flow }) => {
            shown.current = entry.CloseSheet;
            watch(flow);
            setSheet({ Sheet: entry.CloseSheet, flow, receipt: kept, only });
          },
          () => setFailed(true),
        )
        .finally(() => setOpening(false));
    },
    [watch, owner],
  );

  const openBurn = useCallback(
    (screen: BurnScreen, coingecko: () => CoinGeckoState) => {
      if (owner) looked.add(owner);
      setOpening(true);
      setFailed(false);
      void load()
        .then(async ({ flow }) => {
          const session = await loadSession();
          const entry = await import('../burn/entry');
          const burn = entry.startBurnFlow(session, flow, coingecko);
          watch(flow);
          watchBurn(burn.controller);
          setBurning({ Sheet: entry.BurnSheet, burn, flow, screen });
        })
        .catch(() => setFailed(true))
        .finally(() => setOpening(false));
    },
    [watch, watchBurn, owner],
  );

  const openSale = useCallback(
    (target: SaleTarget, coingecko: () => CoinGeckoState) => {
      if (owner) looked.add(owner);
      setOpening(true);
      setFailed(false);
      void load()
        .then(async ({ flow }) => {
          const session = await loadSession();
          const entry = await import('../sell/entry');
          const sale = entry.startSaleFlow(session, flow, coingecko);
          watch(flow);
          watchSale(sale);
          // A sale already under way keeps its own sheet: another row does not start a second one.
          setSelling((before) => (before && sale.screen.getState().phase !== 'idle' && ['running', 'preparing'].includes(sale.screen.getState().phase) ? before : { Sheet: entry.SaleSheet, sale, flow, target }));
        })
        .catch(() => setFailed(true))
        .finally(() => setOpening(false));
    },
    [watch, watchSale, owner],
  );

  // After a reload: what was sent is settled, nothing is sent, and what is left is said.
  useEffect(() => {
    if (!owner || looked.has(owner)) return;
    looked.add(owner);
    if (!hasRecord(owner)) return;
    void load()
      .then(async ({ flow }) => {
        watch(flow);
        if (flow.controller.getState().phase !== 'idle') return;
        const report = await flow.controller.resume(owner);
        const found = await flow.executor.receipt(owner);
        if (found.transactions.length === 0 && !report) return;
        setReceipt(found);
        setResumed({ explanation: report?.explanation || found.headline, receipt: found });
      })
      // Nothing is concluded when the network cannot be asked: the next visit asks again.
      .catch(() => {
        looked.delete(owner);
      });
  }, [owner, watch]);

  return { sheet, close: () => setSheet(null), open, burning, openBurn, closeBurn: () => setBurning(null), selling, openSale, closeSale: () => setSelling(null), opening, failed, toasts, dismiss, receipt, resumed };
}
