// Burning as the page runs it (SPEC 4.5): the burn controller over the page's one executor, with its own reads of the wallet,
// of CoinGecko and of Jupiter, each asked afresh. Nothing here signs or sends by itself, and nothing here chooses a token.
import { UPSTREAM } from '@core/constants';
import { createCoinGeckoStatus, type CoinGeckoState } from '@core/fallback';
import type { Clock, Fetch, Random, Sleep, UpstreamIo } from '@core/io';
import type { DayCandle } from '@core/market-record';

import { createRpcCall, readWallet } from './account-reader';
import { createBurnController, type BurnController } from './burn-controller';
import type { CloseFlow } from './close-flow';
import { createEnrichment } from './enrichment';
import { createJupiterOrderClient } from './jupiter-order';
import { createMarketRecords } from './market-record';
import { createQuoteScheduler } from './quote-scheduler';
import { withRetries } from './retries';
import type { WalletSession } from './wallet/session';

export interface BurnFlowDeps {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  readonly pause: () => Promise<void>;
  readonly session: Pick<WalletSession, 'mayAct'>;
  /** The page's flow: its executor is the one that signs and sends. */
  readonly flow: CloseFlow;
  /** What the screen has learned of CoinGecko: burning is off if it, or this flow's own reads, say it is unavailable. */
  readonly coingecko: () => CoinGeckoState;
}

export interface BurnFlow {
  readonly controller: BurnController;
  /** The recent days of a token's pools that the gate read, for its chart. */
  series(mint: string): readonly DayCandle[];
}

export function createBurnFlow(deps: BurnFlowDeps): BurnFlow {
  const fetch: Fetch = (input, init) => deps.fetch(input, init);
  const io = { clock: deps.clock, sleep: deps.sleep, random: deps.random };
  const rpc = withRetries(createRpcCall({ fetch }), io);
  const status = createCoinGeckoStatus();
  const enrichment = createEnrichment({ fetch, ...io, status });
  const records = createMarketRecords({ fetch, ...io, status });
  const upstream: UpstreamIo = { fetch, ...io, log: () => {} };
  const quotes = createQuoteScheduler({ order: createJupiterOrderClient({ io: upstream, pacing: UPSTREAM.jupiter.orderPacing }).order, clock: deps.clock, sleep: deps.sleep });
  const controller = createBurnController({
    wallet: (owner) => readWallet(owner, { rpc, clock: deps.clock, pause: deps.pause }),
    market: async (mints) => (await enrichment.read(mints)).readings,
    quotes,
    records: (mint) => records.record(mint, 'recent'),
    clock: deps.clock,
    executor: deps.flow.executor,
    session: deps.session,
    coingecko: () => {
      const screen = deps.coingecko();
      return screen.unavailable ? screen : status.state();
    },
  });
  deps.flow.hold(controller.subscribe, () => {
    const { phase, result } = controller.getState();
    return phase === 'running' || (result?.receipt?.transactions.some((t) => t.outcome === 'unresolved' || t.outcome === 'held') ?? false);
  });
  return { controller, series: (mint) => records.series(mint) };
}
