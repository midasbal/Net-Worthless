// R1.1: from raw account and mint bytes to what each token account of a wallet is. Pure: no network, no clock of its own (the caller
// passes `nowMs`), no float. Whatever cannot be known exactly becomes an explicit state with a plain reason, never a guess.
import { address, mint, type Address } from './address';
import type { AccountCondition, DisplayAmount, EmptyBlockedReason, EpochMs, TokenAccount, TokenProgramKind, UnreadableReason } from './domain';
import { baseUnits, lamports, type Lamports } from './money';
import { decodeMintData, decodeTokenAccountData, tokenProgramOf, type AccountExtensionData, type DecodeFailure, type MintExtensionData, type RawMint } from './solana';
import { displayAmount } from './ui-amount';
import { PROGRAM_IDS } from './constants';

/** An account as the RPC returns it, with the lamports already made exact (null when they could not be). */
export interface RawChainAccount {
  /** The account's own address (token accounts and mints; absent for the wallet's own entry). */
  readonly pubkey?: string;
  /** The program that owns the account. */
  readonly owner: string;
  readonly lamports: bigint | null;
  readonly data: Uint8Array;
}

export type MintRead = { readonly ok: true; readonly mint: RawMint } | { readonly ok: false; readonly reason: 'missing' | DecodeFailure | 'not-a-token-program' };

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function unreadable(account: Partial<TokenAccount> & { address: Address; program: TokenProgramKind; lamports: Lamports | null }, reason: UnreadableReason): TokenAccount {
  const text: Record<UnreadableReason, string> = {
    'malformed-account': 'The account data is not a valid token account, so it is left alone.',
    'wrong-program': 'The account is not owned by the token program it was listed under, so it is left alone.',
    'wrong-owner': 'The account does not belong to this wallet according to its own data, so it is left alone.',
    'mint-missing': 'The token (mint) of this account could not be found, so its decimals and rules are unknown and it is left alone.',
    'malformed-mint': 'The token (mint) of this account could not be read, so it is left alone.',
    'mint-program-mismatch': 'The token (mint) belongs to a different token program than the account, so it is left alone.',
    'inexact-number': 'The balance of lamports is too large to read exactly here, so the account is left alone.',
  };
  return {
    mint: null,
    owner: null,
    amount: null,
    decimals: null,
    delegate: null,
    delegatedAmount: null,
    closeAuthority: null,
    frozen: false,
    isNative: false,
    accountExtensions: [],
    mintExtensions: [],
    display: null,
    ...account,
    condition: { kind: 'unreadable', reason },
    explanation: text[reason],
  };
}

const unknownIds = (list: readonly (AccountExtensionData | MintExtensionData)[]): number[] => list.flatMap((e) => (e.kind === 'unknown' ? [e.typeId] : []));

/** Classifies one token account against its mint. `wallet` is the owner the query was for. */
export function classifyTokenAccount(input: {
  readonly pubkey: string;
  readonly program: TokenProgramKind;
  readonly chain: RawChainAccount;
  readonly wallet: string;
  readonly mintRead: (mintAddress: string) => MintRead;
  readonly nowMs: EpochMs;
}): TokenAccount {
  const { pubkey, program, chain, wallet, nowMs } = input;
  const base = { address: address(pubkey), program, lamports: chain.lamports === null ? null : lamports(chain.lamports) };
  if (tokenProgramOf(chain.owner) !== program) return unreadable(base, 'wrong-program');
  const decoded = decodeTokenAccountData(chain.data, program);
  if (!decoded.ok) return unreadable(base, 'malformed-account');
  const raw = decoded.value;
  if (raw.owner !== wallet) return unreadable(base, 'wrong-owner');
  if (chain.lamports === null) return unreadable(base, 'inexact-number');
  const read = input.mintRead(raw.mint);
  if (!read.ok) return unreadable(base, read.reason === 'missing' ? 'mint-missing' : read.reason === 'not-a-token-program' ? 'mint-program-mismatch' : 'malformed-mint');
  if (read.mint.program !== program) return unreadable(base, 'mint-program-mismatch');
  const mintData = read.mint;
  const frozen = raw.state === 'frozen';
  const closeAuthority = raw.closeAuthority;
  const common = {
    ...base,
    mint: mint(raw.mint),
    owner: address(raw.owner),
    amount: baseUnits(raw.amount),
    decimals: mintData.decimals,
    delegate: raw.delegate === null ? null : address(raw.delegate),
    delegatedAmount: baseUnits(raw.delegatedAmount),
    closeAuthority: closeAuthority === null ? null : address(closeAuthority),
    frozen,
    isNative: raw.nativeReserve !== null,
    accountExtensions: raw.extensions,
    mintExtensions: mintData.extensions,
  };
  const display: DisplayAmount | null = displayAmount(raw.amount, mintData.decimals, mintData.extensions, nowMs);

  const unknownAccount = unknownIds(raw.extensions);
  const unknownMint = unknownIds(mintData.extensions);
  if (unknownAccount.length > 0 || unknownMint.length > 0) {
    const where = unknownAccount.length > 0 && unknownMint.length > 0 ? 'both' : unknownAccount.length > 0 ? 'account' : 'mint';
    return { ...common, display, condition: { kind: 'unknown-extension', where, typeIds: [...unknownAccount, ...unknownMint] }, explanation: `It uses a Token-2022 extension this app does not know (${where === 'both' ? 'on the account and on the token' : where === 'account' ? 'on the account' : 'on the token'}), so it is not touched.` };
  }

  if (raw.amount === 0n) {
    const reasons: EmptyBlockedReason[] = [];
    if (raw.extensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n)) reasons.push('withheld-fees');
    if (closeAuthority !== null && closeAuthority !== raw.owner) reasons.push('foreign-close-authority');
    if (raw.extensions.some((e) => e.kind === 'confidentialTransferAccount')) reasons.push('confidential-balance');
    if (reasons.length > 0) {
      const sentence: Record<EmptyBlockedReason, string> = {
        'withheld-fees': 'It is empty but holds transfer fees that must be moved out first',
        'foreign-close-authority': 'It is empty but someone else is its close authority',
        'confidential-balance': 'It is empty in the open balance, but it has a confidential balance that cannot be read here',
      };
      return { ...common, display, condition: { kind: 'empty-blocked', reasons }, explanation: `${reasons.map((r) => sentence[r]).join('; ')}.` };
    }
    if (frozen) return { ...common, display, condition: { kind: 'frozen-empty' }, explanation: 'It is empty and frozen; a frozen empty account can still be closed.' };
    return { ...common, display, condition: { kind: 'closable-empty' }, explanation: raw.nativeReserve !== null ? 'It is an empty wrapped-SOL account; closing it returns all of its lamports.' : 'It is empty; closing it returns its rent.' };
  }
  if (frozen) return { ...common, display, condition: { kind: 'frozen-holding' }, explanation: 'It holds tokens and is frozen by the token issuer, so nothing can be moved.' };
  const nonTransferable = mintData.extensions.some((e) => e.kind === 'nonTransferable') || raw.extensions.some((e) => e.kind === 'nonTransferableAccount');
  if (nonTransferable) return { ...common, display, condition: { kind: 'non-transferable' }, explanation: 'It holds tokens that cannot be transferred or sold; they can only be burned.' };
  return { ...common, display, condition: { kind: 'holding' }, explanation: raw.nativeReserve !== null ? 'It holds wrapped SOL.' : 'It holds tokens.' };
}

// ---- the whole wallet -----------------------------------------------------------------------------------------------

export type OwnerKind = 'wallet' | 'unfunded' | 'program-owned';

export interface PageInfo {
  readonly program: TokenProgramKind;
  readonly pages: number;
  readonly slots: readonly number[];
  /** The cap was reached and the provider still had more: the rest of this program's accounts are not in the reading. */
  readonly truncated: boolean;
}

export interface WalletReading {
  readonly owner: Address;
  readonly ownerKind: OwnerKind;
  /** The wallet's own SOL balance; null when it could not be read exactly. */
  readonly solLamports: Lamports | null;
  readonly readAt: EpochMs;
  readonly accounts: readonly TokenAccount[];
  readonly pages: readonly PageInfo[];
  /** Pages of one program came from different slots (they are not a snapshot). */
  readonly consistent: boolean;
  /** Addresses the provider returned more than once (the list shifted under the cursor); each is kept once. */
  readonly duplicates: number;
  readonly counts: ReadingCounts;
  /** Plain sentences the screen shows: a read-only wallet, a partial read. */
  readonly notices: readonly string[];
}

export interface ReadingCounts {
  readonly total: number;
  readonly byProgram: Readonly<Record<TokenProgramKind, number>>;
  readonly byCondition: Readonly<Record<AccountCondition['kind'], number>>;
  /** Accounts with a zero token balance (whatever their condition). */
  readonly zeroBalance: number;
  readonly frozen: number;
  /** Accounts that carry withheld transfer fees above zero. */
  readonly withheldFees: number;
  /** Accounts with a close authority set. */
  readonly closeAuthorities: number;
  readonly nativeSol: number;
}

const CONDITIONS: readonly AccountCondition['kind'][] = ['closable-empty', 'frozen-empty', 'empty-blocked', 'holding', 'frozen-holding', 'non-transferable', 'unknown-extension', 'unreadable'];

export function countAccounts(accounts: readonly TokenAccount[]): ReadingCounts {
  const byCondition = Object.fromEntries(CONDITIONS.map((k) => [k, 0])) as Record<AccountCondition['kind'], number>;
  const byProgram: Record<TokenProgramKind, number> = { token: 0, 'token-2022': 0 };
  for (const a of accounts) {
    byCondition[a.condition.kind] += 1;
    byProgram[a.program] += 1;
  }
  return {
    total: accounts.length,
    byProgram,
    byCondition,
    zeroBalance: accounts.filter((a) => a.amount === 0n).length,
    frozen: accounts.filter((a) => a.frozen).length,
    withheldFees: accounts.filter((a) => a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n)).length,
    closeAuthorities: accounts.filter((a) => a.closeAuthority !== null).length,
    nativeSol: accounts.filter((a) => a.isNative).length,
  };
}

/** The distinct mint addresses of a set of raw token accounts, in first-seen order (what must be read next). Accounts that do not decode have none. */
export function mintsOf(accounts: readonly { readonly program: TokenProgramKind; readonly chain: RawChainAccount }[]): string[] {
  const seen = new Set<string>();
  for (const { program, chain } of accounts) {
    const decoded = decodeTokenAccountData(chain.data, program);
    if (decoded.ok) seen.add(decoded.value.mint);
  }
  return [...seen];
}

export interface ReadingInput {
  readonly owner: string;
  /** The wallet's own account; null when it does not exist (never funded). */
  readonly ownerAccount: RawChainAccount | null;
  readonly tokenAccounts: readonly { readonly program: TokenProgramKind; readonly pubkey: string; readonly chain: RawChainAccount }[];
  /** Mint accounts by address; an address with no entry, or null, was not found. */
  readonly mints: ReadonlyMap<string, RawChainAccount | null>;
  readonly pages: readonly PageInfo[];
  readonly nowMs: EpochMs;
}

const TRUNCATION_TEXT: Record<TokenProgramKind, string> = {
  token: 'This wallet has more than the maximum Token accounts this app reads. It shows the first ones; the rest are neither shown nor counted.',
  'token-2022': 'This wallet has more than the maximum Token-2022 accounts this app reads. It shows the first ones; the rest are neither shown nor counted.',
};

/** Builds the reading of a wallet from what the RPC returned. */
export function buildWalletReading(input: ReadingInput): WalletReading {
  const { nowMs } = input;
  const mintCache = new Map<string, MintRead>();
  const mintRead = (mintAddress: string): MintRead => {
    const cached = mintCache.get(mintAddress);
    if (cached) return cached;
    const chain = input.mints.get(mintAddress);
    let result: MintRead;
    if (!chain) result = { ok: false, reason: 'missing' };
    else {
      const program = tokenProgramOf(chain.owner);
      if (program === null) result = { ok: false, reason: 'not-a-token-program' };
      else {
        const decoded = decodeMintData(chain.data, program);
        result = decoded.ok ? { ok: true, mint: decoded.value } : { ok: false, reason: decoded.reason };
      }
    }
    mintCache.set(mintAddress, result);
    return result;
  };

  const seen = new Set<string>();
  let duplicates = 0;
  const accounts: TokenAccount[] = [];
  for (const entry of input.tokenAccounts) {
    if (seen.has(entry.pubkey)) {
      duplicates += 1;
      continue;
    }
    seen.add(entry.pubkey);
    accounts.push(classifyTokenAccount({ pubkey: entry.pubkey, program: entry.program, chain: entry.chain, wallet: input.owner, mintRead, nowMs }));
  }

  const ownerAccount = input.ownerAccount;
  const ownerKind: OwnerKind = ownerAccount === null ? 'unfunded' : ownerAccount.owner === PROGRAM_IDS.system ? 'wallet' : 'program-owned';
  const solLamports: Lamports | null = ownerAccount === null ? lamports(0n) : ownerAccount.lamports === null ? null : lamports(ownerAccount.lamports);
  const notices: string[] = [];
  if (ownerKind === 'program-owned') notices.push('This address is owned by a program, not a regular wallet (for example a multisig or a smart wallet). It is shown read-only: this app cannot sign for it.');
  for (const p of input.pages) if (p.truncated) notices.push(TRUNCATION_TEXT[p.program]);
  const inexact = accounts.filter((a) => a.condition.kind === 'unreadable' && a.condition.reason === 'inexact-number').length;
  if (inexact > 0) notices.push(`${inexact} ${plural(inexact, 'account holds', 'accounts hold')} a lamport balance too large to read exactly here and ${plural(inexact, 'is', 'are')} left alone.`);
  if (solLamports === null) notices.push('The SOL balance is too large to read exactly here, so it is not shown.');

  return {
    owner: address(input.owner),
    ownerKind,
    solLamports,
    readAt: nowMs,
    accounts,
    pages: input.pages,
    consistent: input.pages.every((p) => new Set(p.slots).size <= 1),
    duplicates,
    counts: countAccounts(accounts),
    notices,
  };
}
