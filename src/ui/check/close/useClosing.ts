'use client';

// The close flow as the wallet screen holds it: loading it on the first action, keeping the sheet, telling each outcome once, and
// settling a run a reload interrupted.
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ActionResult } from '@client/action-controller';
import type { CloseFlow } from '@client/close-flow';
import { noticesOf } from '@client/close-notices';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import type { Receipt } from '@core/receipt';

import { loadSession } from '../connect/store';

import type { CloseSheet } from './CloseSheet';
import type { Toast } from './Toasts';

export interface Closing {
  readonly Sheet: typeof CloseSheet;
  readonly flow: CloseFlow;
  /** A receipt to show instead of a review. */
  readonly receipt: Receipt | null;
}

/** What was found of a run from before a reload. */
export interface Resumed {
  readonly explanation: string;
  readonly receipt: Receipt;
}

/** Results already told, however often the screen is drawn anew. */
const told = new WeakSet<ActionResult>();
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

  const watch = useCallback((flow: CloseFlow) => {
    unwatch.current ??= flow.controller.subscribe(({ phase, result }) => {
      if (phase !== 'finished' || !result || told.has(result)) return;
      told.add(result);
      if (result.receipt) setReceipt(result.receipt);
      setToasts((all) => [...all, ...noticesOf(result, CLOSE_SCREEN.landed).map((notice) => ({ ...notice, id: ++toastId }))]);
    });
  }, []);
  useEffect(() => () => unwatch.current?.(), []);

  const open = useCallback(
    (kept: Receipt | null = null) => {
      setOpening(true);
      setFailed(false);
      void load()
        .then(
          ({ entry, flow }) => {
            shown.current = entry.CloseSheet;
            watch(flow);
            setSheet({ Sheet: entry.CloseSheet, flow, receipt: kept });
          },
          () => setFailed(true),
        )
        .finally(() => setOpening(false));
    },
    [watch],
  );

  // After a reload: what was sent is settled, nothing is sent, and what is left is said.
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!owner || asked.current === owner || !hasRecord(owner)) return;
    asked.current = owner;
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
        asked.current = null;
      });
  }, [owner, watch]);

  return { sheet, close: () => setSheet(null), open, opening, failed, toasts, dismiss, receipt, resumed };
}
