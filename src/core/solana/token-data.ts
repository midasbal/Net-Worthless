// Token and mint accounts decoded from their raw bytes (roadmap R1.1). The provider only moves bytes: layouts and extensions are read
// here with the exact-pinned program codecs, so what the RPC "parsed" is never believed. Nothing from a library type leaves this
// file. An extension this app does not know (a type id beyond the codecs', or a value that does not fit its layout) is kept as
// `unknown` with its type id, never dropped.
import { AccountState, ExtensionType, getExtensionDecoder, getMintDecoder, getTokenDecoder } from '@solana-program/token-2022';
import { address, isOffCurveAddress } from '@solana/kit';

import { PROGRAM_IDS } from '../constants';
import { fromDoubleExact, type Decimal } from '../money';

// Built once: constructing them (the extension union above all) costs far more than decoding an account with them.
// Marked pure: they only build decoders, and without the mark a bundle that takes anything from this folder keeps them, and
// with them everything this module imports (big.js a second time, in the wallet's own chunk).
const tokenDecoder = /* @__PURE__ */ getTokenDecoder();
const mintDecoder = /* @__PURE__ */ getMintDecoder();
const extensionDecoder = /* @__PURE__ */ getExtensionDecoder();
import type { TokenProgramName } from './types';

const BASE_TOKEN_BYTES = 165;
const BASE_MINT_BYTES = 82;
const ACCOUNT_TYPE_OFFSET = 165;
const TLV_OFFSET = 166;
const ACCOUNT_TYPE = { mint: 1, account: 2 } as const;
const NO_ADDRESS = '11111111111111111111111111111111'; // an all-zero key is "none" in an extension's optional keys

/** Extension type ids the codecs know, by where they may appear. Anything else, or a known id in the wrong place, is unknown. */
const ACCOUNT_EXTENSIONS: ReadonlyMap<number, string> = new Map([
  [ExtensionType.TransferFeeAmount, 'transferFeeAmount'],
  [ExtensionType.ConfidentialTransferAccount, 'confidentialTransferAccount'],
  [ExtensionType.ImmutableOwner, 'immutableOwner'],
  [ExtensionType.MemoTransfer, 'memoTransfer'],
  [ExtensionType.CpiGuard, 'cpiGuard'],
  [ExtensionType.NonTransferableAccount, 'nonTransferableAccount'],
  [ExtensionType.TransferHookAccount, 'transferHookAccount'],
  [ExtensionType.ConfidentialTransferFeeAmount, 'confidentialTransferFeeAmount'],
  [ExtensionType.PausableAccount, 'pausableAccount'],
]);
const MINT_EXTENSIONS: ReadonlyMap<number, string> = new Map([
  [ExtensionType.TransferFeeConfig, 'transferFeeConfig'],
  [ExtensionType.MintCloseAuthority, 'mintCloseAuthority'],
  [ExtensionType.ConfidentialTransferMint, 'confidentialTransferMint'],
  [ExtensionType.DefaultAccountState, 'defaultAccountState'],
  [ExtensionType.NonTransferable, 'nonTransferable'],
  [ExtensionType.InterestBearingConfig, 'interestBearingConfig'],
  [ExtensionType.PermanentDelegate, 'permanentDelegate'],
  [ExtensionType.TransferHook, 'transferHook'],
  [ExtensionType.ConfidentialTransferFee, 'confidentialTransferFee'],
  [ExtensionType.MetadataPointer, 'metadataPointer'],
  [ExtensionType.TokenMetadata, 'tokenMetadata'],
  [ExtensionType.GroupPointer, 'groupPointer'],
  [ExtensionType.TokenGroup, 'tokenGroup'],
  [ExtensionType.GroupMemberPointer, 'groupMemberPointer'],
  [ExtensionType.TokenGroupMember, 'tokenGroupMember'],
  [ExtensionType.ConfidentialMintBurn, 'confidentialMintBurn'],
  [ExtensionType.ScaledUiAmountConfig, 'scaledUiAmountConfig'],
  [ExtensionType.PausableConfig, 'pausableConfig'],
  [ExtensionType.PermissionedBurn, 'permissionedBurn'],
]);

export interface TransferFee {
  readonly epoch: bigint;
  readonly maximumFee: bigint;
  readonly basisPoints: number;
}

export type AccountExtensionData =
  | { readonly kind: 'transferFeeAmount'; readonly withheldAmount: bigint }
  | { readonly kind: 'transferHookAccount'; readonly transferring: boolean }
  | { readonly kind: 'nonTransferableAccount' }
  | { readonly kind: 'pausableAccount' }
  | { readonly kind: 'immutableOwner' }
  | { readonly kind: 'memoTransfer'; readonly required: boolean }
  | { readonly kind: 'cpiGuard'; readonly locked: boolean }
  /** `closable` is the program's own test: the three encrypted balances are all zero bytes (no key is needed to see that). */
  | { readonly kind: 'confidentialTransferAccount'; readonly closable: boolean }
  /** `closable`: the encrypted withheld fee is all zero bytes. */
  | { readonly kind: 'confidentialTransferFeeAmount'; readonly closable: boolean }
  /** Known to the codecs and not interpreted here (named so a later item can decide). */
  | { readonly kind: 'other'; readonly name: string }
  | { readonly kind: 'unknown'; readonly typeId: number };

export type MintExtensionData =
  | { readonly kind: 'transferFeeConfig'; readonly withdrawWithheldAuthority: string | null; readonly withheldAmount: bigint; readonly older: TransferFee; readonly newer: TransferFee }
  | { readonly kind: 'transferHook'; readonly authority: string | null; readonly programId: string | null }
  | { readonly kind: 'pausable'; readonly authority: string | null; readonly paused: boolean }
  | { readonly kind: 'nonTransferable' }
  | {
      readonly kind: 'interestBearing';
      readonly rateAuthority: string | null;
      readonly initializationTimestamp: bigint;
      readonly preUpdateAverageRate: number;
      readonly lastUpdateTimestamp: bigint;
      readonly currentRate: number;
    }
  | { readonly kind: 'scaledUiAmount'; readonly authority: string | null; readonly multiplier: Decimal; readonly newMultiplierEffectiveTimestamp: bigint; readonly newMultiplier: Decimal }
  | { readonly kind: 'mintCloseAuthority'; readonly authority: string | null }
  /** The delegate can move or burn any holder's tokens of this mint; it cannot close their accounts. */
  | { readonly kind: 'permanentDelegate'; readonly delegate: string | null }
  /** With an authority set, a plain burn is refused: the authority has to co-sign every burn. */
  | { readonly kind: 'permissionedBurn'; readonly authority: string | null }
  /** The mint refuses a plain (non-confidential) burn. */
  | { readonly kind: 'confidentialMintBurn' }
  | { readonly kind: 'other'; readonly name: string }
  | { readonly kind: 'unknown'; readonly typeId: number };

export interface RawTokenAccount {
  readonly program: TokenProgramName;
  readonly mint: string;
  readonly owner: string;
  readonly amount: bigint;
  readonly delegate: string | null;
  readonly state: 'uninitialized' | 'initialized' | 'frozen';
  /** The rent-exempt reserve when this is a native (wrapped SOL) account, else null. */
  readonly nativeReserve: bigint | null;
  readonly delegatedAmount: bigint;
  readonly closeAuthority: string | null;
  readonly extensions: readonly AccountExtensionData[];
}

export interface RawMint {
  readonly program: TokenProgramName;
  readonly mintAuthority: string | null;
  /**
   * The mint authority is off the Ed25519 curve, so it has no private key and only a program can sign for it (a program-derived
   * address). Kit's own check: `isOffCurveAddress` (@solana/addresses, src/curve.ts). False when the authority was revoked.
   */
  readonly mintByProgram: boolean;
  readonly supply: bigint;
  readonly decimals: number;
  readonly freezeAuthority: string | null;
  readonly extensions: readonly MintExtensionData[];
}

export type DecodeFailure = 'wrong-length' | 'bad-layout' | 'wrong-account-type' | 'truncated-extension' | 'not-initialized';
export type Decoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: DecodeFailure };

const u16 = (bytes: Uint8Array, at: number): number => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(at, true);
/** The extension's value bytes (after the 2-byte type and 2-byte length) between `from` and `to` are all zero. */
const zeroBytes = (entry: Uint8Array, from: number, to: number): boolean => entry.subarray(4 + from, 4 + to).every((b) => b === 0);
// ConfidentialTransferAccount: approved (1), ElGamal key (32), then pending low, pending high and available balance, 64 bytes each.
const CONFIDENTIAL_BALANCES = { from: 33, to: 33 + 3 * 64 } as const;
const optionalKey = (value: string): string | null => (value === NO_ADDRESS ? null : value);
const option = <T>(value: { __option: 'Some'; value: T } | { __option: 'None' }): T | null => (value.__option === 'Some' ? value.value : null);

/** The TLV entries after the account-type byte: `{ typeId, value }` each; `null` when an entry runs past the end of the data. */
function tlvEntries(bytes: Uint8Array): { typeId: number; start: number; end: number }[] | null {
  const entries: { typeId: number; start: number; end: number }[] = [];
  let at = TLV_OFFSET;
  while (at < bytes.length) {
    if (bytes.length - at < 4) return null;
    const typeId = u16(bytes, at);
    const length = u16(bytes, at + 2);
    if (typeId === 0 && length === 0 && bytes.subarray(at).every((b) => b === 0)) break; // zero padding: the end
    if (at + 4 + length > bytes.length) return null;
    entries.push({ typeId, start: at, end: at + 4 + length });
    at += 4 + length;
  }
  return entries;
}

const seenTwice = (entries: readonly { typeId: number }[]): Set<number> => {
  const seen = new Set<number>();
  const twice = new Set<number>();
  for (const e of entries) (seen.has(e.typeId) ? twice : seen).add(e.typeId);
  return twice;
};

function fee(f: { epoch: bigint; maximumFee: bigint; transferFeeBasisPoints: number }): TransferFee {
  return { epoch: f.epoch, maximumFee: f.maximumFee, basisPoints: f.transferFeeBasisPoints };
}

export function decodeTokenAccountData(bytes: Uint8Array, program: TokenProgramName): Decoded<RawTokenAccount> {
  const legacy = program === 'token';
  if (bytes.length < BASE_TOKEN_BYTES || (legacy && bytes.length !== BASE_TOKEN_BYTES)) return { ok: false, reason: 'wrong-length' };
  if (!legacy && bytes.length > BASE_TOKEN_BYTES && bytes.length < TLV_OFFSET) return { ok: false, reason: 'wrong-length' };
  let base: ReturnType<typeof tokenDecoder.decode>;
  try {
    base = tokenDecoder.decode(bytes.subarray(0, BASE_TOKEN_BYTES));
  } catch {
    return { ok: false, reason: 'bad-layout' };
  }
  if (base.state === AccountState.Uninitialized) return { ok: false, reason: 'not-initialized' };
  const extensions: AccountExtensionData[] = [];
  if (bytes.length > BASE_TOKEN_BYTES) {
    if (bytes[ACCOUNT_TYPE_OFFSET] !== ACCOUNT_TYPE.account) return { ok: false, reason: 'wrong-account-type' };
    const entries = tlvEntries(bytes);
    if (entries === null) return { ok: false, reason: 'truncated-extension' };
    const twice = seenTwice(entries);
    for (const entry of entries) extensions.push(twice.has(entry.typeId) ? { kind: 'unknown', typeId: entry.typeId } : accountExtension(bytes.subarray(entry.start, entry.end), entry.typeId));
  }
  const native = option(base.isNative);
  return {
    ok: true,
    value: {
      program,
      mint: base.mint,
      owner: base.owner,
      amount: base.amount,
      delegate: option(base.delegate),
      state: base.state === AccountState.Frozen ? 'frozen' : 'initialized',
      nativeReserve: native,
      delegatedAmount: base.delegatedAmount,
      closeAuthority: option(base.closeAuthority),
      extensions,
    },
  };
}

function accountExtension(entry: Uint8Array, typeId: number): AccountExtensionData {
  const name = ACCOUNT_EXTENSIONS.get(typeId);
  if (name === undefined) return { kind: 'unknown', typeId };
  try {
    const decoded = extensionDecoder.decode(entry);
    switch (decoded.__kind) {
      case 'TransferFeeAmount':
        return { kind: 'transferFeeAmount', withheldAmount: decoded.withheldAmount };
      case 'TransferHookAccount':
        return { kind: 'transferHookAccount', transferring: decoded.transferring };
      case 'NonTransferableAccount':
        return { kind: 'nonTransferableAccount' };
      case 'PausableAccount':
        return { kind: 'pausableAccount' };
      case 'ImmutableOwner':
        return { kind: 'immutableOwner' };
      case 'MemoTransfer':
        return { kind: 'memoTransfer', required: decoded.requireIncomingTransferMemos };
      case 'CpiGuard':
        return { kind: 'cpiGuard', locked: decoded.lockCpi };
      case 'ConfidentialTransferAccount':
        return { kind: 'confidentialTransferAccount', closable: zeroBytes(entry, CONFIDENTIAL_BALANCES.from, CONFIDENTIAL_BALANCES.to) };
      case 'ConfidentialTransferFeeAmount':
        return { kind: 'confidentialTransferFeeAmount', closable: zeroBytes(entry, 0, 64) };
      default:
        return { kind: 'other', name };
    }
  } catch {
    return { kind: 'unknown', typeId };
  }
}

export function decodeMintData(bytes: Uint8Array, program: TokenProgramName): Decoded<RawMint> {
  const legacy = program === 'token';
  if (bytes.length < BASE_MINT_BYTES || (legacy && bytes.length !== BASE_MINT_BYTES)) return { ok: false, reason: 'wrong-length' };
  if (!legacy && bytes.length > BASE_MINT_BYTES && bytes.length < TLV_OFFSET) return { ok: false, reason: 'wrong-length' };
  let base: ReturnType<typeof mintDecoder.decode>;
  try {
    base = mintDecoder.decode(bytes.subarray(0, BASE_MINT_BYTES));
  } catch {
    return { ok: false, reason: 'bad-layout' };
  }
  if (!base.isInitialized) return { ok: false, reason: 'not-initialized' };
  const extensions: MintExtensionData[] = [];
  if (bytes.length > BASE_MINT_BYTES) {
    if (bytes[ACCOUNT_TYPE_OFFSET] !== ACCOUNT_TYPE.mint) return { ok: false, reason: 'wrong-account-type' };
    const entries = tlvEntries(bytes);
    if (entries === null) return { ok: false, reason: 'truncated-extension' };
    const twice = seenTwice(entries);
    for (const entry of entries) extensions.push(twice.has(entry.typeId) ? { kind: 'unknown', typeId: entry.typeId } : mintExtension(bytes.subarray(entry.start, entry.end), entry.typeId));
  }
  const mintAuthority = option(base.mintAuthority);
  const mintByProgram = mintAuthority !== null && isOffCurveAddress(address(mintAuthority));
  return { ok: true, value: { program, mintAuthority, mintByProgram, supply: base.supply, decimals: base.decimals, freezeAuthority: option(base.freezeAuthority), extensions } };
}

function mintExtension(entry: Uint8Array, typeId: number): MintExtensionData {
  const name = MINT_EXTENSIONS.get(typeId);
  if (name === undefined) return { kind: 'unknown', typeId };
  try {
    const decoded = extensionDecoder.decode(entry);
    switch (decoded.__kind) {
      case 'TransferFeeConfig':
        return { kind: 'transferFeeConfig', withdrawWithheldAuthority: optionalKey(decoded.withdrawWithheldAuthority), withheldAmount: decoded.withheldAmount, older: fee(decoded.olderTransferFee), newer: fee(decoded.newerTransferFee) };
      case 'TransferHook':
        return { kind: 'transferHook', authority: optionalKey(decoded.authority), programId: optionalKey(decoded.programId) };
      case 'PausableConfig':
        return { kind: 'pausable', authority: option(decoded.authority), paused: decoded.paused };
      case 'NonTransferable':
        return { kind: 'nonTransferable' };
      case 'InterestBearingConfig':
        return {
          kind: 'interestBearing',
          rateAuthority: optionalKey(decoded.rateAuthority),
          initializationTimestamp: decoded.initializationTimestamp,
          preUpdateAverageRate: decoded.preUpdateAverageRate,
          lastUpdateTimestamp: decoded.lastUpdateTimestamp,
          currentRate: decoded.currentRate,
        };
      case 'ScaledUiAmountConfig':
        return { kind: 'scaledUiAmount', authority: optionalKey(decoded.authority), multiplier: fromDoubleExact(decoded.multiplier), newMultiplierEffectiveTimestamp: decoded.newMultiplierEffectiveTimestamp, newMultiplier: fromDoubleExact(decoded.newMultiplier) };
      case 'MintCloseAuthority':
        return { kind: 'mintCloseAuthority', authority: optionalKey(decoded.closeAuthority) };
      case 'PermanentDelegate':
        return { kind: 'permanentDelegate', delegate: optionalKey(decoded.delegate) };
      case 'PermissionedBurn':
        return { kind: 'permissionedBurn', authority: option(decoded.authority) };
      case 'ConfidentialMintBurn':
        return { kind: 'confidentialMintBurn' };
      default:
        return { kind: 'other', name };
    }
  } catch {
    return { kind: 'unknown', typeId };
  }
}

/** Which token program owns an account, from the account's owner address; null for any other program. */
export const tokenProgramOf = (ownerProgram: string): TokenProgramName | null => (ownerProgram === PROGRAM_IDS.token ? 'token' : ownerProgram === PROGRAM_IDS.token2022 ? 'token-2022' : null);
