// Closing empty accounts, one module: the executor, the close controller and the sheet. Loaded on the first action (or to
// resume a run after a reload). One flow for the page, made once.
import { browserStore } from '@client/browser-store';
import { createCloseFlow, type CloseFlow } from '@client/close-flow';
import type { WalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';

export { CloseSheet } from './CloseSheet';

let flow: CloseFlow | null = null;

export function startCloseFlow(session: WalletSession): CloseFlow {
  flow ??= createCloseFlow({
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    pause: yieldToBrowser,
    session,
    store: browserStore(),
    page: window,
  });
  return flow;
}
