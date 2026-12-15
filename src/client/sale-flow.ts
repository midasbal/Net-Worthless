// Selling as the page runs it (SPEC 4.6): the sale controller over the page's one executor, with its own reads of the chain, of
// Jupiter, of the independent node and of the SOL price, each asked afresh. Nothing here signs or sends by itself and nothing here
// chooses a token or an amount: the reader's own press on one row begins a sale.
import { UPSTREAM } from '@core/constants';
import type { CoinGeckoState } from '@core/fallback';
import type { Clock, Fetch, Random, Sleep, UpstreamIo } from '@core/io';
import { SOL_MINT } from '@core/sellable';

import { createRpcCall, readWallet } from './account-reader';
import type { CloseFlow } from './close-flow';
import { createEnrichment, type SolPrice } from './enrichment';
import { createJupiterOrderClient } from './jupiter-order';
import { createJupiterPriceClient } from './jupiter-price';
import { createPublicNodeClient } from './publicnode';
import { createSaleController } from './sale-controller';
import { createSaleScreen, type SaleScreen } from './sale-screen';
import { withRetries } from './retries';
import type { WalletSession } from './wallet/session';

export interface SaleFlowDeps {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  readonly pause: () => Promise<void>;
  readonly timer: (act: () => void, ms: number) => () => void;
  readonly session: Pick<WalletSession, 'mayAct'>;
  /** The page's flow: its executor is the one that signs and sends. */
  readonly flow: CloseFlow;
  /** What the screen has learned of CoinGecko: in fallback the SOL price is Jupiter's (SPEC 11), and selling still works. */
  readonly coingecko: () => CoinGeckoState;
}

export interface SaleFlow {
  readonly screen: SaleScreen;
}

export function createSaleFlow(deps: SaleFlowDeps): SaleFlow {
  const fetch: Fetch = (input, init) => deps.fetch(input, init);
  const io = { clock: deps.clock, sleep: deps.sleep, random: deps.random };
  const upstream: UpstreamIo = { fetch, ...io, log: () => {} };
  const rpc = withRetries(createRpcCall({ fetch }), io);
  const enrichment = createEnrichment({ fetch, ...io });
  const jupiterPrice = createJupiterPriceClient({ io: upstream });
  /** SPEC 11: CoinGecko's SOL price, and Jupiter's only while CoinGecko is unavailable. */
  const solPrice = async (): Promise<SolPrice | null> => {
    if (!deps.coingecko().unavailable) {
      const found = await enrichment.solPrice();
      if (found) return found;
    }
    const prices = await jupiterPrice.prices([SOL_MINT]);
    const usd = prices.usd.get(SOL_MINT);
    return usd ? { usd, fetchedAt: deps.clock.now() } : null;
  };
  const controller = createSaleController({
    rpc,
    build: createRpcCall({ fetch, path: '/api/jup/build' }),
    order: createJupiterOrderClient({ io: upstream, pacing: UPSTREAM.jupiter.orderPacing }).order,
    node: createPublicNodeClient({ io: upstream }),
    solPrice,
    wallet: (owner) => readWallet(owner, { rpc, clock: deps.clock, pause: deps.pause }),
    executor: deps.flow.executor,
    session: deps.session,
    clock: deps.clock,
  });
  const screen = createSaleScreen({ controller, executor: deps.flow.executor, clock: deps.clock, timer: deps.timer });
  deps.flow.hold(screen.subscribe, screen.unsettled);
  return { screen };
}
