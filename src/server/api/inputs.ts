// The input of every route (roadmap R0.8): strict zod schemas, no unknown keys, caps from the constants. A wallet address or a
// transaction is only ever read from a POST body.
import 'server-only';

import { z } from 'zod';

import { isAddress, isMint, isSignature } from '@core/address';
import { API, BATCH, MINT_LIST_MAX } from '@core/constants';
import { tryParseU64 } from '@core/money';

const address = z.string().refine((s) => isAddress(s), { error: 'not an address' });
const mint = z.string().refine((s) => isMint(s), { error: 'not a mint' });
const signature = z.string().refine((s) => isSignature(s), { error: 'not a signature' });
const u64 = z.string().refine((s) => tryParseU64(s) !== undefined, { error: 'not a u64' });
export const base64Transaction = z
  .string()
  .min(4)
  .max(API.maxTransactionBase64Chars)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((s) => s.length % 4 === 0, { error: 'not a base64 length' });
const unique = <T>(list: readonly T[]) => new Set(list).size === list.length;
const mints = (max: number) => z.array(mint).min(1).max(max).refine(unique, { error: 'duplicate' });

// ---- /api/rpc: the method decides the fields; the server builds the positional params ----------------------------------

export const RPC_METHODS = ['getTokenAccountsByOwnerV2', 'getBalance', 'getMultipleAccounts', 'simulateTransaction', 'getSignatureStatuses', 'getLatestBlockhash', 'getBlockHeight', 'getTransaction', 'getPriorityFeeEstimate'] as const;

export const rpcEnvelope = z.looseObject({ method: z.string().max(64) });

export const rpcInput = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('getTokenAccountsByOwnerV2'), owner: address, program: z.enum(['token', 'token-2022']), paginationKey: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,64}$/).optional() }),
  z.strictObject({ method: z.literal('getBalance'), owner: address }),
  z.strictObject({ method: z.literal('getMultipleAccounts'), addresses: z.array(address).min(1).max(API.maxMultipleAccounts) }),
  z.strictObject({ method: z.literal('simulateTransaction'), transaction: base64Transaction, accounts: z.array(address).max(API.maxSimulationAccounts).default([]) }),
  z.strictObject({ method: z.literal('getSignatureStatuses'), signatures: z.array(signature).min(1).max(API.maxSignatureStatuses) }),
  z.strictObject({ method: z.literal('getLatestBlockhash') }),
  z.strictObject({ method: z.literal('getBlockHeight') }),
  z.strictObject({ method: z.literal('getTransaction'), signature }),
  z.strictObject({ method: z.literal('getPriorityFeeEstimate'), accountKeys: z.array(address).min(1).max(20) }),
]);
export type RpcInput = z.output<typeof rpcInput>;

// ---- /api/send ------------------------------------------------------------------------------------------------------

const program = z.enum(['token', 'token-2022']);
const burn = z.strictObject({ account: address, mint, rawAmount: u64, decimals: z.number().int().min(0).max(255), program });
const closePlan = z.strictObject({
  closes: z.array(z.strictObject({ account: address, program })).min(1).max(BATCH.maxClosesPerTransaction),
  burns: z.array(burn).max(BATCH.maxBurnClosePairsPerTransaction),
  harvests: z.array(z.strictObject({ mint, sources: z.array(address).min(1).max(BATCH.maxClosesPerTransaction) })).max(BATCH.maxClosesPerTransaction).default([]), // one per fee mint: up to one per close
});
const sale = z.strictObject({
  inputAccount: address,
  inputMint: z.strictObject({ address: mint, token2022: z.boolean(), transferHookProgram: address.nullable(), unknownExtension: z.boolean() }),
  requestedAmount: u64,
  minimumReceived: u64,
});

export const sendInput = z.discriminatedUnion('purpose', [
  // `prepared` is the unsigned transaction the client handed to the wallet; `transaction` is what came back signed.
  z.strictObject({ purpose: z.literal('close'), user: address, transaction: base64Transaction, prepared: base64Transaction, plan: closePlan }),
  z.strictObject({ purpose: z.literal('burn-close'), user: address, transaction: base64Transaction, prepared: base64Transaction, plan: closePlan }),
  z.strictObject({ purpose: z.literal('swap'), user: address, transaction: base64Transaction, prepared: base64Transaction, sale }),
]);
export type SendInput = z.output<typeof sendInput>;

// ---- /api/jup/build -------------------------------------------------------------------------------------------------

export const buildInput = z.strictObject({ inputMint: mint, outputMint: mint, amount: u64, taker: address, slippageBps: z.number().int().min(0).max(10_000) });

// ---- CoinGecko ------------------------------------------------------------------------------------------------------

export const tokensInput = z.strictObject({ mints: mints(MINT_LIST_MAX.tokensMulti), inactiveSource: z.boolean().optional() });
/** Each holding's mint with the symbol and name CoinGecko gave it (empty when it gave none): public text, sanitised again by the index's reader. */
export const listingsInput = z.strictObject({
  tokens: z.array(z.strictObject({ mint, symbol: z.string().max(64), name: z.string().max(256) })).min(1).max(MINT_LIST_MAX.tokensMulti),
});
export const mintQuery = z.strictObject({ mint });
export const ohlcvQuery = z.strictObject({ pool: mint, mint, before: z.string().regex(/^\d{1,11}$/).optional() });
export const noInput = z.strictObject({});
