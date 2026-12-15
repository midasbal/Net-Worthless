// The world the sale tests run in: the real server build route (over a scripted Jupiter and Helius), the real order client, the real
// browser check through a modelled independent RPC, and the real executor and wallet session. The chain is a small model of one
// holding; the wallet signs with the RFC 8032 vectors, and "send" only records what it was given and marks it landed.
import { createRpcCall, readWallet, type RpcCall } from '@client/account-reader';
import { createExecutor, type ExecutorDeps, type TabLocks } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createPublicNodeClient } from '@client/publicnode';
import { createSaleController, type SaleRequest } from '@client/sale-controller';
import { createWalletSession } from '@client/wallet/session';
import type { Mint } from '@core/address';
import { JUPITER_EVENT_AUTHORITY, PROGRAM_IDS, RENT_SYSVAR, WRAPPED_SOL_MINT } from '@core/constants';
import type { SignatureStatus } from '@core/confirmation';
import type { TokenAccount } from '@core/domain';
import { holdingsOf, UNCHECKED, valueHolding, type MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  associatedTokenAddress,
  base58Of32Bytes,
  closedAccountsOf,
  decodeTransaction,
  feeLamportsOf,
  fromBase64,
  lookupTablesFromAccounts,
  routeArgumentsOf,
  signatureOf,
  toBase64,
  writableAccountsOf,
} from '@core/solana';

import { makeApi, request as apiRequest, jsonOf } from './api';
import { chain, SYSVAR, sysvarOf } from './chain-model';
import { memory } from './execution-world';
import { signerAddress } from './signing';
import { encodeLookupTableAccount } from './solana';
import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes, u64 } from './token-bytes';
import { registryDouble, walletDouble, type DoubleOptions } from './wallet-double';

export const OWNER = signerAddress('one');
export const MINT = addressFrom(50) as Mint;
export const TABLE = addressFrom(700);
export const T0 = 1_800_000_000_000;
const HEIGHT = 1_000;
const TOKEN_ACCOUNT_RENT = 2_039_280n;

export interface SaleWorldOptions {
  /** Empty accounts the wallet also has, each holding 2,039,280 lamports. */
  readonly empties?: number;
  /** The network's rent per byte-year (the sysvar a sale reads); the test chain's own is 6,960, the mainnet's of 2026-12-11 is 2,575. */
  readonly rentPerByte?: bigint;
  /** The route instruction Jupiter builds: the shared form (default) or the direct `route_v2`. */
  readonly route?: 'shared' | 'direct';
  /** Raw units held (6 decimals). */
  readonly amount?: bigint;
  readonly balance?: bigint;
  /** A Token-2022 holding with these account extensions and, on the mint, these. */
  readonly token2022?: { readonly account?: readonly Uint8Array[]; readonly mint?: readonly Uint8Array[] };
  /** The holding sits in an account that is not the associated one. */
  readonly elsewhere?: boolean;
  readonly frozen?: boolean;
  /** Lamports of wrapped SOL already in the user's associated wrapped-SOL account. */
  readonly wrapped?: bigint;
  /** Jupiter's two answers. `outOrder` is the quote's output, `outBuild` the build's; impacts as each endpoint writes them. */
  readonly outOrder?: bigint;
  readonly outBuild?: bigint;
  readonly orderImpact?: number;
  readonly buildImpact?: string;
  readonly wallet?: DoubleOptions;
  readonly tabLocks?: TabLocks;
  /** The relay takes the transaction and the network never shows it: a sale whose fate cannot be learned. */
  readonly dropped?: boolean;
}

const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

function base58(bytes: Uint8Array): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = bytes.reduce((n, b) => n * 256n + BigInt(b), 0n);
  let out = '';
  for (; value > 0n; value /= 58n) out = alphabet[Number(value % 58n)]! + out;
  const zeros = bytes.findIndex((b) => b !== 0);
  return '1'.repeat(zeros === -1 ? bytes.length : zeros) + out;
}
const u16 = (n: number) => Uint8Array.from([n & 0xff, n >> 8]);
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

export async function saleWorld(options: SaleWorldOptions = {}) {
  const program = options.token2022 ? 'token-2022' : 'token';
  const tokenProgram = options.token2022 ? TOKEN_2022 : TOKEN;
  const ata = await associatedTokenAddress(OWNER, MINT, program);
  const wrappedAta = await associatedTokenAddress(OWNER, WRAPPED_SOL_MINT, 'token');
  const account = options.elsewhere ? addressFrom(60) : ata;
  const [programSource, programDestination, authority, events] = [61, 62, 63, 64].map(addressFrom) as [string, string, string, string];

  let now = T0;
  const height = () => HEIGHT + Math.floor((now - T0) / 400);
  let held = options.amount ?? 5_000_000n;
  let balance = options.balance ?? 100_000_000n;
  let wrapped = options.wrapped;

  /** Knobs a test may turn between steps (test-input). */
  const knobs = {
    outOrder: options.outOrder ?? 1_000_000n,
    outBuild: options.outBuild ?? options.outOrder ?? 1_000_000n,
    orderImpact: options.orderImpact ?? -0.5,
    buildImpact: options.buildImpact ?? '0.005',
    /** Jupiter's quote endpoint: 'down', or a 400 it words like this. */
    order: null as null | 'down' | 'Insufficient liquidity' | 'Failed to get quotes',
    build: null as null | 'Insufficient liquidity' | 'Failed to get quotes',
    /** Changes the build answer before the server sees it, as a hostile or broken Jupiter would. */
    alter: null as null | ((body: BuildBody) => BuildBody),
    /** What the independent RPC says a lookup table holds, instead of what it holds. */
    table: null as null | ((addresses: string[]) => string[]),
    /** SOL the route really pays when the sale lands, if not what it quoted (a price that moved within the slippage). */
    paid: null as null | bigint,
    /** What the independent RPC says the input mint is, instead of what our own server says (R6.1). */
    nodeMint: null as null | { owner: string; lamports: bigint; data: Uint8Array },
  };
  const asked = { order: 0, build: 0, node: 0 };

  // The source and the program's own accounts are loaded through a lookup table.
  const table = [programSource, programDestination, authority, events, account];

  interface BuildBody {
    computeBudgetInstructions: unknown[];
    setupInstructions: unknown[];
    swapInstruction: { programId: string; accounts: ReturnType<typeof meta>[]; data: string };
    cleanupInstruction: unknown;
    addressesByLookupTableAddress: Record<string, string[]>;
    blockhashWithMetadata: { blockhash: number[]; lastValidBlockHeight: number };
    inAmount: string;
    outAmount: string;
    otherAmountThreshold: string;
    priceImpactPct: string;
    slippageBps: number;
  }
  const buildBody = (amount: bigint, slippageBps: number): BuildBody => ({
    computeBudgetInstructions: [{ programId: PROGRAM_IDS.computeBudget, accounts: [], data: toBase64(join(Uint8Array.of(3), u64(1_000n))) }],
    setupInstructions: [{ programId: PROGRAM_IDS.associatedToken, accounts: [meta(OWNER, true, true), meta(wrappedAta, false, true), meta(OWNER, false, false), meta(WRAPPED_SOL_MINT, false, false), meta(PROGRAM_IDS.system, false, false), meta(TOKEN, false, false)], data: toBase64(Uint8Array.of(1)) }],
    swapInstruction:
      options.route === 'direct'
        ? {
            // `route_v2`, as the live builds lay it out (planning/ROUTE_V2_DESIGN.md): the user's own accounts, the optional account absent.
            programId: PROGRAM_IDS.jupiterV6,
            accounts: [meta(OWNER, true, false), meta(account, false, true), meta(wrappedAta, false, true), meta(MINT, false, false), meta(WRAPPED_SOL_MINT, false, false), meta(tokenProgram, false, false), meta(TOKEN, false, false), meta(PROGRAM_IDS.jupiterV6, false, false), meta(JUPITER_EVENT_AUTHORITY, false, false), meta(PROGRAM_IDS.jupiterV6, false, false), meta(programSource, false, true), meta(programDestination, false, true)],
            data: toBase64(join(Uint8Array.of(187, 100, 250, 204, 49, 196, 175, 20), u64(amount), u64(knobs.outBuild), u16(slippageBps), u16(0), u16(0), Uint8Array.of(1, 0, 0, 0), Uint8Array.of(0, 0, 0, 0, 0))),
          }
        : {
            programId: PROGRAM_IDS.jupiterV6,
            accounts: [meta(authority, false, false), meta(OWNER, true, false), meta(account, false, true), meta(programSource, false, true), meta(programDestination, false, true), meta(wrappedAta, false, true), meta(MINT, false, false), meta(WRAPPED_SOL_MINT, false, false), meta(tokenProgram, false, false), meta(TOKEN, false, false), meta(events, false, false), meta(PROGRAM_IDS.jupiterV6, false, false)],
            data: toBase64(join(Uint8Array.of(209, 152, 83, 147, 124, 254, 216, 233, 0), u64(amount), u64(knobs.outBuild), u16(slippageBps), u16(0), u16(0), Uint8Array.of(1, 0, 0, 0), Uint8Array.of(0, 0, 0, 0, 0))),
          },
    cleanupInstruction: { programId: TOKEN, accounts: [meta(wrappedAta, false, true), meta(OWNER, false, true), meta(OWNER, true, false)], data: toBase64(Uint8Array.of(9)) },
    addressesByLookupTableAddress: { [TABLE]: table },
    blockhashWithMetadata: { blockhash: [...new Uint8Array(32).fill(7)], lastValidBlockHeight: height() + 150 },
    inAmount: amount.toString(),
    outAmount: knobs.outBuild.toString(),
    otherAmountThreshold: ((knobs.outBuild * BigInt(10_000 - slippageBps)) / 10_000n).toString(),
    priceImpactPct: knobs.buildImpact,
    slippageBps,
  });

  const tokenData = () =>
    tokenAccountBytes({ mint: MINT, owner: OWNER, amount: held, ...(options.frozen ? { state: 'frozen' as const } : {}), ...(options.token2022 ? { extensions: [...(options.token2022.account ?? [])] } : {}) });
  /** What the chain holds now, in the shape both RPCs answer with. */
  const row = (address: string): { owner: string; lamports: bigint; data: Uint8Array } | null => {
    if (address === OWNER) return { owner: PROGRAM_IDS.system, lamports: balance, data: new Uint8Array(0) };
    if (address === account) return { owner: tokenProgram, lamports: TOKEN_ACCOUNT_RENT, data: tokenData() };
    if (address === MINT) return { owner: tokenProgram, lamports: 1_461_600n, data: mintBytes({ decimals: 6, ...(options.token2022 ? { extensions: [...(options.token2022.mint ?? [])] } : {}) }) };
    if (address === wrappedAta) return wrapped === undefined ? null : { owner: TOKEN, lamports: TOKEN_ACCOUNT_RENT + wrapped, data: tokenAccountBytes({ mint: WRAPPED_SOL_MINT, owner: OWNER, amount: wrapped }) };
    if (address === RENT_SYSVAR) return { owner: 'Sysvar1111111111111111111111111111111111111', lamports: 1_009_200n, data: options.rentPerByte === undefined ? SYSVAR : sysvarOf(options.rentPerByte) };
    if (address === TABLE) return { owner: ADDRESS_LOOKUP_TABLE_PROGRAM, lamports: 1_000_000n, data: encodeLookupTableAccount(table) };
    return null;
  };
  const tables = () => lookupTablesFromAccounts([{ address: TABLE, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: encodeLookupTableAccount(table) }]);

  const api = makeApi({
    helius: (body) => {
      if (body.method === 'getMultipleAccounts') return { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: (body.params[0] as string[]).map((a) => (a === TABLE ? { lamports: 1_000_000, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: [toBase64(encodeLookupTableAccount(table)), 'base64'], executable: false } : null)) } } };
      if (body.method === 'simulateTransaction') return { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { logs: [], err: null, unitsConsumed: 80_000 } } } };
      if (body.method === 'sendTransaction') return { status: 200, body: { jsonrpc: '2.0', id: 1, result: signatureOf(fromBase64(body.params[0] as string)) } };
      return { status: 500, body: {} };
    },
    jupiter: (_body, call) => {
      asked.build += 1;
      if (knobs.build) return { status: 400, body: { error: knobs.build } };
      const q = new URL(call.url).searchParams;
      const body = buildBody(BigInt(q.get('amount')!), parseInt(q.get('slippageBps')!, 10));
      return { status: 200, body: knobs.alter ? knobs.alter(body) : body };
    },
  });

  const orderFetch = async (input: unknown): Promise<Response> => {
    asked.order += 1;
    if (knobs.order === 'down') return new Response('{}', { status: 500 });
    if (knobs.order) return Response.json({ error: knobs.order }, { status: 400 });
    const amount = new URL(String(input), 'https://jup.test').searchParams.get('amount')!;
    return Response.json({ inAmount: amount, outAmount: knobs.outOrder.toString(), priceImpact: knobs.orderImpact, router: 'metis' });
  };
  const order = createJupiterOrderClient({
    io: {
      clock: { now: () => now },
      sleep: async (ms) => void (now += ms),
      random: () => 0.5,
      log: () => undefined,
      fetch: (input) => orderFetch(input),
    },
  }).order;

  /** The independent RPC: reads the model, and simulates by applying what the route and the cleanup say. */
  const nodeFetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
        asked.node += 1;
        const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
        const wire = (r: ReturnType<typeof row>) => (r ? { lamports: parseInt(r.lamports.toString(), 10), owner: r.owner, data: [toBase64(r.data), 'base64'] } : null);
        if (method === 'getMultipleAccounts') {
          const value = (params[0] as string[]).map((a) => (a === MINT && knobs.nodeMint ? wire(knobs.nodeMint) : a === TABLE && knobs.table ? wire({ owner: ADDRESS_LOOKUP_TABLE_PROGRAM, lamports: 1_000_000n, data: encodeLookupTableAccount(knobs.table([...table])) }) : wire(row(a))));
          return Response.json({ jsonrpc: '2.0', id: 1, result: { value } });
        }
        const [base64, config] = params as [string, { accounts: { addresses: string[] } }];
        const tx = decodeTransaction(fromBase64(base64), tables());
        const route = routeArgumentsOf(tx);
        const closed = new Set(closedAccountsOf(tx));
        const after = (a: string) => {
          const before = row(a);
          if (closed.has(a)) return null;
          if (a === OWNER) return wire({ ...before!, lamports: balance - feeLamportsOf(tx) + (route?.quotedOutAmount ?? 0n) + (wrapped === undefined ? 0n : TOKEN_ACCOUNT_RENT + wrapped) });
          if (a === account) return wire({ ...before!, data: tokenAccountBytes({ mint: MINT, owner: OWNER, amount: held - (route?.inAmount ?? 0n), ...(options.token2022 ? { extensions: [...(options.token2022.account ?? [])] } : {}) }) });
          return wire(before);
        };
        return Response.json({ jsonrpc: '2.0', id: 1, result: { value: { err: null, unitsConsumed: 80_000, accounts: config.accounts.addresses.map(after) } } });
  };
  const node = createPublicNodeClient({ io: { clock: { now: () => now }, sleep: async () => {}, random: () => 0.5, log: () => undefined, fetch: (url, init) => nodeFetch(url, init) } });

  const sent: { body: Record<string, unknown>; signature: string }[] = [];
  const records = new Map<string, unknown>();
  /** Applies a sent sale to the model and keeps what the chain would say of it. */
  const land = (base64: string, signature: string) => {
    const tx = decodeTransaction(fromBase64(base64), tables());
    // The fee payer first, as in a message.
    const keys = [...new Set([OWNER, ...writableAccountsOf(tx)])];
    const route = routeArgumentsOf(tx)!;
    const fee = feeLamportsOf(tx);
    const lamports = () => keys.map((k) => (row(k)?.lamports ?? 0n).toString());
    const tokens = () =>
      keys.flatMap((k, accountIndex) => (k === account ? [{ accountIndex, mint: MINT, uiTokenAmount: { amount: held.toString(), decimals: 6 } }] : k === wrappedAta && wrapped !== undefined ? [{ accountIndex, mint: WRAPPED_SOL_MINT, uiTokenAmount: { amount: wrapped.toString(), decimals: 9 } }] : []));
    const preBalances = lamports();
    const preTokenBalances = tokens();
    balance += (knobs.paid ?? route.quotedOutAmount) - fee + (wrapped === undefined ? 0n : TOKEN_ACCOUNT_RENT + wrapped);
    held -= route.inAmount;
    wrapped = undefined;
    // As `getTransaction` writes instructions it does not parse: the program, base58 data and the account addresses.
    const instructions = tx.instructions.map((i) => ({ programId: i.programId, data: base58(i.data), accounts: i.accounts.map((a) => a.address) }));
    records.set(signature, { meta: { err: null, fee: parseInt(fee.toString(), 10), preBalances, postBalances: lamports(), preTokenBalances, postTokenBalances: tokens() }, transaction: { signatures: [signature], message: { accountKeys: keys.map((pubkey) => ({ pubkey })), instructions } } });
  };

  const status: SignatureStatus = { err: null, confirmationStatus: 'confirmed', confirmations: 1 };
  const rpc: RpcCall = async (body) => {
    switch (body['method']) {
      case 'getMultipleAccounts':
        return { value: (body['addresses'] as string[]).map((a) => ((r) => (r ? { lamports: r.lamports.toString(), owner: r.owner, data: [toBase64(r.data), 'base64'] } : null))(row(a))) };
      case 'getBlockHeight':
        return height();
      case 'getLatestBlockhash':
        return { value: { blockhash: base58Of32Bytes(new Uint8Array(32).fill(9)), lastValidBlockHeight: height() + 150 } };
      case 'getSignatureStatuses':
        return { value: (body['signatures'] as string[]).map((s) => (records.has(s) ? status : null)) };
      case 'getTransaction':
        return records.get(String(body['signature'])) ?? null;
      case 'getBalance':
        return { value: balance.toString() };
      default:
        throw new Error(`unexpected ${String(body['method'])}`);
    }
  };

  const wallet = walletDouble(options.wallet);
  const session = createWalletSession(registryDouble([wallet.wallet]).registry);
  await session.connect('Phantom', OWNER);
  const storage = memory();
  const deps: ExecutorDeps = {
    rpc,
    send: async (body) => {
      const transaction = String(body['transaction']);
      const signature = signatureOf(fromBase64(transaction));
      sent.push({ body: body as Record<string, unknown>, signature });
      if (options.dropped !== true) land(transaction, signature);
      return { signature };
    },
    storage,
    session,
    clock: { now: () => now },
    sleep: async (ms) => void (now += ms),
    random: () => 0.5,
    pause: async () => {},
    ...(options.tabLocks ? { tabLocks: options.tabLocks } : {}),
  };
  const executor = createExecutor(deps);
  const buildFetch = (_url: unknown, init?: RequestInit): Promise<Response> => api.routes.build(new Request('https://app.test/api/jup/build', { ...init, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } }));
  const build = createRpcCall({ fetch: buildFetch as never, path: '/api/jup/build' });
  // The whole wallet, read only when a sale is short of SOL: these empty accounts and the holding (test-input).
  const empties = chain(Object.fromEntries(Array.from({ length: options.empties ?? 0 }, (_, i) => [i, {}])), { owner: OWNER, balance });
  const whole = (owner: string) => readWallet(owner, { rpc: empties.rpc, clock: deps.clock });
  const controller = createSaleController({ rpc, build, order, node, wallet: whole, solPrice: async () => ({ usd: parseDecimal('100'), fetchedAt: now }), executor, session, clock: deps.clock });

  /** The holding as the row has it; `symbol` null is a token CoinGecko does not name (no market reading). */
  const holding = (usd: string | null = '2', symbol: string | null = 'TKN') => {
    const chain = { address: account, program, mint: MINT, owner: OWNER, amount: held, decimals: 6, frozen: options.frozen ?? false, isNative: false, mintExtensions: [], display: null, condition: { kind: 'holding' } } as unknown as TokenAccount;
    const reading: MarketReading = { marketData: 'read', fetchedAt: now, token: { name: 'Token' as never, symbol: (symbol ?? '') as never, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal('1000'), volume24hUsd: null, topPools: [] }, price: usd === null ? null : { usd: parseDecimal(usd), status: 'current', lastTradeAt: null } };
    return valueHolding(holdingsOf([chain])[0]!, symbol === null ? UNCHECKED : reading);
  };
  const viewed = { address: OWNER, ownerKind: 'wallet' as const };
  const review = (over: Partial<SaleRequest> = {}) => controller.review(viewed, { holding: holding(), rowQuote: null, ...over });
  /** The relay's own judgement of what was sent: the real `/api/send` route. */
  const relayed = async (body: Record<string, unknown>) => jsonOf(await api.routes.send(apiRequest('POST', '/api/send', body)));

  return { controller, executor, viewed, review, holding, knobs, asked, wallet, sent, account, wrappedAta, relayed, storage, deps, ext: EXT, pass: (ms: number) => void (now += ms), served: { rpc, build: buildFetch, node: nodeFetch, order: orderFetch, row, empties, held: () => held, balance: () => balance } };
}
