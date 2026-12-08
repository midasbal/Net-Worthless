// The world the executor and controller tests run in: the real gate, wallet session and executor over the chain model with a block
// height that moves with an injected clock; the wallet signs with the RFC 8032 vectors, and "send" only records what it was given.
import { ReadError, type RpcCall } from '@client/account-reader';
import { createExecutor, type ExecutorDeps } from '@client/executor';
import { createWalletSession } from '@client/wallet/session';
import type { SignatureStatus } from '@core/confirmation';
import { readRecord, type RecordStore } from '@core/run-record';
import { decodeTransaction, feeLamportsOf, fromBase64, signatureOf } from '@core/solana';

import { chain, type Token } from './chain-model';
import { signerAddress } from './signing';
import { addressFrom } from './token-bytes';
import { registryDouble, walletDouble, type DoubleOptions } from './wallet-double';

export const OWNER = signerAddress('one');
export const T0 = 1_800_000_000_000;
export const BLOCK_MS = 400;
export const START_HEIGHT = 1_000;

/** What happens to a transaction that was accepted. `late`: its status shows only once it is past expiry. */
export type Fate = 'lands' | 'fails' | 'lost' | 'late';
/** What one send call answers. `drop`: no answer, though it left. `refuse`: the preflight. */
export type Answer = 'ok' | 'drop' | 'refuse' | 'busy' | 'policy';

export interface Sent {
  readonly at: number;
  readonly height: number;
  readonly signature: string;
  readonly transaction: string;
}

interface WorldOptions {
  readonly fates?: readonly Fate[];
  readonly answers?: readonly Answer[];
  readonly wallet?: DoubleOptions;
  readonly balance?: bigint;
}

export function memory(): RecordStore & { data: Map<string, string>; broken: boolean } {
  const data = new Map<string, string>();
  const store = {
    data,
    broken: false,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (store.broken) throw new Error('QuotaExceededError');
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
  return store;
}

export async function world(tokens: Record<number, Token>, options: WorldOptions = {}) {
  const model = chain(tokens, { owner: OWNER, ...(options.balance === undefined ? {} : { balance: options.balance }) });
  let now = T0;
  const height = () => START_HEIGHT + Math.floor((now - T0) / BLOCK_MS);
  const sent: Sent[] = [];
  /** Per signature: when it can land last, and what the chain says of it. */
  const chainOf = new Map<string, { lastValid: number; status: (h: number) => SignatureStatus | null }>();
  const issued: number[] = [];
  const status = (err: unknown): SignatureStatus => ({ err, confirmationStatus: 'confirmed', confirmations: 1 });
  const offline = { reads: false };
  let answers = 0;
  /** What `getTransaction` says of a transaction that ran. */
  const records = new Map<string, unknown>();
  const lamportsOf = async (keys: readonly string[]) => ((await model.rpc({ method: 'getMultipleAccounts', addresses: keys })) as { value: ({ lamports: string } | null)[] }).value.map((a) => a?.lamports ?? '0');
  /** Applies it to the chain, as it would land or fail there, and records it. */
  const ran = async (signature: string, transaction: string, error: unknown) => {
    const tx = decodeTransaction(fromBase64(transaction));
    const keys = tx.staticKeys;
    const before = await lamportsOf(keys);
    if (error === null) model.land(transaction);
    const fee = feeLamportsOf(tx);
    const after = error === null ? await lamportsOf(keys) : before.map((l, i) => (keys[i] === OWNER ? String(BigInt(l) - fee) : l));
    records.set(signature, { meta: { err: error, fee: Number(fee), preBalances: before, postBalances: after }, transaction: { signatures: [signature], message: { accountKeys: keys.map((pubkey) => ({ pubkey })) } } });
  };

  const rpc: RpcCall = async (body) => {
    if (offline.reads) throw new ReadError('network');
    const method = body['method'];
    if (method === 'getLatestBlockhash') {
      issued.push(height() + 150);
      // A new one each time, as the network gives: the same instructions then make a different signature.
      return { value: { blockhash: addressFrom(900_000 + issued.length), lastValidBlockHeight: height() + 150 } };
    }
    if (method === 'getBlockHeight') return height();
    if (method === 'getSignatureStatuses') return { value: (body['signatures'] as string[]).map((s) => chainOf.get(s)?.status(height()) ?? null) };
    if (method === 'getTransaction') return records.get(String(body['signature'])) ?? null;
    if (method === 'getBalance') return { value: (await lamportsOf([OWNER]))[0] };
    return model.rpc(body);
  };

  const send: RpcCall = async (body) => {
    const transaction = String(body['transaction']);
    const signature = signatureOf(fromBase64(transaction));
    sent.push({ at: now, height: height(), signature, transaction });
    const answer = options.answers?.[answers++] ?? 'ok';
    if (answer === 'busy') throw new ReadError('api_error', 'rate_limited', { retryAfterMs: 5_000 });
    if (answer === 'policy') throw new ReadError('api_error', 'rejected');
    if (answer === 'refuse') throw new ReadError('api_error', 'rpc_error', { rpcCode: -32002 });
    if (!chainOf.has(signature)) {
      const fate = options.fates?.[chainOf.size] ?? 'lands';
      const lastValid = issued.at(-1) ?? 0;
      const error = fate === 'fails' ? { InstructionError: [3, { Custom: 11 }] } : null;
      if (fate !== 'lost') await ran(signature, transaction, error);
      chainOf.set(signature, { lastValid, status: (h) => (fate === 'lost' || (fate === 'late' && h <= lastValid + 6) ? null : status(error)) });
    }
    if (answer === 'drop') throw new ReadError('network');
    return { signature };
  };

  const wallet = walletDouble(options.wallet);
  const session = createWalletSession(registryDouble([wallet.wallet]).registry);
  await session.connect('Phantom', OWNER);
  const storage = memory();
  /** The tab's session storage: it outlives a reload, so a second executor over these deps sees it. */
  const receipts = memory();
  const sleeps = { crashAfter: Number.POSITIVE_INFINITY };
  const deps: ExecutorDeps = {
    rpc,
    send,
    storage,
    receipts,
    session,
    clock: { now: () => now },
    sleep: async (ms) => {
      now += ms;
      if (sent.length >= sleeps.crashAfter) throw new Error('the tab was closed');
    },
    random: () => 0.5,
    pause: async () => {},
  };
  return { model, deps, storage, wallet, sent, chainOf, offline, sleeps, height, executor: () => createExecutor(deps), pass: (blocks: number) => void (now += blocks * BLOCK_MS), pending: () => readRecord(storage, OWNER).pending };
}
