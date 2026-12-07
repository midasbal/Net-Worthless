// R1.6: what a wallet may change before signing, in the client's comparison and in the relay (they run the same code).
// The assertion bytes below are real: Lighthouse instructions of public mainnet transactions (2026-12-07), appended after the
// wallet owner's own instructions. The chain does not record which wallet added them.
//   5HbVqCRRfgmL38iJg5wxHVFXPb9jR91o847hSXoTKNEURjtS41VqR7CMzkBmWirALJu6fbkfezsZaJkvWfinv4bh (instructions 10 and 11)
//   DMLhcAGno5g7g4XdKGyWiFrqJAViAHdekyP7bzuVBwSo8AgYiHbmJe3t5ZxWprQLx9m9Lqg3CJf2RimcMbSkYtK (instruction 4)
import { describe, expect, it } from 'vitest';

import { raisedUnitLimit } from '@core/batch-planner';
import { computeBudgetInstructions } from '@core/close-transaction';
import { BATCH, LIGHTHOUSE, PRIORITY_FEE_CAP_LAMPORTS } from '@core/constants';
import { assembleV0, checkSignedAgainstPrepared, closeAccount, decodeTransaction, setComputeUnitLimit, setComputeUnitPrice, toBase64, type InstructionSpec, type Verdict } from '@core/solana';

import { chainAnswers, jsonOf, makeApi, request } from './support/api';
import { CLOSE_CASES, swapKit } from './support/crafted';
import { signerAddress, signWith } from './support/signing';
import { addressFrom, BLOCKHASH, USER } from './support/solana';

const SIGNER = signerAddress('one');
const hex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
/** The payer is still a System account with no data. */
const PAYER_GUARD = hex('06040203000001000000000000000000');
/** The same, and its balance is at least 5,680,572 lamports. */
const PAYER_BALANCE_GUARD = hex('06040300bcad5600000000000403000001000000000000000000');
/** A token account: amount at least 1,550,000, no delegate, nothing delegated, owner as derived. */
const TOKEN_GUARD = hex('0a040402b0a6170000000000040300000600000000000000000508');

const guard = (data: Uint8Array, account: string = SIGNER, role: InstructionSpec['accounts'][number]['role'] = 'readonly'): InstructionSpec => ({ programId: LIGHTHOUSE.programId, accounts: [{ address: account, role }], data });
const close = (n: number, user = SIGNER) => closeAccount({ account: addressFrom(n), destination: user, owner: user, program: 'token' });

const UNITS = 20_000;
const OURS: readonly InstructionSpec[] = [...computeBudgetInstructions(UNITS, 10_000n), close(1), close(2)];
const assemble = (instructions: readonly InstructionSpec[], blockhash = BLOCKHASH, feePayer = SIGNER) => assembleV0({ feePayer, blockhash, lastValidBlockHeight: 1n, instructions }).bytes;
const prepared = assemble(OURS);
const withLimit = (units: number, list: readonly InstructionSpec[] = OURS) => [setComputeUnitLimit(units), ...list.slice(1)];
const guarded = [...withLimit(34_380), guard(PAYER_GUARD), guard(PAYER_BALANCE_GUARD), guard(TOKEN_GUARD, addressFrom(1))];

const verdict = (signed: Uint8Array, ours = prepared): Verdict => checkSignedAgainstPrepared(decodeTransaction(ours), decodeTransaction(signed), 'close');
const codes = (v: Verdict) => (v.ok ? [] : [...new Set(v.violations.map((x) => x.code))]);

const [limit, price, loaded, first, second] = OURS as [InstructionSpec, InstructionSpec, InstructionSpec, InstructionSpec, InstructionSpec];

const CHANGES: readonly (readonly [string, string, Uint8Array])[] = [
  ['the data of an instruction changed', 'signed_instruction_differs', assemble([limit, price, loaded, first, { ...second, data: Uint8Array.of(9, 0) }])],
  ['an instruction removed', 'signed_instruction_differs', assemble([limit, price, loaded, first])],
  ['instructions reordered', 'signed_instruction_differs', assemble([limit, price, loaded, second, first])],
  ['an account swapped', 'signed_instruction_differs', assemble([limit, price, loaded, first, close(3)])],
  ['the rent sent elsewhere', 'signed_instruction_differs', assemble([limit, price, loaded, first, closeAccount({ account: addressFrom(2), destination: addressFrom(7), owner: SIGNER, program: 'token' })])],
  ['a price whose fee is above the cap', 'priority_fee_exceeds_cap', assemble([limit, setComputeUnitPrice(3_000_000n), loaded, first, second])],
  ['the price instruction removed', 'signed_instruction_differs', assemble([limit, loaded, first, second])],
  ['the loaded-data limit changed', 'signed_instruction_differs', assemble([limit, price, { ...loaded, data: Uint8Array.of(4, 0, 0, 0, 4) }, first, second])],
  ['the limit lowered', 'compute_limit_lowered', assemble(withLimit(UNITS - 1))],
  ['the limit above the network maximum', 'compute_limit_too_high', assemble(withLimit(BATCH.maxSwapComputeUnits + 1))],
  ['a Lighthouse MemoryWrite', 'wallet_addition_not_allowed', assemble([...OURS, guard(hex('00ff00000100'))])],
  ['a Lighthouse MemoryClose', 'wallet_addition_not_allowed', assemble([...OURS, guard(hex('01ff00'))])],
  ['the assertion that calls another program (16)', 'wallet_addition_not_allowed', assemble([...OURS, guard(Uint8Array.of(16, 0))])],
  ['a Lighthouse number that does not exist', 'wallet_addition_not_allowed', assemble([...OURS, guard(Uint8Array.of(18, 0))])],
  ['an instruction of another program added', 'wallet_addition_not_allowed', assemble([...OURS, { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', accounts: [], data: Uint8Array.of(1) }])],
  ['a second close added', 'wallet_addition_not_allowed', assemble([...OURS, close(3)])],
  ['ours reordered around an assertion', 'signed_instruction_differs', assemble([limit, price, loaded, second, guard(PAYER_GUARD), first])],
  ['a MemoryWrite before our instructions', 'wallet_addition_not_allowed', assemble([guard(hex('00ff00000100')), ...OURS])],
  ['another program between our instructions', 'signed_instruction_differs', assemble([limit, price, loaded, first, { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', accounts: [], data: Uint8Array.of(1) }, second])],
  ['an assertion that makes another account writable', 'wallet_addition_not_allowed', assemble([...OURS, guard(TOKEN_GUARD, addressFrom(9), 'writable')])],
];

describe('the comparison', () => {
  it('accepts the identical transaction, and one with a raised limit and real read-only assertions appended', () => {
    expect(verdict(prepared)).toEqual({ ok: true });
    expect(verdict(assemble(guarded))).toEqual({ ok: true });
    expect(verdict(assemble([...withLimit(BATCH.maxSwapComputeUnits, [...computeBudgetInstructions(UNITS, 1n), close(1), close(2)]), guard(PAYER_GUARD)]), assemble([...computeBudgetInstructions(UNITS, 1n), close(1), close(2)]))).toEqual({ ok: true }); // up to the network maximum
    expect(verdict(assemble([...OURS, guard(TOKEN_GUARD, addressFrom(9))]))).toEqual({ ok: true }); // a new account, read only
  });

  it('accepts assertions before and between our instructions, as long as ours keep their order', () => {
    expect(verdict(assemble([guard(PAYER_GUARD), ...OURS]))).toEqual({ ok: true });
    expect(verdict(assemble([guard(PAYER_BALANCE_GUARD), limit, price, guard(PAYER_GUARD), loaded, first, guard(TOKEN_GUARD, addressFrom(2)), second, guard(PAYER_GUARD)]))).toEqual({ ok: true });
  });

  it('accepts a replaced blockhash, and another price whose fee stays within the cap, up or down', () => {
    expect(verdict(assemble(OURS, '2'.repeat(32)))).toEqual({ ok: true });
    // 20,000 units: 2,500,000 micro-lamports a unit is exactly the 50,000-lamport cap.
    for (const asked of [0n, 10_001n, 2_500_000n]) expect(verdict(assemble([limit, setComputeUnitPrice(asked), loaded, first, second])), String(asked)).toEqual({ ok: true });
    expect(codes(verdict(assemble([limit, setComputeUnitPrice(2_500_001n), loaded, first, second])))).toEqual(['priority_fee_exceeds_cap']);
  });

  it.each(CHANGES)('refuses %s', (_name, code, signed) => {
    expect(codes(verdict(signed))).toContain(code);
  });

  it('refuses another fee payer, and an assertion that needs another signature', () => {
    expect(codes(verdict(assemble(OURS, BLOCKHASH, addressFrom(8))))).toContain('signed_header_differs');
    expect(codes(verdict(assemble([...OURS, guard(PAYER_GUARD, addressFrom(8), 'readonly-signer')])))).toEqual(expect.arrayContaining(['signed_header_differs', 'wallet_addition_not_allowed']));
  });

  it('refuses a sale whose lookup tables are not the prepared ones', () => {
    const list = [...swapKit.parts.instructions];
    const build = (tables: typeof swapKit.tables) => assembleV0({ feePayer: USER, blockhash: swapKit.parts.blockhash, lastValidBlockHeight: 1n, instructions: list, lookupTables: tables }).bytes;
    const ours = decodeTransaction(build(swapKit.tables), swapKit.tables);
    expect(checkSignedAgainstPrepared(ours, ours, 'swap')).toEqual({ ok: true });
    const none = assembleV0({ feePayer: USER, blockhash: swapKit.parts.blockhash, lastValidBlockHeight: 1n, instructions: list.slice(0, 2) }).bytes;
    expect(codes(checkSignedAgainstPrepared(ours, decodeTransaction(none), 'swap'))).toContain('signed_header_differs');
  });
});

describe('the fee cap after a raise', () => {
  const cap = PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn;
  // The planner's highest price for 20,000 units: the fee at the raised limit of 34,380 is just within the cap.
  const top = (BigInt(cap) * 1_000_000n) / BigInt(raisedUnitLimit(UNITS));
  const ours = [...computeBudgetInstructions(UNITS, top), close(1)];
  const raised = (units: number) => verdict(assemble(withLimit(units, ours)), assemble(ours));

  it('stays within the cap up to the raise the planner left room for, and is refused beyond it', () => {
    expect(raised(raisedUnitLimit(UNITS))).toEqual({ ok: true });
    expect(codes(raised(raisedUnitLimit(UNITS) + 100))).toEqual(['priority_fee_exceeds_cap']);
  });
});

describe('the relay runs the same comparison', () => {
  const send = async (prepared_: Uint8Array, signed: Uint8Array, closes: number[] = [1, 2]) => {
    const api = makeApi({ helius: chainAnswers() });
    const body = { purpose: 'close', user: SIGNER, prepared: toBase64(prepared_), transaction: toBase64(signWith('one', signed)), plan: { closes: closes.map((n) => ({ account: addressFrom(n), program: 'token' })), burns: [] } };
    const response = await api.routes.send(request('POST', '/api/send', body, { ip: '203.0.113.20' }));
    return { status: response.status, reasons: (await jsonOf(response)).error?.reasons as string[] | undefined, sent: api.upstreamCalls.filter((c) => (c.body ?? '').includes('"sendTransaction"')) };
  };

  it('sends a guarded transaction with a new blockhash and price, exactly the signed bytes', async () => {
    const [raisedLimit, , ...rest] = guarded as [InstructionSpec, InstructionSpec, ...InstructionSpec[]];
    const signed = assemble([guard(PAYER_GUARD), raisedLimit, setComputeUnitPrice(20_000n), ...rest], '2'.repeat(32));
    const got = await send(prepared, signed);
    expect([got.status, got.sent.length]).toEqual([200, 1]);
    expect(got.sent[0]?.body).toContain(toBase64(signWith('one', signed)));
  });

  it.each(CHANGES)('never sends one with %s', async (_name, code, signed) => {
    const got = await send(prepared, signed);
    expect([got.status, got.sent.length]).toEqual([422, 0]);
    expect(got.reasons).toContain(code);
  });

  it('refuses a prepared transaction that already carries an assertion: the policy judges it first', async () => {
    const withGuard = assemble([...OURS, guard(PAYER_GUARD)]);
    expect(await send(withGuard, withGuard)).toMatchObject({ status: 422, reasons: ['program_not_allowed'] });
  });

  it('refuses every crafted case of R0.6 offered as a change to an honest transaction', async () => {
    for (const [name, , c] of CLOSE_CASES) {
      const swapped = c.instructions.map((i) => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER ? { ...a, address: SIGNER } : a)) }));
      const bytes = assemble(swapped, BLOCKHASH, c.feePayer ?? SIGNER);
      if (bytes[0] !== 1) continue; // two signers cannot be signed with one key: refused by the signature step (relay-guard tests)
      const got = await send(prepared, bytes);
      // 400: the oversize one is already over the request's text cap.
      expect([name, [400, 422].includes(got.status), got.sent.length]).toEqual([name, true, 0]);
    }
  });
});
