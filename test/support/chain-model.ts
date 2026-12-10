// A small model of the chain for the gate and executor tests: it refuses what the token programs refuse (codes 11, 17, 35, a
// gone account) and applies the runtime's fee-payer rule. It lets the loops run; that the real chain answers the same way is what
// the live runs show.
import { type RpcCall } from '@client/account-reader';
import type { GateResult } from '@client/simulation-gate';
import { LIGHTHOUSE, PROGRAM_IDS, RENT_SYSVAR } from '@core/constants';
import { covers } from '@core/funding';
import { closedAccountsOf, decodeTransaction, feeLamportsOf, fromBase64, toBase64 } from '@core/solana';

import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes, u64 } from './token-bytes';

export const OWNER = addressFrom(10);
export const RENT = 2_039_280n;
/** 6,960 lamports per byte-year, 1 year: an empty account's minimum is 890,880. */
/** The Rent sysvar's bytes: lamports per byte-year (u64), the exemption threshold in years (f64), the burn percent. */
export const sysvarOf = (perByteYear: bigint, yearsThreshold = 1): Uint8Array => {
  const years = new Uint8Array(8);
  new DataView(years.buffer).setFloat64(0, yearsThreshold, true);
  return Uint8Array.from([...u64(perByteYear), ...years, 50]);
};
export const SYSVAR = sysvarOf(6_960n);
export const MINIMUM = 890_880n;

export interface Token {
  amount?: bigint;
  frozen?: boolean;
  withheld?: bigint;
  /** A Token-2022 account of the fee mint (it can hold withheld fees). */
  fee?: boolean;
  /** The harvest passes over it without failing, as the program does with a wrong source. */
  skipsHarvest?: boolean;
  /** The program refuses to close it with this code, though a read shows nothing wrong. */
  refuses?: number;
  /** A classic mint of its own instead of the plain one, and who may mint it. */
  mint?: string;
  mintAuthority?: string;
  /** An approval on the account: who may move up to this much of it. */
  delegate?: string;
  delegatedAmount?: bigint;
}

export const FEE_MINT = addressFrom(12);
export const PLAIN_MINT = addressFrom(11);
export const account = (n: number) => addressFrom(10_000 + n);

export function chain(tokens: Record<number, Token>, options: { owner?: string; balance?: bigint; estimate?: number; afterFirstRead?: (c: Map<number, Token>) => void; shortBy?: bigint; simulationError?: unknown; units?: number } = {}) {
  const OWNER_OF = options.owner ?? OWNER;
  const state = new Map(Object.entries(tokens).map(([n, t]) => [Number(n), { ...t }]));
  let balance = options.balance ?? 1_000_000_000n;
  let reads = 0;
  const calls: string[] = [];
  const isFee = (t: Token) => t.fee === true || t.withheld !== undefined;
  const wireOf = (address: string, over?: bigint): unknown => {
    const wire = (owner: string, lamports: bigint, data: Uint8Array) => ({ lamports: String(lamports), owner, data: [toBase64(data), 'base64'] });
    if (address === OWNER_OF) return (over ?? balance) === 0n ? null : wire(PROGRAM_IDS.system, over ?? balance, new Uint8Array(0));
    if (address === RENT_SYSVAR) return wire('Sysvar1111111111111111111111111111111111111', 1_009_200n, SYSVAR);
    if (address === PLAIN_MINT) return wire(TOKEN, 1_461_600n, mintBytes({ decimals: 6 }));
    if (address === FEE_MINT) return wire(TOKEN_2022, 1_461_600n, mintBytes({ decimals: 6, extensions: [EXT.transferFeeConfig()] }));
    const own = [...state.values()].find((t) => t.mint === address);
    if (own) return wire(TOKEN, 1_461_600n, mintBytes({ decimals: 6, ...(own.mintAuthority ? { mintAuthority: own.mintAuthority } : {}) }));
    for (const [n, t] of state) {
      if (account(n) !== address) continue;
      const data = tokenAccountBytes({ mint: t.mint ?? (isFee(t) ? FEE_MINT : PLAIN_MINT), owner: OWNER_OF, amount: t.amount ?? 0n, ...(t.delegate === undefined ? {} : { delegate: t.delegate, delegatedAmount: t.delegatedAmount ?? 0n }), ...(t.frozen ? { state: 'frozen' as const } : {}), ...(isFee(t) ? { extensions: [EXT.transferFeeAmount(t.withheld ?? 0n)] } : {}) });
      return wire(isFee(t) ? TOKEN_2022 : TOKEN, RENT, data);
    }
    return null;
  };

  function simulate(base64: string, addresses: string[], commit = false) {
    const tx = decodeTransaction(fromBase64(base64));
    const fee = feeLamportsOf(tx);
    const fail = (err: unknown) => ({ value: { err, logs: [], unitsConsumed: 100, accounts: null } });
    if (options.simulationError !== undefined) return fail(options.simulationError);
    if (balance === 0n) return fail('AccountNotFound');
    if (!covers(balance, fee, MINIMUM)) return fail(balance < fee ? 'InsufficientFundsForFee' : { InsufficientFundsForRent: { account_index: 0 } });
    const after = new Map([...state].map(([n, t]) => [account(n), { ...t }]));
    let wallet = balance - fee;
    for (const [index, instruction] of tx.instructions.entries()) {
      const refuse = (code: number | string) => fail({ InstructionError: [index, typeof code === 'number' ? { Custom: code } : code] });
      const [kind, sub] = instruction.data;
      if (instruction.programId === PROGRAM_IDS.computeBudget || instruction.programId === LIGHTHOUSE.programId) continue;
      if (kind === 26 && sub === 4) {
        for (const source of instruction.accounts.slice(1)) {
          const t = after.get(source.address);
          if (t && !t.skipsHarvest) t.withheld = 0n;
        }
        continue;
      }
      const address = instruction.accounts[0]?.address as string;
      const t = after.get(address);
      if (!t) return refuse('IncorrectProgramId');
      if (kind === 15) {
        if (t.frozen) return refuse(17);
        const amount = new DataView(instruction.data.buffer, instruction.data.byteOffset).getBigUint64(1, true);
        if ((t.amount ?? 0n) < amount) return refuse(1);
        t.amount = (t.amount ?? 0n) - amount;
      } else {
        if ((t.amount ?? 0n) !== 0n) return refuse(11);
        if ((t.withheld ?? 0n) > 0n) return refuse(35);
        if (t.refuses !== undefined) return refuse(t.refuses);
        after.delete(address);
        wallet += RENT;
      }
    }
    if (commit) {
      for (const n of [...state.keys()]) {
        const t = after.get(account(n));
        if (t) state.set(n, t);
        else state.delete(n);
      }
      balance = wallet;
    }
    const closed = new Set(closedAccountsOf(tx));
    return { value: { err: null, logs: [], unitsConsumed: options.units ?? 100, accounts: addresses.map((a) => (closed.has(a) ? null : a === OWNER_OF ? wireOf(OWNER_OF, wallet - (options.shortBy ?? 0n)) : wireOf(a))) } };
  }

  const rpc: RpcCall = async (body) => {
    const method = String(body['method']);
    calls.push(method);
    if (method === 'getTokenAccountsByOwnerV2') {
      const mine = [...state].filter(([, t]) => (isFee(t) ? 'token-2022' : 'token') === body['program']);
      return { context: { slot: 1 }, value: { accounts: mine.map(([n]) => ({ pubkey: account(n), account: wireOf(account(n)) })), paginationKey: null } };
    }
    if (method === 'getMultipleAccounts') return { value: (body['addresses'] as string[]).map((a) => wireOf(a)) };
    if (method === 'getPriorityFeeEstimate') {
      reads += 1;
      if (reads === 1) options.afterFirstRead?.(state);
      return { priorityFeeEstimate: options.estimate ?? 1_000 };
    }
    return simulate(String(body['transaction']), body['accounts'] as string[]);
  };
  /** As if the wave had been signed and had confirmed. */
  const confirm = (result: GateResult) => {
    if (result.kind !== 'ready') throw new Error(result.kind);
    for (const { transaction, walletAfter } of result.wave) {
      for (const c of transaction.plan.closes) for (const n of state.keys()) if (account(n) === c.account) state.delete(n);
      balance = walletAfter as bigint;
    }
  };
  /** As if these signed bytes had landed: applied to the chain; returns the error it would have had. */
  const land = (base64: string): unknown => simulate(base64, [], true).value.err;
  return { rpc, calls, state, confirm, land };
}
