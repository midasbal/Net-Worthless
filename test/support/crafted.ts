// The crafted cases of roadmap R0.6, as data, shared by the policy tests (test/solana.test.ts) and the relay guard tests
// (test/relay-guard.test.ts): the guard must reject every one of them, for the same reasons.
import { createHash } from 'node:crypto';

import { expect } from 'vitest';

import { BATCH, PROGRAM_IDS } from '@core/constants';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  assembleV0,
  burnChecked,
  clientTerms,
  closeAccount,
  decodeTransaction,
  type ChainLookupTables,
  type ClientTerms,
  type ClosePlan,
  type InstructionSpec,
  lookupTablesFromAccounts,
  minimumReceivedFor,
  partsFromJupiterBuild,
  type SaleTerms,
  setComputeUnitLimit,
  setComputeUnitPrice,
  type Verdict,
} from '@core/solana';
import { type PolicyOptions, verifyTransaction } from '@core/solana/internal';

import { loadFixture } from './fixtures';
import { addressFrom, approved, ATTACKER, BLOCKHASH, encodeLookupTableAccount, recordedAccounts, USER } from './solana';

export const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export type Program = 'token' | 'token-2022';

export const close = (n: number, over: Partial<Parameters<typeof closeAccount>[0]> = {}) => closeAccount({ account: addressFrom(n), destination: USER, owner: USER, program: 'token', ...over });
export const burn = (n: number, over: Partial<Parameters<typeof burnChecked>[0]> = {}) => burnChecked({ account: addressFrom(n), mint: addressFrom(1000 + n), authority: USER, amount: 5n, decimals: 6, program: 'token', ...over });
export const ix = (programId: string, data: number[], accounts: InstructionSpec['accounts'] = []): InstructionSpec => ({ programId, accounts, data: Uint8Array.from(data) });

/** The consented plan for `closes` (account number and program) and `burns` (account number, raw balance, decimals). */
export const plan = (closes: readonly (number | [number, Program])[], burns: readonly [number, bigint, number][] = [], harvests: ClosePlan['harvests'] = []): ClientTerms<ClosePlan> =>
  clientTerms({
    user: USER,
    closes: closes.map((c) => (typeof c === 'number' ? { account: addressFrom(c), program: 'token' as const } : { account: addressFrom(c[0]), program: c[1] })),
    burns: burns.map(([n, rawAmount, decimals]) => approved({ account: addressFrom(n), mint: addressFrom(1000 + n), rawAmount, decimals })),
    harvests: harvests ?? [],
  });

export function assemble(instructions: readonly InstructionSpec[], lookupTables?: ChainLookupTables, feePayer: string = USER) {
  return assembleV0({ feePayer, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions, ...(lookupTables ? { lookupTables } : {}) });
}
export const decode = (instructions: readonly InstructionSpec[], lookupTables?: ChainLookupTables, feePayer?: string) => decodeTransaction(assemble(instructions, lookupTables, feePayer).bytes, lookupTables);
export const closeOptions = (p: ClientTerms<ClosePlan>, extra: { purpose?: 'close' | 'burn-close'; maxBytes?: number } = {}): PolicyOptions => ({ user: USER, purpose: extra.purpose ?? 'close', plan: p, ...(extra.maxBytes ? { maxBytes: extra.maxBytes } : {}) });
export const checkClose = (instructions: readonly InstructionSpec[], p: ClientTerms<ClosePlan>, extra: Parameters<typeof closeOptions>[1] = {}): Verdict => verifyTransaction(decode(instructions), closeOptions(p, extra));
export const codes = (verdict: Verdict): string[] => (verdict.ok ? [] : verdict.violations.map((v) => v.code));
export const expectRejected = (verdict: Verdict, code: string) => expect(codes(verdict), JSON.stringify(verdict)).toContain(code);

/** A crafted close or burn+close transaction: what the policy and the relay guard are given. */
export interface CloseCase {
  readonly instructions: readonly InstructionSpec[];
  readonly plan: ClientTerms<ClosePlan>;
  readonly purpose?: 'close' | 'burn-close';
  /** Set when the case is about the planning size limit, which only our own builds use (the relay's ceiling is the network's). */
  readonly maxBytes?: number;
  readonly feePayer?: string;
}
const closeCase = (instructions: readonly InstructionSpec[], plan: ClientTerms<ClosePlan>, extra: { purpose?: 'close' | 'burn-close'; maxBytes?: number } = {}): CloseCase => ({ instructions, plan, ...extra });
export const verdictOfClose = (c: CloseCase): Verdict => verifyTransaction(decode(c.instructions, undefined, c.feePayer), closeOptions(c.plan, c));

const safe = close(1);
const p1 = plan([1]);
export const CLOSE_CASES: readonly (readonly [string, string, CloseCase])[] = [
  ['an extra signer', 'signer_count', closeCase([{ ...safe, accounts: [...safe.accounts, { address: ATTACKER, role: 'readonly-signer' }] }], p1)],
  ['a program outside the allowlist', 'program_not_allowed', closeCase([safe, ix(MEMO, [1])], p1)],
  ['an approve instruction', 'instruction_not_allowed', closeCase([safe, ix(PROGRAM_IDS.token, [4, 255, 0, 0, 0, 0, 0, 0, 0], [{ address: addressFrom(1), role: 'writable' }, { address: ATTACKER, role: 'readonly' }, { address: USER, role: 'readonly-signer' }])], p1)],
  ['a set-authority instruction', 'instruction_not_allowed', closeCase([safe, ix(PROGRAM_IDS.token, [6, 2, 1, ...new Array<number>(32).fill(9)], [{ address: addressFrom(1), role: 'writable' }, { address: USER, role: 'readonly-signer' }])], p1)],
  ['a token transfer', 'instruction_not_allowed', closeCase([safe, ix(PROGRAM_IDS.token, [3, 1, 0, 0, 0, 0, 0, 0, 0], [{ address: addressFrom(1), role: 'writable' }, { address: ATTACKER, role: 'writable' }, { address: USER, role: 'readonly-signer' }])], p1, { purpose: 'burn-close' })],
  ['a SOL transfer to a third party', 'program_not_allowed', closeCase([safe, ix(PROGRAM_IDS.system, [2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0], [{ address: USER, role: 'writable-signer' }, { address: ATTACKER, role: 'writable' }])], p1)],
  ['a close whose rent goes to someone else', 'close_destination_not_user', closeCase([close(1, { destination: ATTACKER })], p1)],
  ['a close authorised by someone else', 'authority_not_user', closeCase([close(1, { owner: ATTACKER })], p1)],
  ['a burn authorised by someone else', 'authority_not_user', closeCase([burn(1, { authority: ATTACKER }), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
  ['a burn in a close-only transaction', 'instruction_not_allowed', closeCase([burn(1), close(1)], plan([1], [[1, 5n, 6]]))],
  ['an excessive priority fee', 'priority_fee_exceeds_cap', closeCase([setComputeUnitLimit(1_000_000), setComputeUnitPrice(60_000_000n), safe], p1)],
  ['a priority fee with no limit instruction (200,000 units per instruction assumed)', 'priority_fee_exceeds_cap', closeCase([setComputeUnitPrice(300_000_000n), safe], p1)],
  ['a compute limit above the maximum', 'compute_limit_too_high', closeCase([setComputeUnitLimit(1_400_001), safe], p1)],
  ['two price instructions', 'compute_budget_duplicate', closeCase([setComputeUnitPrice(1n), setComputeUnitPrice(2n), safe], p1)],
  ['a heap-frame request', 'compute_budget_not_allowed', closeCase([ix(PROGRAM_IDS.computeBudget, [1, 0, 128, 0, 0]), safe], p1)],
  ['an unknown token discriminator', 'unknown_discriminator', closeCase([safe, ix(PROGRAM_IDS.token, [99])], p1)],
  ['a fee payer that is not the user', 'fee_payer_not_user', { ...closeCase([close(1, { destination: ATTACKER, owner: ATTACKER })], p1), feePayer: ATTACKER }],
  ['a transaction above the size limit', 'transaction_too_large', closeCase(Array.from({ length: 30 }, (_, n) => close(n, { program: 'token-2022' })), plan(Array.from({ length: 30 }, (_, n): [number, Program] => [n, 'token-2022'])), { maxBytes: BATCH.planningLimitBytes })],
  ['the Jupiter program in a close', 'program_not_allowed', closeCase([safe, ix(PROGRAM_IDS.jupiterV6, [1])], p1)],
  ['an associated token account created in a close', 'program_not_allowed', closeCase([safe, ix(PROGRAM_IDS.associatedToken, [1])], p1)],
];

export interface BuildBody {
  inputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  addressesByLookupTableAddress: Record<string, string[]>;
  swapInstruction: { accounts: { pubkey: string }[] };
}

/** A recorded Jupiter build, its chain-read lookup tables and the sale terms that go with it. */
function makeSwapKit(fixture: string, sourceOf: (body: BuildBody) => string) {
  const body = loadFixture<BuildBody>('jupiter', fixture).response.body as BuildBody;
  const parts = partsFromJupiterBuild(body);
  const sourceAccount = sourceOf(body);
  // What the independent RPC would return for these tables (getMultipleAccounts), here rebuilt from the recorded lists.
  const chain = (lists: Record<string, string[]>) => lookupTablesFromAccounts(Object.entries(lists).map(([address, list]) => ({ address, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: encodeLookupTableAccount(list) })));
  const tables = chain(body.addressesByLookupTableAddress);
  const saleTerms = (over: Partial<SaleTerms> = {}): ClientTerms<SaleTerms> =>
    clientTerms({
      user: USER,
      inputAccount: sourceAccount,
      inputMint: { address: body.inputMint, token2022: false, transferHookProgram: null, unknownExtension: false },
      requestedAmount: BigInt(body.inAmount),
      // The client's own quote less its own slippage (the recorded build's quote and slippage stand in for them here).
      minimumReceived: minimumReceivedFor(BigInt(body.outAmount), BigInt(body.slippageBps)),
      ...over,
    });
  const swapOptions = (sale: ClientTerms<SaleTerms> = saleTerms()): PolicyOptions => ({ user: USER, purpose: 'swap', sale });
  const assembleBuild = (instructions: readonly InstructionSpec[], t: ChainLookupTables = tables) => assembleV0({ feePayer: USER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions, lookupTables: t });
  const withLimit = (list: readonly InstructionSpec[]) => [setComputeUnitLimit(190_000), ...list];
  const verify = (list: readonly InstructionSpec[], sale?: ClientTerms<SaleTerms>) => verifyTransaction(decodeTransaction(assembleBuild(withLimit(list)).bytes, tables), swapOptions(sale));
  const route = (list: readonly InstructionSpec[], change: (i: InstructionSpec) => InstructionSpec) => list.map((i) => (i.programId === PROGRAM_IDS.jupiterV6 ? change(i) : i));
  const setAccount = (n: number, address: string) => (i: InstructionSpec): InstructionSpec => ({ ...i, accounts: i.accounts.map((a, k) => (k === n ? { ...a, address } : a)) });
  const setRole = (n: number, role: InstructionSpec['accounts'][number]['role']) => (i: InstructionSpec): InstructionSpec => ({ ...i, accounts: i.accounts.map((a, k) => (k === n ? { ...a, role } : a)) });
  const setData = (offset: number, bytes: number[]) => (i: InstructionSpec): InstructionSpec => {
    const data = Uint8Array.from(i.data);
    data.set(bytes, offset);
    return { ...i, data };
  };
  const u16 = (n: number) => [n & 0xff, n >> 8];

  return { body, parts, sourceAccount, chain, tables, saleTerms, swapOptions, assembleBuild, withLimit, verify, route, setAccount, setRole, setData, u16 };
}

/** The recorded Jupiter build of xORCA to SOL: the `shared_accounts_route_v2` form. */
export const swapKit = makeSwapKit('build-xorca-sale', (body) => recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === body.inputMint)?.pubkey ?? '');
/** The recorded build of the part of 4mAeCB's EPCT that Jupiter quoted: the `route_v2` form (planning/ROUTE_V2_DESIGN.md). */
export const directKit = makeSwapKit('build-route-v2-epct-part', (body) => recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === body.inputMint)?.pubkey ?? '');
const { body, sourceAccount, route, setAccount, setData, u16 } = swapKit;

export const SWAP_CASES: readonly (readonly [string, string, (l: readonly InstructionSpec[]) => InstructionSpec[]])[] = [
  ['a route with 100 % slippage', 'route_minimum_below_agreed', (l) => route(l, setData(25, u16(10_000)))],
  ['a route with slippage above 100 %', 'route_minimum_below_agreed', (l) => route(l, setData(25, u16(20_000)))],
  ['an in_amount different from the request', 'route_amount_mismatch', (l) => route(l, setData(9, [1, 0, 0, 0, 0, 0, 0, 0]))],
  ['a non-zero platform fee', 'route_fee_not_neutral', (l) => route(l, setData(27, u16(50)))],
  ['a non-zero positive-slippage share', 'route_fee_not_neutral', (l) => route(l, setData(29, u16(100)))],
  ['a source mint that is not the mint being sold', 'route_source_mint_mismatch', (l) => route(l, setAccount(6, addressFrom(321)))],
  ['a destination mint that is not wrapped SOL', 'route_destination_mint_mismatch', (l) => route(l, setAccount(7, addressFrom(322)))],
  ['a source account that is another account of the user', 'route_source_not_input', (l) => route(l, setAccount(2, addressFrom(323)))],
  ['an authority that is not the user', 'route_user_not_signer', (l) => route(l, setAccount(1, ATTACKER))],
  ['source token program mismatch', 'route_token_program_mismatch', (l) => route(l, setAccount(8, PROGRAM_IDS.token2022))],
  ['an unknown Jupiter discriminator', 'unknown_discriminator', (l) => route(l, (i) => ({ ...i, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }))],
  ['a route cut short', 'malformed_instruction', (l) => route(l, (i) => ({ ...i, data: i.data.subarray(0, 20) }))],
  ['a SOL transfer to a third party', 'program_not_allowed', (l) => [...l, ix(PROGRAM_IDS.system, [2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0], [{ address: USER, role: 'writable-signer' }, { address: ATTACKER, role: 'writable' }])]],
  ['a tip: a SOL transfer after the swap', 'program_not_allowed', (l) => [...l, ix(PROGRAM_IDS.system, [2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], [{ address: USER, role: 'writable-signer' }, { address: addressFrom(555), role: 'writable' }])]],
  ['SyncNative in a sale', 'instruction_not_allowed', (l) => [...l, ix(PROGRAM_IDS.token, [17], [{ address: addressFrom(5), role: 'writable' }])]],
  ['a close of an account other than the temporary one', 'instruction_not_allowed', (l) => l.map((i) => (i.programId === PROGRAM_IDS.token ? setAccount(0, sourceAccount)(i) : i))],
  ['a close that pays someone else', 'close_destination_not_user', (l) => l.map((i) => (i.programId === PROGRAM_IDS.token ? setAccount(1, ATTACKER)(i) : i))],
  ['an account created for someone else', 'ata_not_for_user', (l) => l.map((i) => (i.programId === PROGRAM_IDS.associatedToken ? setAccount(2, ATTACKER)(i) : i))],
  ['an account created for another mint', 'ata_not_wrapped_sol', (l) => l.map((i) => (i.programId === PROGRAM_IDS.associatedToken ? setAccount(3, body.inputMint)(i) : i))],
  ['a second associated account', 'multiple_associated_accounts', (l) => [...l, l.find((i) => i.programId === PROGRAM_IDS.associatedToken) as InstructionSpec]],
  ['the temporary account left open', 'temporary_account_not_closed', (l) => l.filter((i) => i.programId !== PROGRAM_IDS.token)],
  ['no route at all', 'no_swap_instruction', (l) => l.filter((i) => i.programId !== PROGRAM_IDS.jupiterV6)],
];

const u64le = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));

/** The changes to a sale that no route instruction should survive: anything but the swap itself, bound to the kit's own build. */
function generalSwapCases(kit: typeof swapKit): readonly (readonly [string, string, (l: readonly InstructionSpec[]) => InstructionSpec[]])[] {
  const { body: b, sourceAccount: source, setAccount: set } = kit;
  return [
    ['a SOL transfer to a third party', 'program_not_allowed', (l) => [...l, ix(PROGRAM_IDS.system, [2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0], [{ address: USER, role: 'writable-signer' }, { address: ATTACKER, role: 'writable' }])]],
    ['SyncNative in a sale', 'instruction_not_allowed', (l) => [...l, ix(PROGRAM_IDS.token, [17], [{ address: addressFrom(5), role: 'writable' }])]],
    ['a Transfer in a sale', 'instruction_not_allowed', (l) => [...l, ix(PROGRAM_IDS.token, [3, 1, 0, 0, 0, 0, 0, 0, 0], [{ address: source, role: 'writable' }, { address: ATTACKER, role: 'writable' }, { address: USER, role: 'readonly-signer' }])]],
    ['an Approve in a sale', 'instruction_not_allowed', (l) => [...l, ix(PROGRAM_IDS.token, [4, 1, 0, 0, 0, 0, 0, 0, 0], [{ address: source, role: 'writable' }, { address: ATTACKER, role: 'readonly' }, { address: USER, role: 'readonly-signer' }])]],
    ['a close of an account other than the temporary one', 'instruction_not_allowed', (l) => l.map((i) => (i.programId === PROGRAM_IDS.token ? set(0, source)(i) : i))],
    ['a close that pays someone else', 'close_destination_not_user', (l) => l.map((i) => (i.programId === PROGRAM_IDS.token ? set(1, ATTACKER)(i) : i))],
    ['a close authorised by someone else', 'authority_not_user', (l) => l.map((i) => (i.programId === PROGRAM_IDS.token ? set(2, ATTACKER)(i) : i))],
    ['an account created for someone else', 'ata_not_for_user', (l) => l.map((i) => (i.programId === PROGRAM_IDS.associatedToken ? set(2, ATTACKER)(i) : i))],
    ['an account created for another mint', 'ata_not_wrapped_sol', (l) => l.map((i) => (i.programId === PROGRAM_IDS.associatedToken ? set(3, b.inputMint)(i) : i))],
    ['the temporary account left open', 'temporary_account_not_closed', (l) => l.filter((i) => i.programId !== PROGRAM_IDS.token)],
    ['no route at all', 'no_swap_instruction', (l) => l.filter((i) => i.programId !== PROGRAM_IDS.jupiterV6)],
    ['a second route instruction', 'multiple_swap_instructions', (l) => [...l, l.find((i) => i.programId === PROGRAM_IDS.jupiterV6) as InstructionSpec]],
  ];
}

/** Every change to the recorded `route_v2` sale (offsets and positions of that layout) that the policy must refuse, and why. */
export const DIRECT_SWAP_CASES: readonly (readonly [string, string, (l: readonly InstructionSpec[]) => InstructionSpec[]])[] = (() => {
  const { route: r, setAccount: set, setRole, setData: data, u16: u } = directKit;
  const other = addressFrom(321);
  return [
    ['an in_amount different from the request', 'route_amount_mismatch', (l) => r(l, data(8, [1, 0, 0, 0, 0, 0, 0, 0]))],
    ['slippage raised from 1 % to 3 %: the minimum falls below the agreed one', 'route_minimum_below_agreed', (l) => r(l, data(24, u(300)))],
    ['a route with 100 % slippage', 'route_minimum_below_agreed', (l) => r(l, data(24, u(10_000)))],
    ['a route with slippage above 100 %', 'route_minimum_below_agreed', (l) => r(l, data(24, u(20_000)))],
    ['the quoted output halved, the slippage kept', 'route_minimum_below_agreed', (l) => r(l, data(16, u64le(111_635_864n)))],
    ['a non-zero platform fee', 'route_fee_not_neutral', (l) => r(l, data(26, u(50)))],
    ['a non-zero positive-slippage share', 'route_fee_not_neutral', (l) => r(l, data(28, u(100)))],
    ['an authority that is not the user', 'route_user_not_signer', (l) => r(l, set(0, ATTACKER))],
    ['a source account that is not the account being sold', 'route_source_not_input', (l) => r(l, set(1, other))],
    ['proceeds to an account that is not the temporary one: the attacker', 'route_destination_not_user', (l) => r(l, set(2, ATTACKER))],
    ['proceeds to the user’s own wallet account', 'route_destination_not_user', (l) => r(l, set(2, USER))],
    ['proceeds to the account being sold', 'route_destination_not_user', (l) => r(l, set(2, directKit.sourceAccount))],
    ['a source mint that is not the mint being sold', 'route_source_mint_mismatch', (l) => r(l, set(3, other))],
    ['a destination mint that is not wrapped SOL', 'route_destination_mint_mismatch', (l) => r(l, set(4, other))],
    ['a source token program that does not fit the mint', 'route_token_program_mismatch', (l) => r(l, set(5, PROGRAM_IDS.token2022))],
    ['a destination token program that is not Token', 'route_token_program_mismatch', (l) => r(l, set(6, PROGRAM_IDS.token2022))],
    ['the optional account set to the attacker', 'route_unexpected_account', (l) => r(l, set(7, ATTACKER))],
    ['the optional account set to the temporary account', 'route_unexpected_account', (l) => r(l, set(7, l.find((i) => i.programId === PROGRAM_IDS.associatedToken)?.accounts[1]?.address ?? ''))],
    ['an event authority that is not Jupiter’s', 'route_unexpected_account', (l) => r(l, set(8, other))],
    ['a program account that is not Jupiter’s', 'route_unexpected_account', (l) => r(l, set(9, other))],
    ['a mint made writable', 'route_unexpected_account', (l) => r(l, setRole(3, 'writable'))],
    ['a token program made a signer', 'route_unexpected_account', (l) => r(l, setRole(5, 'readonly-signer'))],
    ['an unknown Jupiter discriminator', 'unknown_discriminator', (l) => r(l, (i) => ({ ...i, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }))],
    ['the documented but unaccepted `route` (v1)', 'unknown_discriminator', (l) => r(l, (i) => ({ ...i, data: Uint8Array.from([0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a, ...i.data.subarray(8)]) }))],
    ['the documented but unaccepted `route_with_attestation`', 'unknown_discriminator', (l) => r(l, (i) => ({ ...i, data: Uint8Array.from([...createHash('sha256').update('global:route_with_attestation').digest().subarray(0, 8), ...i.data.subarray(8)]) }))],
    ['a route cut short', 'malformed_instruction', (l) => r(l, (i) => ({ ...i, data: i.data.subarray(0, 20) }))],
    ['too few accounts', 'malformed_instruction', (l) => r(l, (i) => ({ ...i, accounts: i.accounts.slice(0, 9) }))],
    ...generalSwapCases(directKit),
  ];
})();
