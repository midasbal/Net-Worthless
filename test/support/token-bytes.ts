// Token and mint accounts written byte by byte from the program layouts (spl-token and spl-token-2022), independently of the
// codecs the product reads them with: the tests compare what the product decodes with what was written here.
import { bytesOfAddress } from '@core/solana';
import { PROGRAM_IDS } from '@core/constants';

import { addressFrom } from './solana';

export { addressFrom };
export const ZERO_KEY = new Uint8Array(32);
export const TOKEN = PROGRAM_IDS.token;
export const TOKEN_2022 = PROGRAM_IDS.token2022;

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
export const key = (address: string): Uint8Array => bytesOfAddress(address);
const u8 = (n: number) => Uint8Array.of(n);
export const u16 = (n: number): Uint8Array => Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
export const u64 = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
export const i64 = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, n, true);
  return out;
};
export const i16 = (n: number): Uint8Array => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setInt16(0, n, true);
  return out;
};
export const f64 = (n: number): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, n, true);
  return out;
};
const coption = (value: Uint8Array | null, size: number): Uint8Array => (value === null ? new Uint8Array(4 + size) : concat(Uint8Array.of(1, 0, 0, 0), value));

/** One TLV entry: type id, length, value. */
export const tlv = (typeId: number, value: Uint8Array): Uint8Array => concat(u16(typeId), u16(value.length), value);

export interface TokenSpec {
  mint: string;
  owner: string;
  amount: bigint;
  delegate?: string;
  state?: 'initialized' | 'frozen' | 'uninitialized';
  native?: bigint;
  delegatedAmount?: bigint;
  closeAuthority?: string;
  /** TLV entries (Token-2022 only). */
  extensions?: Uint8Array[];
  /** Overrides the account-type byte (2 = account). */
  accountType?: number;
}

export function tokenAccountBytes(spec: TokenSpec): Uint8Array {
  const state = { uninitialized: 0, initialized: 1, frozen: 2 }[spec.state ?? 'initialized'];
  const base = concat(
    key(spec.mint),
    key(spec.owner),
    u64(spec.amount),
    coption(spec.delegate === undefined ? null : key(spec.delegate), 32),
    u8(state),
    coption(spec.native === undefined ? null : u64(spec.native), 8),
    u64(spec.delegatedAmount ?? 0n),
    coption(spec.closeAuthority === undefined ? null : key(spec.closeAuthority), 32),
  );
  if (base.length !== 165) throw new Error('layout');
  return spec.extensions === undefined ? base : concat(base, u8(spec.accountType ?? 2), ...spec.extensions);
}

export interface MintSpec {
  mintAuthority?: string;
  supply?: bigint;
  decimals: number;
  initialized?: boolean;
  freezeAuthority?: string;
  extensions?: Uint8Array[];
  accountType?: number;
}

export function mintBytes(spec: MintSpec): Uint8Array {
  const base = concat(coption(spec.mintAuthority === undefined ? null : key(spec.mintAuthority), 32), u64(spec.supply ?? 1_000_000n), u8(spec.decimals), u8(spec.initialized === false ? 0 : 1), coption(spec.freezeAuthority === undefined ? null : key(spec.freezeAuthority), 32));
  if (base.length !== 82) throw new Error('layout');
  if (spec.extensions === undefined) return base;
  return concat(base, new Uint8Array(165 - 82), u8(spec.accountType ?? 1), ...spec.extensions);
}

// ---- extension values (types by their ExtensionType id) --------------------------------------------------------------
export const EXT = {
  transferFeeConfig: (o: { withdraw?: string; withheld?: bigint; older?: [bigint, bigint, number]; newer?: [bigint, bigint, number] } = {}) => {
    const fee = (f: [bigint, bigint, number]) => concat(u64(f[0]), u64(f[1]), u16(f[2]));
    return tlv(1, concat(ZERO_KEY, o.withdraw ? key(o.withdraw) : ZERO_KEY, u64(o.withheld ?? 0n), fee(o.older ?? [0n, 0n, 0]), fee(o.newer ?? [5n, 1000n, 50])));
  },
  transferFeeAmount: (withheld: bigint) => tlv(2, u64(withheld)),
  mintCloseAuthority: (authority: string) => tlv(3, key(authority)),
  /** `set`: offsets of bytes made non-zero (the pending and available balances start at 33, 97 and 161, 64 bytes each). */
  confidentialTransferAccount: (set: number[] = []) => tlv(5, Uint8Array.from({ length: 295 }, (_, i) => (set.includes(i) ? 1 : 0))),
  immutableOwner: () => tlv(7, new Uint8Array(0)),
  memoTransfer: (required: boolean) => tlv(8, u8(required ? 1 : 0)),
  nonTransferable: () => tlv(9, new Uint8Array(0)),
  interestBearing: (o: { init: bigint; pre: number; last: bigint; current: number; authority?: string }) => tlv(10, concat(o.authority ? key(o.authority) : ZERO_KEY, i64(o.init), i16(o.pre), i64(o.last), i16(o.current))),
  cpiGuard: (locked: boolean) => tlv(11, u8(locked ? 1 : 0)),
  permanentDelegate: (delegate: string | null) => tlv(12, delegate === null ? ZERO_KEY : key(delegate)),
  nonTransferableAccount: () => tlv(13, new Uint8Array(0)),
  transferHook: (programId: string | null, authority?: string) => tlv(14, concat(authority ? key(authority) : ZERO_KEY, programId === null ? ZERO_KEY : key(programId))),
  transferHookAccount: (transferring: boolean) => tlv(15, u8(transferring ? 1 : 0)),
  confidentialTransferFeeAmount: (withheld: boolean) => tlv(17, Uint8Array.from({ length: 64 }, (_, i) => (withheld && i === 63 ? 1 : 0))),
  metadataPointer: () => tlv(18, new Uint8Array(64)),
  confidentialMintBurn: () => tlv(24, new Uint8Array(196)),
  scaledUiAmount: (o: { multiplier: number; effective: bigint; next: number; authority?: string }) => tlv(25, concat(o.authority ? key(o.authority) : ZERO_KEY, f64(o.multiplier), i64(o.effective), f64(o.next))),
  pausableConfig: (paused: boolean, authority?: string) => tlv(26, concat(authority ? key(authority) : ZERO_KEY, u8(paused ? 1 : 0))),
  pausableAccount: () => tlv(27, new Uint8Array(0)),
  permissionedBurn: (authority: string | null) => tlv(28, authority === null ? ZERO_KEY : key(authority)),
  /** Any type id with any value: for unknown extensions and malformed lengths. */
  raw: (typeId: number, value: Uint8Array) => tlv(typeId, value),
};
