// Simulation balance-delta checks (roadmap R0.6): pure functions over the pre-state read from the chain and the
// simulated post-state of the accounts a transaction can write. The caller reads the pre-state of EVERY writable account
// of the transaction (`writableAccountsOf`) and asks the simulation for the post-state of the ones that matter: the user's wallet,
// the accounts being closed, and every token account the user owns. Only those are judged: an account of a pool or a program that
// the route writes is read (so that nothing can be written unseen as to which accounts they are) but its content is not judged, and
// an asset the user's signature controls that is neither a wallet nor a token account is out of this check's sight (the policy keeps
// a route away from the native programs that act on such assets: AUTHORITY_PROGRAMS; THREAT_MODEL risk 12). A missing pre-state for
// a writable account is itself a violation (the check cannot see what it did not read).
// All terms (amounts, plan) come from the client's own data (terms.ts). These functions are INTERNAL: callers use
// `verifySale` and `verifyClosePlan` (verify.ts), which run the policy first and derive the settlement (fee, expected
// closures, closed accounts) from the verified transaction and the plan. Tests reach these through ./internal.
import { PROGRAM_IDS } from '../constants';
import type { ClientTerms, SaleTerms } from './terms';
import type { DecodedTransaction, Verdict, Violation, ViolationCode } from './types';
import { writableAccountsOf } from './introspect';

export interface TokenState {
  readonly mint: string;
  readonly owner: string;
  readonly amount: bigint;
  readonly delegate: string | null;
  readonly delegatedAmount: bigint;
  readonly closeAuthority: string | null;
  readonly frozen: boolean;
}

export interface AccountState {
  readonly address: string;
  readonly lamports: bigint;
  /** The program that owns the account. */
  readonly owner: string;
  readonly dataLength: number;
  /** Present for token accounts. */
  readonly token?: TokenState;
}

/** `null` means the account does not exist. */
export type StateMap = ReadonlyMap<string, AccountState | null>;

const TOKEN_ACCOUNT_BYTES = 165;
const TOKEN_ACCOUNT_TYPE_BYTE = 2;
const SYSTEM = PROGRAM_IDS.system;

/** Parses an account as the RPC returns it (owner and raw data). A token account is read at its fixed offsets. */
export function accountStateFromRaw(raw: { address: string; lamports: bigint; owner: string; data: Uint8Array; decodeAddress: (bytes: Uint8Array) => string }): AccountState {
  const { address, lamports, owner, data, decodeAddress } = raw;
  const base = { address, lamports, owner, dataLength: data.length };
  const isTokenProgram = owner === PROGRAM_IDS.token || owner === PROGRAM_IDS.token2022;
  const isTokenAccount = isTokenProgram && (data.length === TOKEN_ACCOUNT_BYTES || (owner === PROGRAM_IDS.token2022 && data.length > TOKEN_ACCOUNT_BYTES && data[TOKEN_ACCOUNT_BYTES] === TOKEN_ACCOUNT_TYPE_BYTE));
  if (!isTokenAccount) return base;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const option = (tag: number, from: number): string | null => (view.getUint32(tag, true) === 1 ? decodeAddress(data.subarray(from, from + 32)) : null);
  return {
    ...base,
    token: {
      mint: decodeAddress(data.subarray(0, 32)),
      owner: decodeAddress(data.subarray(32, 64)),
      amount: view.getBigUint64(64, true),
      delegate: option(72, 76),
      frozen: data[108] === 2,
      delegatedAmount: view.getBigUint64(121, true),
      closeAuthority: option(129, 133),
    },
  };
}

class Collector {
  readonly violations: Violation[] = [];
  add(code: ViolationCode, message: string): void {
    this.violations.push({ code, message });
  }
  verdict(): Verdict {
    return this.violations.length === 0 ? { ok: true } : { ok: false, violations: this.violations };
  }
}

const isGone = (state: AccountState | null | undefined): boolean => state === null || state === undefined || state.lamports === 0n;

function sameAccount(a: AccountState, b: AccountState | null | undefined): boolean {
  if (b === null || b === undefined) return false;
  const x = a.token;
  const y = b.token;
  return (
    a.lamports === b.lamports &&
    a.owner === b.owner &&
    a.dataLength === b.dataLength &&
    x?.mint === y?.mint &&
    x?.owner === y?.owner &&
    x?.amount === y?.amount &&
    x?.delegate === y?.delegate &&
    x?.delegatedAmount === y?.delegatedAmount &&
    x?.closeAuthority === y?.closeAuthority &&
    x?.frozen === y?.frozen
  );
}

/** The pre-state must cover every writable account of the transaction: the check cannot judge what it did not read. */
function coverage(tx: DecodedTransaction, pre: StateMap, out: Collector): void {
  const missing = writableAccountsOf(tx).filter((address) => !pre.has(address));
  if (missing.length > 0) out.add('state_not_covered', `${missing.length} writable account(s) of the transaction were not read`);
}

/** The wallet must exist before and after, stay owned by the System program and keep no data. */
function wallet(user: string, pre: StateMap, post: StateMap, out: Collector): { before: AccountState; after: AccountState } | undefined {
  const before = pre.get(user);
  const after = post.get(user);
  if (!before || !after) {
    out.add('missing_state', 'the user\'s wallet is missing from the pre-state or the post-state');
    return undefined;
  }
  if (before.owner !== SYSTEM || before.dataLength !== 0 || after.owner !== SYSTEM || after.dataLength !== 0) out.add('wallet_changed', 'the user\'s wallet is not a System-owned account with no data, before and after');
  return { before, after };
}

/** Every token account the user owns (except those named) must come out of the transaction exactly as it went in. */
function otherTokenAccountsUnchanged(user: string, pre: StateMap, post: StateMap, skip: ReadonlySet<string>, out: Collector): void {
  for (const [address, before] of pre) {
    if (before === null || skip.has(address) || before.token?.owner !== user) continue;
    if (!sameAccount(before, post.get(address))) out.add('unexpected_change', 'a token account of the user that the transaction should not touch changes');
  }
}

export interface SwapSettlement {
  /** The fee as reflected in the post-state: `feeLamportsOf(tx)` (the simulation deducts it). */
  readonly feeLamports: bigint;
  /** Rent the transaction leaves locked in a new account (0 when the temporary account is closed again). */
  readonly temporaryRentLamports: bigint;
  /** Temporary accounts the transaction creates and closes (`closedAccountsOf(tx)`), whose closure is expected. */
  readonly expectedClosed: ReadonlySet<string>;
}

export interface SwapDeltaInput {
  readonly user: string;
  readonly tx: DecodedTransaction;
  readonly sale: ClientTerms<SaleTerms>;
  readonly settlement: SwapSettlement;
  readonly pre: StateMap;
  readonly post: StateMap;
}

/** Sale to SOL: the input decreases by at most the request, the user's SOL grows by at least the minimum, nothing else moves. */
export function checkSwapDelta(input: SwapDeltaInput): Verdict {
  const out = new Collector();
  const { pre, post, user, tx, sale, settlement } = input;
  coverage(tx, pre, out);
  const w = wallet(user, pre, post, out);

  const inputPre = pre.get(sale.inputAccount);
  const inputPost = post.get(sale.inputAccount);
  if (!inputPre?.token || !inputPost?.token) {
    out.add('missing_state', 'the input token account is missing from the pre-state or the post-state');
  } else {
    if (inputPre.token.owner !== user) out.add('token_account_changed', 'the input token account is not owned by the user');
    const decrease = inputPre.token.amount - inputPost.token.amount;
    if (decrease < 0n) out.add('input_increased', 'the input token balance grew');
    else if (decrease > sale.requestedAmount) out.add('input_decrease_exceeds_requested', 'the sale takes more of the input token than requested');
    if (!sameAccount({ ...inputPre, token: { ...inputPre.token, amount: inputPost.token.amount } }, inputPost)) {
      out.add('token_account_changed', 'the input token account changes in something other than its balance (delegate, authority, frozen state, owner program)');
    }
  }

  if (w) {
    const increase = w.after.lamports - w.before.lamports;
    // A temporary account that already existed (an existing wrapped-SOL account the route pays into) is closed with
    // everything it held, so the wallet gains those lamports too: they must not count toward the minimum.
    let alreadyHeld = 0n;
    for (const address of settlement.expectedClosed) alreadyHeld += pre.get(address)?.lamports ?? 0n;
    const required = sale.minimumReceived - settlement.feeLamports - settlement.temporaryRentLamports + alreadyHeld;
    if (increase < required) out.add('sol_increase_below_minimum', 'the user receives less SOL than the minimum received');
  }

  otherTokenAccountsUnchanged(user, pre, post, new Set([sale.inputAccount, ...settlement.expectedClosed]), out);
  for (const address of settlement.expectedClosed) if (!isGone(post.get(address))) out.add('account_not_closed', 'a temporary account that should be closed still holds lamports');
  for (const address of post.keys()) if (!pre.has(address)) out.add('unexpected_change', 'an account that was not read appears in the post-state');
  return out.verdict();
}

export interface CloseSettlement {
  /** The accounts the consented plan closes. */
  readonly closed: readonly string[];
  /** The fee as reflected in the post-state: `feeLamportsOf(tx)`, or 0 when the simulation does not deduct it. */
  readonly feeLamports: bigint;
}

export interface CloseDeltaInput {
  readonly user: string;
  readonly tx: DecodedTransaction;
  readonly settlement: CloseSettlement;
  readonly pre: StateMap;
  readonly post: StateMap;
}

/** Closes and burn+close: every closed account is gone, and the user's SOL grows by exactly their lamports (read from the pre-state). */
export function checkCloseDelta(input: CloseDeltaInput): Verdict {
  const out = new Collector();
  const { pre, post, user, tx, settlement } = input;
  coverage(tx, pre, out);
  const w = wallet(user, pre, post, out);

  let expected = 0n;
  for (const address of settlement.closed) {
    const before = pre.get(address);
    if (!before) {
      out.add('missing_state', 'a closed account is missing from the pre-state');
      continue;
    }
    expected += before.lamports;
    if (!isGone(post.get(address))) out.add('account_not_closed', 'an account that should be closed still holds lamports');
  }
  if (w && w.after.lamports - w.before.lamports !== expected - settlement.feeLamports) out.add('returned_lamports_mismatch', 'the lamports returned differ from the lamports of the closed accounts');
  otherTokenAccountsUnchanged(user, pre, post, new Set(settlement.closed), out);
  return out.verdict();
}
