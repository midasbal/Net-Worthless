// The wallet view's network over the recordings: the real /api routes and clients over the recorded Helius answers and the
// recorded CoinGecko rows, and Jupiter's order call answering as it did when the wallet was quoted. No network.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { OrderOutcome } from '@client/jupiter-order';
import type { QuoteResult } from '@core/domain';
import type { Fetch } from '@core/io';
import { UpstreamError } from '@core/upstream-error';

import { makeApi } from './api';
import { FIXTURE_ROOT, loadFixture } from './fixtures';
import { recordedAnswers, type WalletId } from './reader';

interface UpstreamRow {
  readonly attributes: { readonly address: string };
}

/** Every recorded token row and pool, so that a batch of any make-up can be answered. */
function recordedRows() {
  const tokens = new Map<string, UpstreamRow>();
  const pools = new Map<string, unknown>();
  for (const file of readdirSync(join(FIXTURE_ROOT, 'coingecko')).filter((f) => /^r21-.*\.json$/.test(f))) {
    const { response } = loadFixture('coingecko', file.replace(/\.json$/, ''));
    const body = (response.body ?? JSON.parse(response.bodyText as string)) as { data: UpstreamRow[]; included?: { id: string }[] };
    for (const row of body.data) tokens.set(row.attributes.address, row);
    for (const pool of body.included ?? []) pools.set(pool.id, pool);
  }
  return { tokens, pools };
}

const rows = recordedRows();
const reference = loadFixture('coingecko', 'simple-price-reference').response.body;

export interface ViewWorldOptions {
  /** Changes what CoinGecko answers, e.g. to make it unavailable. */
  readonly coingecko?: (url: URL) => { status: number; body?: unknown } | undefined;
  /** Replaces Helius' answers. */
  readonly helius?: (body: { method: string; params: unknown[] }) => { status: number; body?: unknown } | undefined;
}

export function viewWorld(id: WalletId, options: ViewWorldOptions = {}) {
  const answers = recordedAnswers(id);
  const api = makeApi({
    helius: (body) => options.helius?.(body as never) ?? answers.get(JSON.stringify([body.method, body.params])) ?? { status: 500, body: {} },
    coingecko: (_body, call) => {
      const url = new URL(call.url);
      const special = options.coingecko?.(url);
      if (special) return special;
      if (url.pathname.endsWith('/simple/price')) return { status: 200, headers: {}, bodyText: JSON.stringify(reference) };
      const listed = url.pathname.split('/tokens/multi/')[1];
      if (listed === undefined) return { status: 404, body: {} };
      const data = listed.split(',').flatMap((mint) => rows.tokens.get(mint) ?? []);
      return { status: 200, headers: {}, bodyText: JSON.stringify({ data, included: [...rows.pools.values()] }) };
    },
  });
  const asked: { path: string; body: string }[] = [];
  const routes: Record<string, (request: Request) => Promise<Response>> = { '/api/rpc': api.routes.rpc, '/api/cg/tokens': api.routes.tokens, '/api/cg/sol-price': api.routes.solPrice };
  const fetch: Fetch = async (input, init) => {
    const path = String(input);
    asked.push({ path, body: String(init?.body ?? '') });
    const route = routes[path.split('?')[0] as string];
    // Everything else (look-alikes, token information, Jupiter's price) is not part of these recordings.
    if (!route) return new Response(JSON.stringify({ error: { code: 'upstream_error', message: '' } }), { status: 502 });
    return route(new Request(`https://app.test${path}`, { ...init, ...(init?.body === undefined ? {} : { headers: { 'content-type': 'application/json' } }) }));
  };
  return { api, fetch, asked };
}

/** Jupiter's order call answering as recorded: a quote, a refusal, or (for a holding the recording never reached) an error. */
export function recordedOrder(quotes: ReadonlyMap<string, QuoteResult>) {
  return async ({ inputMint }: { readonly inputMint: string }): Promise<OrderOutcome> => {
    const quote = quotes.get(inputMint);
    if (quote?.kind === 'ok') return { kind: 'ok', outAmount: quote.quotedOut, priceImpact: quote.priceImpact, quotedAt: quote.quotedAt, inputValueUsd: null, impliedSolUsd: null } as unknown as OrderOutcome;
    if (quote?.kind === 'noQuote') return { kind: 'noQuote', tooMuch: quote.scope === 'atFullSize', partial: quote.part ? { inAmount: quote.part.amount, outAmount: quote.part.sellable } : null } as unknown as OrderOutcome;
    throw new UpstreamError('jupiter-order', 'timeout');
  };
}
