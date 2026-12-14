// The token account reader (roadmap R1.1), browser side: it reads a wallet through our own `/api/rpc` (typed POST bodies; the address
// is never in a URL and never logged), decodes the bytes with the core codecs and returns a `WalletReading`. One page of V2 per
// request, up to READER.maxPagesPerProgram pages per program; every distinct mint, and the wallet's own account, with
// `getMultipleAccounts` in chunks of READER.addressesPerRead. Anything that fails fails the whole reading with a fixed code: there is
// no partial reading except the documented page cap, which the reading itself reports (`pages[].truncated`).
import * as z from 'zod/mini';

import { isAddress } from '@core/address';
import { READER } from '@core/constants';
import type { TokenProgramKind } from '@core/domain';
import { readCapped } from '@core/http';
import type { Clock, Fetch } from '@core/io';
import { tryParseU64 } from '@core/money';
import { bytesOfAddress, fromBase64 } from '@core/solana';
import { runPausing } from '@core/steps';
import { ACCOUNTS_PER_STEP, mintSteps, readingSteps, type PageInfo, type RawChainAccount, type ReadingProgress, type WalletReading } from '@core/wallet-reading';

export type ReadErrorCode = 'invalid_address' | 'api_error' | 'network' | 'bad_answer';

/** A failed read: a fixed code, and for `api_error` the typed code our API answered with. Never a message from the network. */
export class ReadError extends Error {
  readonly code: ReadErrorCode;
  readonly apiCode: string | undefined;
  readonly retryAfterMs: number | undefined;
  readonly rpcCode: number | undefined;
  /** With `coingecko_unavailable`: why, when the server says. */
  readonly reason: string | undefined;
  constructor(code: ReadErrorCode, apiCode?: string, details: { readonly retryAfterMs?: number | undefined; readonly rpcCode?: number | undefined; readonly reason?: string | undefined } = {}) {
    super(code);
    this.name = 'ReadError';
    this.code = code;
    this.apiCode = apiCode;
    this.retryAfterMs = details.retryAfterMs;
    this.rpcCode = details.rpcCode;
    this.reason = details.reason;
  }
}

export type RpcCall = (body: Readonly<Record<string, unknown>>) => Promise<unknown>;

const errorEnvelope = z.object({ error: z.object({ code: z.string(), retryAfterMs: z.optional(z.number()), rpcCode: z.optional(z.number()), reason: z.optional(z.string()) }) });
const resultEnvelope = z.object({ result: z.unknown() });

/** One request to one of our own routes: returns the `result`, or throws a ReadError. */
async function resultOf(fetch: Fetch, url: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  let text: string | null;
  try {
    response = await fetch(url, init);
    text = await readCapped(response, READER.maxAnswerBytes);
  } catch {
    throw new ReadError('network');
  }
  if (text === null) throw new ReadError('bad_answer');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ReadError('bad_answer');
  }
  if (!response.ok) {
    const failed = z.safeParse(errorEnvelope, json);
    throw failed.success ? new ReadError('api_error', failed.data.error.code, failed.data.error) : new ReadError('api_error');
  }
  const ok = z.safeParse(resultEnvelope, json);
  if (!ok.success) throw new ReadError('bad_answer');
  return ok.data.result;
}

/** A caller for one of our POST routes (`/api/rpc` unless told otherwise). */
export function createRpcCall(options: { readonly fetch: Fetch; readonly origin?: string; readonly path?: '/api/rpc' | '/api/send' | '/api/cg/tokens' | '/api/cg/listings' | '/api/jup/build' }): RpcCall {
  const url = `${options.origin ?? ''}${options.path ?? '/api/rpc'}`;
  return (body) => resultOf(options.fetch, url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
}

/** A caller for one of our GET routes that takes one public key in the query (SPEC A11). */
export function createLookup(options: { readonly fetch: Fetch; readonly origin?: string; readonly path: '/api/cg/token-info' | '/api/cg/token-pools' | '/api/cg/pool-ohlcv' }): RpcCall {
  return (query) => resultOf(options.fetch, `${options.origin ?? ''}${options.path}?${new URLSearchParams(query as Record<string, string>)}`, { method: 'GET' });
}

const wireAccount = z.object({ lamports: z.nullable(z.string()), owner: z.string(), data: z.tuple([z.string(), z.literal('base64')]) });
const pageResult = z.object({
  context: z.object({ slot: z.number() }),
  value: z.object({ accounts: z.array(z.object({ pubkey: z.string(), account: wireAccount })), paginationKey: z.nullable(z.string()) }),
});
const accountsResult = z.object({ value: z.array(z.nullable(wireAccount)) });

function toChain(account: z.infer<typeof wireAccount>, pubkey?: string): RawChainAccount {
  const lamports = account.lamports === null ? null : tryParseU64(account.lamports);
  if (lamports === undefined) throw new ReadError('bad_answer');
  return { ...(pubkey === undefined ? {} : { pubkey }), owner: account.owner, lamports, data: fromBase64(account.data[0]) };
}

function parse<S extends z.ZodMiniType>(schema: S, value: unknown): z.infer<S> {
  const result = z.safeParse(schema, value);
  if (!result.success) throw new ReadError('bad_answer');
  return result.data;
}

/** Byte order of two addresses (the order the provider pages in; base58 text order differs). */
const compareBytes = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

async function readPages(owner: string, program: TokenProgramKind, rpc: RpcCall, pause: () => Promise<void>, onPage: (arrived: number) => void): Promise<{ accounts: { program: TokenProgramKind; pubkey: string; chain: RawChainAccount }[]; page: PageInfo }> {
  const accounts: { program: TokenProgramKind; pubkey: string; chain: RawChainAccount }[] = [];
  const slots: number[] = [];
  let key: string | null = null;
  let pages = 0;
  const used = new Set<string>();
  // The cursor is keyset by address: everything on a page is above everything before it. Only that can contradict itself;
  // pages from different slots are normal.
  let highest: Uint8Array | null = null;
  let outOfOrder = false;
  do {
    const answer: z.infer<typeof pageResult> = parse(pageResult, await rpc({ method: 'getTokenAccountsByOwnerV2', owner, program, ...(key === null ? {} : { paginationKey: key }) }));
    pages += 1;
    slots.push(answer.context.slot);
    const before: Uint8Array | null = highest;
    for (const [n, entry] of answer.value.accounts.entries()) {
      if (n % ACCOUNTS_PER_STEP === 0) await pause();
      if (!isAddress(entry.pubkey)) throw new ReadError('bad_answer');
      const bytes = bytesOfAddress(entry.pubkey);
      if (before !== null && compareBytes(bytes, before) <= 0) outOfOrder = true;
      if (highest === null || compareBytes(bytes, highest) > 0) highest = bytes;
      accounts.push({ program, pubkey: entry.pubkey, chain: toChain(entry.account, entry.pubkey) });
    }
    onPage(answer.value.accounts.length);
    key = answer.value.paginationKey;
    if (key !== null && used.has(key)) throw new ReadError('bad_answer'); // a cursor that does not move would loop for ever
    if (key !== null) used.add(key);
  } while (key !== null && pages < READER.maxPagesPerProgram);
  return { accounts, page: { program, pages, slots, outOfOrder, truncated: key !== null } };
}

/** Runs the tasks `limit` at a time, in order of their index in the result. */
async function pool<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array<T>(tasks.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < tasks.length; i = next++) results[i] = await (tasks[i] as () => Promise<T>)();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

export interface ReadDeps {
  readonly rpc: RpcCall;
  readonly clock: Clock;
  /** A turn for the page between steps of decoding a large wallet (`yieldToBrowser`); without it the work runs straight through. */
  readonly pause?: () => Promise<void>;
  /** Told the accounts read so far while paging, then how many are classified. */
  readonly onProgress?: (progress: ReadingProgress) => void;
  /** Told how many token accounts have arrived, after each page of either program. */
  readonly onPage?: (accountsSoFar: number) => void;
}

const noPause = (): Promise<void> => Promise.resolve();

/** Reads and classifies every token account of `owner`, and the wallet's own SOL balance. Throws ReadError. */
export async function readWallet(owner: string, deps: ReadDeps): Promise<WalletReading> {
  if (!isAddress(owner)) throw new ReadError('invalid_address');
  const { rpc } = deps;
  const pause = deps.pause ?? noPause;
  let arrived = 0;
  const onPage = (more: number) => deps.onPage?.((arrived += more));
  const sets = await Promise.all((['token', 'token-2022'] as const).map((program) => readPages(owner, program, rpc, pause, onPage)));
  const tokenAccounts = sets.flatMap((s) => s.accounts);
  deps.onProgress?.({ done: 0, total: tokenAccounts.length });

  const wanted = [owner, ...(await runPausing(mintSteps(tokenAccounts), pause))];
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += READER.addressesPerRead) chunks.push(wanted.slice(i, i + READER.addressesPerRead));
  const answers = await pool(
    chunks.map((addresses) => async () => parse(accountsResult, await rpc({ method: 'getMultipleAccounts', addresses }))),
    READER.concurrency,
  );
  const rows = answers.flatMap((a, i) => {
    if (a.value.length !== (chunks[i] ?? []).length) throw new ReadError('bad_answer');
    return a.value;
  });
  const mints = new Map<string, RawChainAccount | null>();
  for (const [i, row] of rows.entries()) {
    if (i % ACCOUNTS_PER_STEP === 0) await pause();
    if (i > 0) mints.set(wanted[i] as string, row === null ? null : toChain(row));
  }
  const first = rows[0] ?? null;
  const reading = await runPausing(
    readingSteps({ owner, ownerAccount: first === null ? null : toChain(first), tokenAccounts, mints, pages: sets.map((s) => s.page), nowMs: deps.clock.now() }),
    pause,
    deps.onProgress,
  );
  deps.onProgress?.({ done: tokenAccounts.length, total: tokenAccounts.length });
  return reading;
}

