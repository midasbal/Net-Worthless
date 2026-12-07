import type { GateApproved, GateApprovedFacts } from '@core/gate';
import { createGateApproved } from '@core/gate/factory';
import { accountStateFromRaw, base58Of32Bytes, burnChecked, bytesOfAddress, closeAccount, fromBase64, type AccountState, type InstructionSpec } from '@core/solana';

import { loadFixture } from './fixtures';

export const USER = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
export const ATTACKER = 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk'; // any valid address that is not the user
export const BLOCKHASH = '1'.repeat(32);

/** Serialises lookup-table contents the way the chain stores them (56-byte header, then 32-byte addresses). */
export function encodeLookupTableAccount(addresses: readonly string[]): Uint8Array {
  const data = new Uint8Array(56 + 32 * addresses.length);
  const view = new DataView(data.buffer);
  view.setUint32(0, 1, true); // state: lookup table
  view.setBigUint64(4, 18_446_744_073_709_551_615n, true); // not deactivated
  addresses.forEach((a, i) => data.set(bytesOfAddress(a), 56 + 32 * i));
  return data;
}

/** A valid address derived from a number (any 32 bytes is a valid address). */
export function addressFrom(n: number): string {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setUint32(0, n + 1, true);
  bytes[31] = 7;
  return base58Of32Bytes(bytes);
}

interface AccountsBody {
  result: { value: { pubkey: string; account: { lamports: number; data: { parsed: { info: { mint: string; state: string; delegate?: string; tokenAmount: { amount: string; decimals: number }; extensions?: { extension: string; state?: { withheldAmount?: number } }[] } } } } }[] };
}

export interface RecordedAccount {
  readonly pubkey: string;
  readonly lamports: bigint;
  readonly mint: string;
  readonly state: string;
  readonly amount: bigint;
  readonly decimals: number;
  readonly delegate: boolean;
  readonly withheld: boolean;
}

export function recordedAccounts(name: 'accounts-spam-heavy-spl' | 'accounts-spam-heavy-token2022'): RecordedAccount[] {
  return (loadFixture<AccountsBody>('helius', name).response.body?.result.value ?? []).map((a) => {
    const info = a.account.data.parsed.info;
    return {
      pubkey: a.pubkey,
      lamports: BigInt(a.account.lamports),
      mint: info.mint,
      state: info.state,
      amount: BigInt(info.tokenAmount.amount),
      decimals: info.tokenAmount.decimals,
      delegate: info.delegate !== undefined,
      withheld: (info.extensions ?? []).some((e) => (e.state?.withheldAmount ?? 0) > 0),
    };
  });
}

const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

/** A System-owned account without data (a wallet, or an account the simulation reports as closed when lamports is 0). */
export const wallet = (address: string, lamports: bigint): AccountState => ({ address, lamports, owner: SYSTEM, dataLength: 0 });

export interface TokenOptions {
  mint?: string;
  owner?: string;
  amount?: bigint;
  lamports?: bigint;
  delegate?: string | null;
  delegatedAmount?: bigint;
  closeAuthority?: string | null;
  frozen?: boolean;
}

export const tokenAccount = (address: string, o: TokenOptions = {}): AccountState => ({
  address,
  lamports: o.lamports ?? 2_039_280n,
  owner: TOKEN,
  dataLength: 165,
  token: { mint: o.mint ?? 'So11111111111111111111111111111111111111112', owner: o.owner ?? USER, amount: o.amount ?? 0n, delegate: o.delegate ?? null, delegatedAmount: o.delegatedAmount ?? 0n, closeAuthority: o.closeAuthority ?? null, frozen: o.frozen ?? false },
});

export const stateMap = (...states: (AccountState | [string, null])[]): Map<string, AccountState | null> =>
  new Map(states.map((s) => (Array.isArray(s) ? ([s[0], null] as const) : ([s.address, s] as const))));

/** A burn the gate "approved", made with the factory the R3.4 evaluator will own (tests may use it; src may not). */
export const approved = (facts: { account: string; mint: string; rawAmount: bigint; decimals: number; program?: 'token' | 'token-2022' }): GateApproved =>
  createGateApproved({ program: 'token', expiresAt: Number.MAX_SAFE_INTEGER, ask: { typed: false, symbol: null }, ...facts } as GateApprovedFacts & { expiresAt: number; ask: { typed: boolean; symbol: null } });

/** The four research transactions of the parity gate, rebuilt from the recorded accounts (same selection live and offline). */
export function paritySelection(): { name: string; instructions: InstructionSpec[] }[] {
  const spl = recordedAccounts('accounts-spam-heavy-spl');
  const t22 = recordedAccounts('accounts-spam-heavy-token2022');
  const closeOf = (a: RecordedAccount, program: 'token' | 'token-2022') => closeAccount({ account: a.pubkey, destination: USER, owner: USER, program });
  const burnOf = (a: RecordedAccount, program: 'token' | 'token-2022') => burnChecked({ account: a.pubkey, mint: a.mint, authority: USER, amount: a.amount, decimals: a.decimals, program });
  const empties = spl.filter((a) => a.state === 'initialized' && a.amount === 0n && !a.delegate).slice(0, 27);
  const funded = spl.filter((a) => a.state === 'initialized' && a.amount > 0n && !a.delegate).slice(0, 12);
  const withheld = t22.filter((a) => a.withheld).sort((a, b) => Number(a.amount > 0n) - Number(b.amount > 0n))[0];
  const frozen = spl.find((a) => a.state === 'frozen' && a.amount > 0n);
  if (empties.length !== 27 || funded.length !== 12 || !withheld || !frozen) throw new Error('the recorded accounts do not hold the parity selection');
  return [
    { name: 'parity-27-closes', instructions: empties.map((a) => closeOf(a, 'token')) },
    { name: 'parity-12-burn-close-pairs', instructions: funded.flatMap((a) => [burnOf(a, 'token'), closeOf(a, 'token')]) },
    { name: 'parity-withheld-fee-close', instructions: [...(withheld.amount > 0n ? [burnOf(withheld, 'token-2022')] : []), closeOf(withheld, 'token-2022')] },
    { name: 'parity-frozen-burn-close', instructions: [burnOf(frozen, 'token'), closeOf(frozen, 'token')] },
  ];
}

export interface RpcAccount {
  readonly lamports: number;
  readonly owner: string;
  readonly data: readonly [string, string];
}

/** RPC accounts (base64) as delta-check states, in the order of `addresses`; a null entry is an account that does not exist. */
export function rpcStates(addresses: readonly string[], accounts: readonly (RpcAccount | null)[]): Map<string, AccountState | null> {
  return new Map(
    addresses.map((address, i) => {
      const raw = accounts[i] ?? null;
      return [address, raw === null ? null : accountStateFromRaw({ address, lamports: BigInt(raw.lamports), owner: raw.owner, data: fromBase64(raw.data[0]), decodeAddress: base58Of32Bytes })] as const;
    }),
  );
}
