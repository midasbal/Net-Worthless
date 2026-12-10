// The routes of roadmap R0.8 built with the real clients over one scripted network: every upstream answers from a function of
// its request, all share one test clock, and every log line (client and route) is collected so a test can look for what must
// never be in one.
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes, type ApiDeps } from '@server/api/routes';
import { createCoinIndex } from '@server/coin-index';
import { createHealthBoard } from '@server/health';
import type { RouteLogLine } from '@server/api/framework';

import { ADDRESS_LOOKUP_TABLE_PROGRAM, toBase64 } from '@core/solana';

import { encodeLookupTableAccount } from './solana';
import { testIo, type RecordedCall, type Step } from './upstream';

export const HELIUS_KEY = 'test-helius-key-not-real';
export const CG_KEY = 'test-cg-key-not-real';
export const JUP_KEY = 'test-jup-key-not-real';
export const ORIGIN = 'https://app.test';

type Answer<T> = (body: T, call: RecordedCall, index: number) => Step;

export interface Upstreams {
  readonly helius?: Answer<{ method: string; params: unknown[] }> | undefined;
  readonly coingecko?: Answer<null> | undefined;
  readonly jupiter?: Answer<null> | undefined;
}

export function makeApi(upstreams: Upstreams = {}, options: { forceUnavailable?: boolean; helius?: ApiDeps['helius'] } = {}) {
  const t = testIo((call, index) => {
    const host = new URL(call.url).host;
    const none: Step = { status: 500, body: {} };
    if (host === 'mainnet.helius-rpc.com') return upstreams.helius?.(JSON.parse(call.body ?? '{}') as { method: string; params: unknown[] }, call, index) ?? none;
    if (host === 'pro-api.coingecko.com') return upstreams.coingecko?.(null, call, index) ?? none;
    if (host === 'api.jup.ag') return upstreams.jupiter?.(null, call, index) ?? none;
    return none;
  });
  const board = createHealthBoard();
  const routeLogs: RouteLogLine[] = [];
  const io = { ...t.io, log: (line: Parameters<typeof t.io.log>[0]) => { t.io.log(line); board.record(line); } };
  const helius = createHeliusClient({ apiKey: HELIUS_KEY, io });
  const limiter = createLimiter(t.io.clock);
  const coingecko = createCoinGeckoClient({ apiKey: CG_KEY, io, ...(options.forceUnavailable ? { forceUnavailable: true } : {}) });
  const routes = createApiRoutes({
    clock: t.io.clock,
    limiter,
    log: (line) => routeLogs.push(line),
    helius: options.helius ?? helius,
    coingecko,
    listings: createCoinIndex({ load: () => coingecko.solanaCoins(), clock: t.io.clock }),
    jupiterBuild: createJupiterBuildClient({ apiKey: JUP_KEY, io }),
    board,
  });
  /** Every line any client or route wrote, as one string, for "this must not appear in a log". */
  const logText = () => JSON.stringify([...t.logs, ...routeLogs]);
  return { t, routes, board, limiter, routeLogs, logText, upstreamCalls: t.calls };
}

interface Options {
  readonly headers?: Record<string, string>;
  readonly ip?: string;
  /** Sent as the body as is (a string is not stringified). */
  readonly raw?: string;
}

/** A same-origin browser request. */
export function request(method: 'GET' | 'POST', path: string, body?: unknown, options: Options = {}): Request {
  const headers: Record<string, string> = { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': options.ip ?? '203.0.113.7', ...options.headers };
  if (method === 'POST' && !('content-type' in headers)) headers['content-type'] = 'application/json';
  const payload = options.raw ?? (body === undefined ? undefined : JSON.stringify(body));
  return new Request(`${ORIGIN}${path}`, { method, headers, ...(method === 'POST' && payload !== undefined ? { body: payload } : {}) });
}

export const jsonOf = async (response: Response): Promise<{ result?: unknown; error?: { code: string; message: string; [key: string]: unknown } }> => (await response.json()) as never;

export const SEND_SIGNATURE = '5UDHuWsommHxdb2XbVyHvYM4GgiPhEBWKJcamgw6J9nNJn8XrBodUt1pNxRxyzti6YvUqfNuJTsvYqfGy6kXD67L';

/** What Helius says about the chain: table contents for getMultipleAccounts, a signature for sendTransaction, a simulation. */
export function chainAnswers(options: { tables?: Record<string, string[]>; tableOwner?: string; simulation?: { err: unknown; unitsConsumed?: number } } = {}): NonNullable<Upstreams['helius']> {
  return (body) => {
    if (body.method === 'getMultipleAccounts') {
      const value = (body.params[0] as string[]).map((a) => {
        const list = options.tables?.[a];
        return list === undefined ? null : { lamports: 1_000_000, owner: options.tableOwner ?? ADDRESS_LOOKUP_TABLE_PROGRAM, data: [toBase64(encodeLookupTableAccount(list)), 'base64'], executable: false };
      });
      return { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value } } };
    }
    if (body.method === 'sendTransaction') return { status: 200, body: { jsonrpc: '2.0', id: 1, result: SEND_SIGNATURE } };
    if (body.method === 'simulateTransaction') return { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { logs: [], ...(options.simulation ?? { err: null, unitsConsumed: 150_000 }) } } } };
    return { status: 500, body: {} };
  };
}
