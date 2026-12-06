import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { BATCH, PROGRAM_IDS, WRAPPED_SOL_MINT } from '@core/constants';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  assembleV0,
  base58Of32Bytes,
  burnChecked,
  clientTerms,
  closeAccount,
  closedAccountsOf,
  type ClientTerms,
  type ClosePlan,
  decodeTransaction,
  feeLamportsOf,
  fromBase64,
  harvestWithheldTokensToMint,
  type InstructionSpec,
  JupiterBuildError,
  jupiterBuildQuery,
  LookupTableError,
  lookupTablesFromAccounts,
  minimumReceivedFor,
  partsFromJupiterBuild,
  priorityFeeLamports,
  type SaleTerms,
  setComputeUnitLimit,
  setComputeUnitPrice,
  type ChainLookupTables,
  type DecodedTransaction,
  verifyClosePlan,
  verifySale,
  type Verdict,
  writableAccountsOf,
  type AccountState,
} from '@core/solana';

import { checkCloseDelta, checkSwapDelta, type PolicyOptions, verifyTransaction } from '@core/solana/internal';

import { loadFixture } from './support/fixtures';
import { addressFrom, approved, ATTACKER, BLOCKHASH, encodeLookupTableAccount, recordedAccounts, stateMap, tokenAccount, USER, wallet } from './support/solana';

const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
type Program = 'token' | 'token-2022';

const close = (n: number, over: Partial<Parameters<typeof closeAccount>[0]> = {}) => closeAccount({ account: addressFrom(n), destination: USER, owner: USER, program: 'token', ...over });
const burn = (n: number, over: Partial<Parameters<typeof burnChecked>[0]> = {}) => burnChecked({ account: addressFrom(n), mint: addressFrom(1000 + n), authority: USER, amount: 5n, decimals: 6, program: 'token', ...over });
const ix = (programId: string, data: number[], accounts: InstructionSpec['accounts'] = []): InstructionSpec => ({ programId, accounts, data: Uint8Array.from(data) });

/** The consented plan for `closes` (account number and program) and `burns` (account number, raw balance, decimals). */
const plan = (closes: readonly (number | [number, Program])[], burns: readonly [number, bigint, number][] = [], harvests: ClosePlan['harvests'] = []): ClientTerms<ClosePlan> =>
  clientTerms({
    user: USER,
    closes: closes.map((c) => (typeof c === 'number' ? { account: addressFrom(c), program: 'token' as const } : { account: addressFrom(c[0]), program: c[1] })),
    burns: burns.map(([n, rawAmount, decimals]) => approved({ account: addressFrom(n), mint: addressFrom(1000 + n), rawAmount, decimals })),
    harvests: harvests ?? [],
  });

function assemble(instructions: readonly InstructionSpec[], lookupTables?: ChainLookupTables, feePayer: string = USER) {
  return assembleV0({ feePayer, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions, ...(lookupTables ? { lookupTables } : {}) });
}
const decode = (instructions: readonly InstructionSpec[], lookupTables?: ChainLookupTables, feePayer?: string) => decodeTransaction(assemble(instructions, lookupTables, feePayer).bytes, lookupTables);
const closeOptions = (p: ClientTerms<ClosePlan>, extra: { purpose?: 'close' | 'burn-close'; maxBytes?: number } = {}): PolicyOptions => ({ user: USER, purpose: extra.purpose ?? 'close', plan: p, ...(extra.maxBytes ? { maxBytes: extra.maxBytes } : {}) });
const checkClose = (instructions: readonly InstructionSpec[], p: ClientTerms<ClosePlan>, extra: Parameters<typeof closeOptions>[1] = {}): Verdict => verifyTransaction(decode(instructions), closeOptions(p, extra));
const codes = (verdict: Verdict): string[] => (verdict.ok ? [] : verdict.violations.map((v) => v.code));
const expectRejected = (verdict: Verdict, code: string) => expect(codes(verdict), JSON.stringify(verdict)).toContain(code);

describe('builders and decoder', () => {
  it('build the program instructions byte for byte and decode back to what was built', () => {
    expect(close(1).data).toEqual(Uint8Array.of(9));
    expect(close(1, { program: 'token-2022' }).programId).toBe(PROGRAM_IDS.token2022);
    const b = burnChecked({ account: addressFrom(1), mint: addressFrom(2), authority: USER, amount: 258n, decimals: 6, program: 'token' });
    expect([...b.data]).toEqual([15, 2, 1, 0, 0, 0, 0, 0, 0, 6]);
    expect(b.accounts.map((a) => a.role)).toEqual(['writable', 'writable', 'readonly']);
    expect([...setComputeUnitLimit(190_000).data]).toEqual([2, 0x30, 0xe6, 0x02, 0x00]);
    expect([...setComputeUnitPrice(2000n).data]).toEqual([3, 0xd0, 0x07, 0, 0, 0, 0, 0, 0]);
    expect([...harvestWithheldTokensToMint({ mint: addressFrom(3), sources: [addressFrom(4)] }).data]).toEqual([26, 4]);

    const assembled = assemble([setComputeUnitLimit(10_000), close(1), burn(2)]);
    const decoded = decodeTransaction(assembled.bytes);
    expect(assembled.size).toBe(assembled.bytes.length);
    expect(fromBase64(assembled.base64)).toEqual(assembled.bytes);
    expect(decoded).toMatchObject({ version: 0, feePayer: USER, requiredSigners: [USER], signatureSlots: 1, hasUnresolvedLookups: false, size: assembled.size });
    expect(decoded.instructions.map((i) => i.programId)).toEqual([PROGRAM_IDS.computeBudget, PROGRAM_IDS.token, PROGRAM_IDS.token]);
    expect(decoded.instructions[1]?.accounts.map((a) => [a.address, a.signer, a.writable])).toEqual([[addressFrom(1), false, true], [USER, true, true], [USER, true, true]]);
    expect(writableAccountsOf(decoded)).toEqual(expect.arrayContaining([USER, addressFrom(1), addressFrom(2), addressFrom(1002)]));
    expect(feeLamportsOf(decoded)).toBe(5_000n);
  });

  it('rejects bytes that are not a transaction', () => {
    expect(() => decodeTransaction(Uint8Array.of(1, 2, 3))).toThrow();
  });

  it('builds a build request that carries no tip, fee account or referral', () => {
    const query = jupiterBuildQuery({ inputMint: addressFrom(1), outputMint: WRAPPED_SOL_MINT, amount: 528_906n, taker: USER, slippageBps: 100 });
    expect(Object.keys(query).sort()).toEqual(['amount', 'inputMint', 'outputMint', 'slippageBps', 'taker']);
  });

  it('computes the minimum a quote implies with integer basis points', () => {
    // floor(quoted x (10,000 - slippage) / 10,000): 1 lamport below Jupiter's reported threshold when the product is fractional.
    expect(minimumReceivedFor(16_198_642n, 100n)).toBe(16_036_655n);
    expect(minimumReceivedFor(16_255_063n, 50n)).toBe(16_173_787n);
    expect(minimumReceivedFor(1000n, 100n)).toBe(990n);
    expect(() => minimumReceivedFor(1n, 10_001n)).toThrow(RangeError);
  });
});

describe('policy: closes and burns must match the consented plan', () => {
  it('accepts a close batch of 24 mixed-program accounts and a burn+close batch of 10 pairs, within the planning size', () => {
    const closes = Array.from({ length: 24 }, (_, n) => close(n, { program: n % 2 === 0 ? 'token' : 'token-2022' }));
    const p = plan(Array.from({ length: 24 }, (_, n): [number, Program] => [n, n % 2 === 0 ? 'token' : 'token-2022']));
    const a = assemble([setComputeUnitLimit(100_000), setComputeUnitPrice(1000n), ...closes]);
    expect(a.size).toBeLessThanOrEqual(BATCH.planningLimitBytes);
    expect(verifyTransaction(decodeTransaction(a.bytes), closeOptions(p, { maxBytes: BATCH.planningLimitBytes }))).toEqual({ ok: true });
    const pairs = Array.from({ length: 10 }, (_, n) => [burn(n), close(n)]).flat();
    const pp = plan(Array.from({ length: 10 }, (_, n) => n), Array.from({ length: 10 }, (_, n): [number, bigint, number] => [n, 5n, 6]));
    expect(checkClose([setComputeUnitLimit(100_000), ...pairs], pp, { purpose: 'burn-close', maxBytes: BATCH.planningLimitBytes })).toEqual({ ok: true });
  });

  it('allows a harvest only when the plan names it', () => {
    const harvest = harvestWithheldTokensToMint({ mint: addressFrom(5), sources: [addressFrom(6)] });
    const instructions = [harvest, close(6, { program: 'token-2022' })];
    expectRejected(checkClose(instructions, plan([[6, 'token-2022']])), 'plan_harvest_not_planned');
    expect(checkClose(instructions, plan([[6, 'token-2022']], [], [{ mint: addressFrom(5), sources: [addressFrom(6)] }]))).toEqual({ ok: true });
    expectRejected(checkClose([close(6, { program: 'token-2022' })], plan([[6, 'token-2022']], [], [{ mint: addressFrom(5), sources: [addressFrom(6)] }])), 'plan_item_missing');
  });

  it.each<[string, string, () => Verdict]>([
    ['a burn of an account that is not in the plan', 'plan_burn_not_planned', () => checkClose([burn(1), burn(2), close(1), close(2)], plan([1, 2], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a burn of less than the planned balance', 'burn_amount_mismatch', () => checkClose([burn(1, { amount: 4n }), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a burn with other decimals', 'burn_decimals_mismatch', () => checkClose([burn(1, { decimals: 9 }), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a burn that names another mint', 'burn_mint_mismatch', () => checkClose([burn(1, { mint: addressFrom(77) }), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a burn with malformed data', 'malformed_instruction', () => checkClose([ix(PROGRAM_IDS.token, [15, 1, 0, 0], [{ address: addressFrom(1), role: 'writable' }, { address: addressFrom(1001), role: 'writable' }, { address: USER, role: 'readonly-signer' }]), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a planned close missing from the transaction', 'plan_item_missing', () => checkClose([close(1)], plan([1, 2]))],
    ['a planned burn missing from the transaction', 'plan_item_missing', () => checkClose([close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a close of an account that is not in the plan', 'plan_close_not_planned', () => checkClose([close(1), close(2)], plan([1]))],
    ['a close repeated', 'plan_close_not_planned', () => checkClose([close(1), close(1)], plan([1]))],
    ['a close with the wrong program', 'plan_close_not_planned', () => checkClose([close(1, { program: 'token-2022' })], plan([1]))],
  ])('%s', (_name, code, run) => {
    expectRejected(run(), code);
  });
});

describe('policy: rejects each crafted case', () => {
  const safe = close(1);
  const p1 = plan([1]);
  it.each<[string, string, () => Verdict]>([
    ['an extra signer', 'signer_count', () => checkClose([{ ...safe, accounts: [...safe.accounts, { address: ATTACKER, role: 'readonly-signer' }] }], p1)],
    ['a program outside the allowlist', 'program_not_allowed', () => checkClose([safe, ix(MEMO, [1])], p1)],
    ['an approve instruction', 'instruction_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.token, [4, 255, 0, 0, 0, 0, 0, 0, 0], [{ address: addressFrom(1), role: 'writable' }, { address: ATTACKER, role: 'readonly' }, { address: USER, role: 'readonly-signer' }])], p1)],
    ['a set-authority instruction', 'instruction_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.token, [6, 2, 1, ...new Array<number>(32).fill(9)], [{ address: addressFrom(1), role: 'writable' }, { address: USER, role: 'readonly-signer' }])], p1)],
    ['a token transfer', 'instruction_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.token, [3, 1, 0, 0, 0, 0, 0, 0, 0], [{ address: addressFrom(1), role: 'writable' }, { address: ATTACKER, role: 'writable' }, { address: USER, role: 'readonly-signer' }])], p1, { purpose: 'burn-close' })],
    ['a SOL transfer to a third party', 'program_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.system, [2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0], [{ address: USER, role: 'writable-signer' }, { address: ATTACKER, role: 'writable' }])], p1)],
    ['a close whose rent goes to someone else', 'close_destination_not_user', () => checkClose([close(1, { destination: ATTACKER })], p1)],
    ['a close authorised by someone else', 'authority_not_user', () => checkClose([close(1, { owner: ATTACKER })], p1)],
    ['a burn authorised by someone else', 'authority_not_user', () => checkClose([burn(1, { authority: ATTACKER }), close(1)], plan([1], [[1, 5n, 6]]), { purpose: 'burn-close' })],
    ['a burn in a close-only transaction', 'instruction_not_allowed', () => checkClose([burn(1), close(1)], plan([1], [[1, 5n, 6]]))],
    ['an excessive priority fee', 'priority_fee_exceeds_cap', () => checkClose([setComputeUnitLimit(1_000_000), setComputeUnitPrice(60_000_000n), safe], p1)],
    ['a priority fee with no limit instruction (200,000 units per instruction assumed)', 'priority_fee_exceeds_cap', () => checkClose([setComputeUnitPrice(300_000_000n), safe], p1)],
    ['a compute limit above the maximum', 'compute_limit_too_high', () => checkClose([setComputeUnitLimit(1_400_001), safe], p1)],
    ['two price instructions', 'compute_budget_duplicate', () => checkClose([setComputeUnitPrice(1n), setComputeUnitPrice(2n), safe], p1)],
    ['a heap-frame request', 'compute_budget_not_allowed', () => checkClose([ix(PROGRAM_IDS.computeBudget, [1, 0, 128, 0, 0]), safe], p1)],
    ['an unknown token discriminator', 'unknown_discriminator', () => checkClose([safe, ix(PROGRAM_IDS.token, [99])], p1)],
    ['a fee payer that is not the user', 'fee_payer_not_user', () => verifyTransaction(decode([close(1, { destination: ATTACKER, owner: ATTACKER })], undefined, ATTACKER), closeOptions(p1))],
    ['a transaction above the size limit', 'transaction_too_large', () => checkClose(Array.from({ length: 30 }, (_, n) => close(n, { program: 'token-2022' })), plan(Array.from({ length: 30 }, (_, n): [number, Program] => [n, 'token-2022'])), { maxBytes: BATCH.planningLimitBytes })],
    ['the Jupiter program in a close', 'program_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.jupiterV6, [1])], p1)],
    ['an associated token account created in a close', 'program_not_allowed', () => checkClose([safe, ix(PROGRAM_IDS.associatedToken, [1])], p1)],
  ])('%s', (_name, code, run) => {
    expectRejected(run(), code);
  });

  it('reports every violation, not just the first', () => {
    expect(codes(checkClose([ix(MEMO, [1]), close(1, { destination: ATTACKER })], p1))).toEqual(expect.arrayContaining(['program_not_allowed', 'close_destination_not_user']));
  });

  it('leaves no program id reachable without a check: any instruction to any known program is rejected unless it is one we build', () => {
    for (const programId of Object.values(PROGRAM_IDS)) {
      for (const purpose of ['close', 'burn-close'] as const) {
        const verdict = checkClose([ix(programId, [255, 255, 255, 255, 255, 255, 255, 255, 255])], plan([]), { purpose });
        expect(verdict.ok, `${programId} in ${purpose}`).toBe(false);
      }
    }
    expectRejected(checkClose([safe, ix(addressFrom(31), [0])], p1), 'program_not_allowed');
  });

  it('computes the priority fee as price x limit / 1,000,000, rounded up', () => {
    expect(priorityFeeLamports(2000n, 190_000n)).toBe(380n);
    expect(priorityFeeLamports(1n, 1n)).toBe(1n);
    expect(priorityFeeLamports(0n, 1_400_000n)).toBe(0n);
  });
});

interface BuildBody {
  inputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  addressesByLookupTableAddress: Record<string, string[]>;
  swapInstruction: { accounts: { pubkey: string }[] };
}

describe('policy: swap', () => {
  const body = loadFixture<BuildBody>('jupiter', 'build-xorca-sale').response.body as BuildBody;
  const parts = partsFromJupiterBuild(body);
  const sourceAccount = recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === body.inputMint)?.pubkey ?? '';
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
  const setData = (offset: number, bytes: number[]) => (i: InstructionSpec): InstructionSpec => {
    const data = Uint8Array.from(i.data);
    data.set(bytes, offset);
    return { ...i, data };
  };
  const u16 = (n: number) => [n & 0xff, n >> 8];

  it('accepts the recorded Jupiter build (xORCA to SOL) with a limit of our own', () => {
    expect(sourceAccount).toBe(body.swapInstruction.accounts[2]?.pubkey);
    const assembled = assembleBuild(withLimit(parts.instructions));
    expect(assembled.size).toBeLessThanOrEqual(BATCH.maxTransactionBytes);
    const decoded = decodeTransaction(assembled.bytes, tables);
    expect(decoded.lookupReferences.length).toBeGreaterThan(0);
    expect(decoded.requiredSigners).toEqual([USER]);
    expect(verifyTransaction(decoded, swapOptions())).toEqual({ ok: true });
    expect(closedAccountsOf(decoded)).toHaveLength(1);
  });

  it('rejects a swap decoded without its lookup tables', () => {
    expectRejected(verifyTransaction(decodeTransaction(assembleBuild(withLimit(parts.instructions)).bytes), swapOptions()), 'unresolved_lookup_tables');
  });

  it('rejects a route whose destination hides in a lookup table whose real contents differ from what a server says', () => {
    const table = addressFrom(900);
    const real = [ATTACKER, addressFrom(901), addressFrom(902)];
    const temp = parts.instructions.find((i) => i.programId === PROGRAM_IDS.associatedToken)?.accounts[1]?.address ?? '';
    const redirected = route(parts.instructions, setAccount(5, ATTACKER));
    const withTable = { ...body.addressesByLookupTableAddress, [table]: real };
    const chainTables = chain(withTable);
    const assembled = assembleBuild(withLimit(redirected), chainTables);
    expectRejected(verifyTransaction(decodeTransaction(assembled.bytes, chainTables), swapOptions()), 'route_destination_not_user');
    // Resolved from the list a hostile server would send, the same bytes look harmless: this is why only chain-read
    // tables can be passed (ChainLookupTables has a single constructor, lookupTablesFromAccounts).
    const fake = chain({ ...withTable, [table]: [temp, addressFrom(901), addressFrom(902)] });
    expect(codes(verifyTransaction(decodeTransaction(assembled.bytes, fake), swapOptions()))).not.toContain('route_destination_not_user');
    expect(decodeTransaction(assembled.bytes, chainTables).lookupReferences.some((r) => r.table === table)).toBe(true);
  });

  it.each<[string, string, (l: readonly InstructionSpec[]) => InstructionSpec[]]>([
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
  ])('%s', (_name, code, mutate) => {
    expectRejected(verify(mutate(parts.instructions)), code);
  });

  it('rejects a sale whose input mint is missing, has an unverified hook, or carries an unknown extension', () => {
    const missing = clientTerms({ ...saleTerms(), inputMint: undefined } as unknown as SaleTerms);
    expectRejected(verify(parts.instructions, missing), 'input_mint_missing');
    const mint = (extra: object) => saleTerms({ inputMint: { address: body.inputMint, token2022: true, transferHookProgram: null, unknownExtension: false, ...extra } });
    expectRejected(verify(parts.instructions, mint({ transferHookProgram: addressFrom(77) })), 'hook_token_not_verified');
    expectRejected(verify(parts.instructions, mint({ unknownExtension: true })), 'hook_token_not_verified');
  });

  it('refuses a build response that carries a tip instruction, or that is not usable', () => {
    expect(() => partsFromJupiterBuild({ ...body, tipInstruction: { programId: PROGRAM_IDS.system, accounts: [], data: 'AgAAAAEAAAAAAAAA' } })).toThrow(JupiterBuildError);
    expect(() => partsFromJupiterBuild({})).toThrow(JupiterBuildError);
    expect(() => partsFromJupiterBuild({ swapInstruction: { programId: 1 }, blockhashWithMetadata: {} })).toThrow(JupiterBuildError);
  });

  it('rejects the recorded JupiterZ order-with-taker transaction: it needs two signatures', () => {
    const order = loadFixture<{ transaction: string; router: string }>('jupiter', 'order-with-taker').response.body;
    expect(order?.router).toBe('jupiterz');
    const decoded = decodeTransaction(fromBase64(order?.transaction ?? ''));
    expect(decoded.requiredSigners).toHaveLength(2);
    expect(decoded.signatureSlots).toBe(2);
    expectRejected(verifyTransaction(decoded, swapOptions()), 'signer_count');
  });
});

describe('lookup tables from the chain', () => {
  const owner = ADDRESS_LOOKUP_TABLE_PROGRAM;
  it('parse the account data the chain stores, and refuse anything else', () => {
    const list = [addressFrom(1), addressFrom(2)];
    const tables = lookupTablesFromAccounts([{ address: addressFrom(50), owner, data: encodeLookupTableAccount(list) }]);
    expect(tables[addressFrom(50)]).toEqual(list);
    expect(() => lookupTablesFromAccounts([{ address: addressFrom(50), owner: PROGRAM_IDS.system, data: encodeLookupTableAccount(list) }])).toThrow(LookupTableError);
    expect(() => lookupTablesFromAccounts([{ address: addressFrom(50), owner, data: encodeLookupTableAccount(list).subarray(0, 60) }])).toThrow(LookupTableError);
    expect(() => lookupTablesFromAccounts([{ address: addressFrom(50), owner, data: new Uint8Array(56) }])).toThrow(LookupTableError);
  });
});

describe('simulation balance-delta checks', () => {
  const OTHER = addressFrom(14);

  describe('sale', () => {
    // The recorded build as a decoded transaction: its writable accounts are what the caller must read.
    const body = loadFixture<BuildBody>('jupiter', 'build-xorca-sale').response.body as BuildBody;
    const parts = partsFromJupiterBuild(body);
    const tables = lookupTablesFromAccounts(Object.entries(body.addressesByLookupTableAddress).map(([address, list]) => ({ address, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: encodeLookupTableAccount(list) })));
    const tx: DecodedTransaction = decodeTransaction(assembleV0({ feePayer: USER, blockhash: parts.blockhash, lastValidBlockHeight: 1n, instructions: [setComputeUnitLimit(190_000), ...parts.instructions], lookupTables: tables }).bytes, tables);
    const input = parts.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)?.accounts[2]?.address ?? '';
    const temp = closedAccountsOf(tx)[0] ?? '';
    const sale = clientTerms<SaleTerms>({ user: USER, inputAccount: input, inputMint: { address: body.inputMint, token2022: false, transferHookProgram: null, unknownExtension: false }, requestedAmount: 528_906n, minimumReceived: 16_036_655n });
    const settlement = { feeLamports: feeLamportsOf(tx), temporaryRentLamports: 0n, expectedClosed: new Set([temp]) };
    const poolState = (address: string): AccountState => ({ address, lamports: 1_000n, owner: addressFrom(800), dataLength: 300 });
    const others = writableAccountsOf(tx).filter((a) => a !== USER && a !== input && a !== temp);
    const preFor = (over: (AccountState | [string, null])[] = []) => stateMap(wallet(USER, 1_000_000_000n), tokenAccount(input, { mint: body.inputMint, amount: 21_236_499n }), [temp, null], ...others.map(poolState), ...over);
    const goodPost = (over: (AccountState | [string, null])[] = []) =>
      stateMap(wallet(USER, 1_000_000_000n + 16_200_000n), tokenAccount(input, { mint: body.inputMint, amount: 21_236_499n - 528_906n }), wallet(temp, 0n), ...others.map(poolState), ...over);
    const run = (pre = preFor(), post = goodPost(), s = sale) => checkSwapDelta({ user: USER, tx, sale: s, settlement, pre, post });

    it('accepts a sale that takes at most the request and pays at least the minimum', () => {
      expect(run()).toEqual({ ok: true });
    });

    it('verifySale runs the policy first: a policy violation is returned even though the delta check would pass', () => {
      const hooked = clientTerms<SaleTerms>({ ...sale, inputMint: { ...sale.inputMint, unknownExtension: true } });
      expect(run(preFor(), goodPost(), hooked)).toEqual({ ok: true }); // the delta check alone is satisfied
      const verdict = verifySale(tx, hooked, preFor(), goodPost());
      expectRejected(verdict, 'hook_token_not_verified');
      expect(codes(verdict).every((c) => c === 'hook_token_not_verified')).toBe(true); // no delta violation was reported: it never ran
    });

    it('verifySale derives the settlement itself and accepts the good case, and still catches a delta failure after the policy passed', () => {
      expect(verifySale(tx, sale, preFor(), goodPost())).toEqual({ ok: true });
      expectRejected(verifySale(tx, sale, preFor(), goodPost([wallet(USER, 1_000_000_000n + 1_000n)])), 'sol_increase_below_minimum');
    });

    it('an existing wrapped-SOL account the route pays into cannot hide a shortfall: what it already held is not counted', () => {
      const held = 1_002_039_280n; // 1 wrapped SOL and the rent, already in the account that the cleanup closes
      const withHeld = preFor([tokenAccount(temp, { mint: WRAPPED_SOL_MINT, amount: 1_000_000_000n, lamports: held })]);
      const shortfall = goodPost([wallet(USER, 1_000_000_000n + held + 1_000n)]);
      expectRejected(run(withHeld, shortfall), 'sol_increase_below_minimum');
      expect(run(withHeld, goodPost([wallet(USER, 1_000_000_000n + held + 16_200_000n)]))).toEqual({ ok: true });
    });

    it.each<[string, string, () => Verdict]>([
      ['more input taken than requested', 'input_decrease_exceeds_requested', () => run(preFor(), goodPost([tokenAccount(input, { mint: body.inputMint, amount: 0n })]))],
      ['input that grew', 'input_increased', () => run(preFor(), goodPost([tokenAccount(input, { mint: body.inputMint, amount: 30_000_000n })]))],
      ['less SOL than the minimum', 'sol_increase_below_minimum', () => run(preFor(), goodPost([wallet(USER, 1_000_000_000n + 1_000n)]))],
      ['a delegate set on the input account in the post-state', 'token_account_changed', () => run(preFor(), goodPost([tokenAccount(input, { mint: body.inputMint, amount: 21_236_499n - 528_906n, delegate: ATTACKER, delegatedAmount: 1n })]))],
      ['a close authority set on the input account', 'token_account_changed', () => run(preFor(), goodPost([tokenAccount(input, { mint: body.inputMint, amount: 21_236_499n - 528_906n, closeAuthority: ATTACKER })]))],
      ['the input account frozen', 'token_account_changed', () => run(preFor(), goodPost([tokenAccount(input, { mint: body.inputMint, amount: 21_236_499n - 528_906n, frozen: true })]))],
      ['the wallet changing its owning program', 'wallet_changed', () => run(preFor(), goodPost([{ address: USER, lamports: 1_016_200_000n, owner: addressFrom(801), dataLength: 0 }]))],
      ['the wallet gaining data', 'wallet_changed', () => run(preFor(), goodPost([{ address: USER, lamports: 1_016_200_000n, owner: PROGRAM_IDS.system, dataLength: 8 }]))],
      ['another token account of the user changing', 'unexpected_change', () => run(preFor([tokenAccount(OTHER, { amount: 7n })]), goodPost([tokenAccount(OTHER, { amount: 0n })]))],
      ['another token account of the user getting a delegate', 'unexpected_change', () => run(preFor([tokenAccount(OTHER, { amount: 7n })]), goodPost([tokenAccount(OTHER, { amount: 7n, delegate: ATTACKER })]))],
      ['another token account of the user closed', 'unexpected_change', () => run(preFor([tokenAccount(OTHER, { amount: 7n })]), goodPost([wallet(OTHER, 0n)]))],
      ['a writable account that was not read', 'state_not_covered', () => run(new Map([...preFor()].filter(([a]) => a !== others[0])), goodPost())],
      ['the temporary account left open', 'account_not_closed', () => run(preFor(), goodPost([tokenAccount(temp, { amount: 0n })]))],
      ['an account appearing that was never read', 'unexpected_change', () => run(preFor(), goodPost([poolState(addressFrom(802))]))],
      ['no post-state for the wallet', 'missing_state', () => run(preFor(), new Map([...goodPost()].filter(([a]) => a !== USER)))],
    ])('%s', (_name, code, go) => {
      expectRejected(go(), code);
    });
  });

  describe('closes and burn+close', () => {
    const tx = decode([close(10), close(12), burn(13), close(13)], undefined);
    const A = addressFrom(10);
    const B = addressFrom(12);
    const C = addressFrom(13);
    const settlement = (closed = [A, B, C], feeLamports = 5_000n) => ({ closed, feeLamports });
    const readAll = (over: (AccountState | [string, null])[] = []) =>
      stateMap(wallet(USER, 1_000_000_000n), tokenAccount(A), tokenAccount(B), tokenAccount(C, { amount: 5n, mint: addressFrom(1013) }), { address: addressFrom(1013), lamports: 1_461_600n, owner: PROGRAM_IDS.token, dataLength: 82 }, ...over);
    const post = (over: (AccountState | [string, null])[] = [], gain = 3n * 2_039_280n) =>
      stateMap(wallet(USER, 1_000_000_000n + gain - 5_000n), wallet(A, 0n), [B, null], wallet(C, 0n), { address: addressFrom(1013), lamports: 1_461_600n, owner: PROGRAM_IDS.token, dataLength: 82 }, ...over);
    const run = (pre = readAll(), po = post(), s = settlement()) => checkCloseDelta({ user: USER, tx, settlement: s, pre, post: po });

    it('accepts closes that are gone and return exactly the lamports of the closed accounts read from the chain', () => {
      expect(run()).toEqual({ ok: true });
    });

    it('verifyClosePlan takes the closed list from the plan, runs the policy first, and judges the delta after', () => {
      const consented = plan([10, 12, 13], [[13, 5n, 6]]);
      expect(verifyClosePlan(tx, 'burn-close', consented, readAll(), post())).toEqual({ ok: true });
      // A plan that does not match the transaction fails the policy; the delta check (which would pass) never runs.
      const verdict = verifyClosePlan(tx, 'burn-close', plan([10, 13], [[13, 5n, 6]]), readAll(), post());
      expectRejected(verdict, 'plan_close_not_planned');
      expect(codes(verdict).every((c) => c.startsWith('plan_'))).toBe(true);
      // A matching plan still fails when the simulation shows fewer lamports returned.
      expectRejected(verifyClosePlan(tx, 'burn-close', consented, readAll(), post([], 2_039_280n)), 'returned_lamports_mismatch');
    });

    it.each<[string, string, () => Verdict]>([
      ['less lamports returned than the accounts held', 'returned_lamports_mismatch', () => run(readAll(), post([], 2_039_280n))],
      ['an account that is not closed', 'account_not_closed', () => run(readAll(), post([tokenAccount(A)]))],
      ['a planned account that was not read', 'missing_state', () => run(new Map([...readAll()].filter(([a]) => a !== B)), post(), settlement())],
      ['a writable account that was not read (the burn mint)', 'state_not_covered', () => run(new Map([...readAll()].filter(([a]) => a !== addressFrom(1013))))],
      ['another token account of the user changing', 'unexpected_change', () => run(readAll([tokenAccount(OTHER, { amount: 4n })]), post([tokenAccount(OTHER, { amount: 0n })]))],
      ['a delegate set on another account of the user', 'unexpected_change', () => run(readAll([tokenAccount(OTHER, { amount: 4n })]), post([tokenAccount(OTHER, { amount: 4n, delegate: ATTACKER })]))],
      ['the wallet changing its owning program', 'wallet_changed', () => run(readAll(), post([{ address: USER, lamports: 1_006_117_840n, owner: addressFrom(801), dataLength: 0 }]))],
    ])('%s', (_name, code, go) => {
      expectRejected(go(), code);
    });

    it('catches a burn of an account that is not in the plan with the policy and, independently, with the missing pre-state', () => {
      const sneaky = decode([burn(21), close(21)]);
      expectRejected(verifyTransaction(sneaky, closeOptions(plan([]), { purpose: 'burn-close' })), 'plan_burn_not_planned');
      expectRejected(checkCloseDelta({ user: USER, tx: sneaky, settlement: settlement([]), pre: stateMap(wallet(USER, 1_000_000_000n)), post: stateMap(wallet(USER, 999_995_000n)) }), 'state_not_covered');
    });
  });
});

describe('packed batches', () => {
  const addresses = fc.uint8Array({ minLength: 32, maxLength: 32 }).map(base58Of32Bytes);
  const program = fc.constantFrom<Program>('token', 'token-2022');

  it('property: batches within the caps stay inside the planning size and pass the policy', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.record({ account: addresses, mint: addresses, program, decimals: fc.integer({ min: 0, max: 18 }), amount: fc.bigInt({ min: 1n, max: 18_446_744_073_709_551_615n }) }), { minLength: 1, maxLength: BATCH.maxClosesPerTransaction, selector: (i) => i.account }),
        fc.boolean(),
        (items, withBurn) => {
          const used = withBurn ? items.slice(0, BATCH.maxBurnClosePairsPerTransaction) : items;
          const instructions = [
            setComputeUnitLimit(400_000),
            setComputeUnitPrice(1000n),
            ...used.flatMap((i) => (withBurn ? [burnChecked({ account: i.account, mint: i.mint, authority: USER, amount: i.amount, decimals: i.decimals, program: i.program }), closeAccount({ account: i.account, destination: USER, owner: USER, program: i.program })] : [closeAccount({ account: i.account, destination: USER, owner: USER, program: i.program })])),
          ];
          const consented = clientTerms<ClosePlan>({
            user: USER,
            closes: used.map((i) => ({ account: i.account, program: i.program })),
            burns: withBurn ? used.map((i) => approved({ account: i.account, mint: i.mint, rawAmount: i.amount, decimals: i.decimals, program: i.program })) : [],
          });
          const assembled = assemble(instructions);
          expect(assembled.size).toBeLessThanOrEqual(BATCH.planningLimitBytes);
          expect(verifyTransaction(decodeTransaction(assembled.bytes), closeOptions(consented, { purpose: withBurn ? 'burn-close' : 'close', maxBytes: BATCH.planningLimitBytes }))).toEqual({ ok: true });
        },
      ),
    );
  });
});

describe('addresses', () => {
  it('the wrapped SOL mint and program ids are valid 32-byte addresses to the toolkit as well', () => {
    for (const id of [...Object.values(PROGRAM_IDS), WRAPPED_SOL_MINT, ADDRESS_LOOKUP_TABLE_PROGRAM]) expect(() => closeAccount({ account: id, destination: USER, owner: USER, program: 'token' })).not.toThrow();
  });
});

