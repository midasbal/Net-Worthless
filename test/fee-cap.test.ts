// The priority-fee cap on the checking side (THREAT_MODEL SV-3, R1.4 carry-over): a built or signed transaction cannot be lowered,
// so the policy, verifyClosePlan, verifySale and the relay guard refuse one above the cap, to the lamport. Only the planner lowers
// an estimate, before a transaction exists (test/batch-planner.test.ts).
import { describe, expect, it } from 'vitest';

import { PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS } from '@core/constants';
import { assembleV0, clientTerms, closeAccount, decodeTransaction, setComputeUnitLimit, setComputeUnitPrice, toBase64, verifyClosePlan, verifySale, type InstructionSpec, type Verdict } from '@core/solana';
import { verifyTransaction } from '@core/solana/internal';

import { chainAnswers, jsonOf, makeApi, request } from './support/api';
import { swapKit } from './support/crafted';
import { signerAddress, signWith } from './support/signing';
import { addressFrom, BLOCKHASH, stateMap, tokenAccount, USER, wallet } from './support/solana';

const SIGNER = signerAddress('one');
const UNITS = 100_000;
/** The highest price whose fee on 100,000 units is exactly the cap; one more micro-lamport per unit rounds up to cap + 1. */
const atCap = (capLamports: number) => BigInt(capLamports) * 10n;
const budget = (price: bigint) => [setComputeUnitLimit(UNITS), setComputeUnitPrice(price)];
const codes = (v: Verdict) => (v.ok ? [] : v.violations.map((x) => x.code));

const closeOf = (user: string) => closeAccount({ account: addressFrom(10), destination: user, owner: user, program: 'token' });
const closeBytes = (user: string, price: bigint) => assembleV0({ feePayer: user, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: [...budget(price), closeOf(user)] }).bytes;
const closePlan = (user: string) => clientTerms({ user, closes: [{ account: addressFrom(10), program: 'token' as const }], burns: [] });

const forSigner = (list: readonly InstructionSpec[]) => list.map((i) => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER ? { ...a, address: SIGNER } : a)) }));
const saleBytes = (user: string, price: bigint) => {
  const list = [...budget(price), ...swapKit.parts.instructions.filter((i) => i.programId !== PROGRAM_IDS.computeBudget)];
  return assembleV0({ feePayer: user, blockhash: swapKit.parts.blockhash, lastValidBlockHeight: swapKit.parts.lastValidBlockHeight, instructions: user === USER ? list : forSigner(list), lookupTables: swapKit.tables }).bytes;
};

describe('the cap itself', () => {
  it.each([
    ['close', PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn],
    ['swap', PRIORITY_FEE_CAP_LAMPORTS.swap],
  ] as const)('the policy takes a %s at the cap and refuses one lamport above', (purpose, cap) => {
    const check = (price: bigint) =>
      purpose === 'close'
        ? verifyTransaction(decodeTransaction(closeBytes(USER, price)), { user: USER, purpose, plan: closePlan(USER) })
        : verifyTransaction(decodeTransaction(saleBytes(USER, price), swapKit.tables), { user: USER, purpose, sale: swapKit.saleTerms() });
    expect(check(atCap(cap))).toEqual({ ok: true });
    expect(codes(check(atCap(cap) + 1n))).toEqual(['priority_fee_exceeds_cap']);
  });

  it('verifyClosePlan refuses it before looking at balances, even when the simulation paid it', () => {
    const run = (price: bigint) => {
      const fee = 5_000n + (price * BigInt(UNITS) + 999_999n) / 1_000_000n;
      const pre = stateMap(wallet(USER, 1_000_000_000n), tokenAccount(addressFrom(10)));
      const post = stateMap(wallet(USER, 1_000_000_000n + 2_039_280n - fee), [addressFrom(10), null]);
      return verifyClosePlan(decodeTransaction(closeBytes(USER, price)), 'close', closePlan(USER), pre, post);
    };
    expect(run(atCap(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn))).toEqual({ ok: true });
    expect(codes(run(atCap(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn) + 1n))).toEqual(['priority_fee_exceeds_cap']);
  });

  it('verifySale refuses it', () => {
    const verdict = verifySale(decodeTransaction(saleBytes(USER, atCap(PRIORITY_FEE_CAP_LAMPORTS.swap) + 1n), swapKit.tables), swapKit.saleTerms(), new Map(), new Map());
    expect(codes(verdict)).toEqual(['priority_fee_exceeds_cap']);
  });
});

describe('the relay guard', () => {
  const send = async (body: unknown) => {
    const api = makeApi({ helius: chainAnswers({ tables: swapKit.body.addressesByLookupTableAddress }) });
    const response = await api.routes.send(request('POST', '/api/send', body, { ip: '203.0.113.9' }));
    const sent = api.upstreamCalls.filter((c) => (c.body ?? '').includes('"sendTransaction"')).length;
    return { status: response.status, reasons: (await jsonOf(response)).error?.reasons, sent };
  };
  const signed = (bytes: Uint8Array) => ({ transaction: toBase64(signWith('one', bytes)), prepared: toBase64(bytes) });
  const closeBody = (price: bigint) => ({ purpose: 'close', user: SIGNER, ...signed(closeBytes(SIGNER, price)), plan: { closes: [{ account: addressFrom(10), program: 'token' }], burns: [] } });
  const saleBody = (price: bigint) => {
    const terms = swapKit.saleTerms();
    return { purpose: 'swap', user: SIGNER, ...signed(saleBytes(SIGNER, price)), sale: { inputAccount: terms.inputAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() } };
  };

  it.each([
    ['close', closeBody, PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn],
    ['sale', saleBody, PRIORITY_FEE_CAP_LAMPORTS.swap],
  ] as const)('sends a signed %s at the cap and never one above it', async (_name, body, cap) => {
    expect(await send(body(atCap(cap)))).toMatchObject({ status: 200, sent: 1 });
    expect(await send(body(atCap(cap) + 1n))).toEqual({ status: 422, reasons: ['priority_fee_exceeds_cap'], sent: 0 });
  });
});
