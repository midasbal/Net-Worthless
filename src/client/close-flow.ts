// The close flow as the page runs it (SPEC 4.4, APP_PLAN.md section 4): one executor for the page, over the browser's own
// storage, receipts, channel and tab locks, and the close controller above it. Nothing here signs or sends by itself; this only
// wires them and holds the page while a run is under way.
import type { Clock, Fetch, Random, Sleep } from '@core/io';

import { createRpcCall } from './account-reader';
import { createCloseController, type CloseController } from './action-controller';
import type { browserStore } from './browser-store';
import { createExecutor, type Executor } from './executor';
import type { WalletSession } from './wallet/session';

export interface CloseFlowDeps {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  readonly pause: () => Promise<void>;
  readonly session: Pick<WalletSession, 'sign' | 'mayAct'>;
  readonly store: ReturnType<typeof browserStore>;
  /** Where the leave-the-page question is asked from; the window, in a browser. */
  readonly page?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

export interface CloseFlow {
  readonly controller: CloseController;
  readonly executor: Executor;
  /** A run is under way, or something of it may still land. */
  unresolved(): boolean;
  /** Forgets this browser's record of what was run. Refused, and nothing forgotten, while anything is unresolved. */
  forget(owner: string): Promise<boolean>;
}

export function createCloseFlow(deps: CloseFlowDeps): CloseFlow {
  const fetch: Fetch = (input, init) => deps.fetch(input, init);
  const rpc = createRpcCall({ fetch });
  const io = { clock: deps.clock, sleep: deps.sleep, random: deps.random, pause: deps.pause };
  const executor = createExecutor({
    ...io,
    rpc,
    send: createRpcCall({ fetch, path: '/api/send' }),
    storage: deps.store.storage,
    receipts: deps.store.receipts,
    channel: deps.store.channel,
    tabLocks: deps.store.tabLocks,
    session: deps.session,
  });
  const controller = createCloseController({ ...io, rpc, executor, session: deps.session });

  const unsettled = (state = controller.getState()): boolean => state.phase === 'running' || (state.result?.run?.transactions.some((t) => t.outcome === 'unresolved' || t.outcome === 'held') ?? false);
  // Leaving in the middle of a run loses what is on screen about it: the browser asks first, for as long as that is so.
  const ask = (event: Event) => event.preventDefault();
  let asking = false;
  controller.subscribe((state) => {
    const needed = unsettled(state);
    if (needed === asking || !deps.page) return;
    asking = needed;
    if (needed) deps.page.addEventListener('beforeunload', ask);
    else deps.page.removeEventListener('beforeunload', ask);
  });

  return {
    controller,
    executor,
    unresolved: () => unsettled(),
    async forget(owner) {
      if (unsettled() || (await executor.heldAccounts(owner)).length > 0) return false;
      if ((await executor.receipt(owner)).status === 'unknown') return false;
      executor.clearLocalData();
      return true;
    },
  };
}

// What a finished run has to tell is in `close-notices`, which the screen can load without the executor.
export { noticesOf, type Notice } from './close-notices';
