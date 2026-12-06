// Roadmap R0.8: the relay guard accepts the real transactions and rejects every crafted case of R0.6, and a transaction whose
// signature is missing, tampered or not the user's. All through POST /api/send, with the real Helius client over a script.
import { describe, expect, it } from 'vitest';

import { API, BATCH } from '@core/constants';
import { assembleV0, closeAccount, burnChecked, fromBase64, setComputeUnitLimit, toBase64, type InstructionSpec } from '@core/solana';

import { chainAnswers, jsonOf, makeApi, request, SEND_SIGNATURE as SIGNATURE } from './support/api';
import { CLOSE_CASES, SWAP_CASES, swapKit, type CloseCase } from './support/crafted';
import { signerAddress, signWith } from './support/signing';
import { addressFrom, BLOCKHASH, USER } from './support/solana';
import { fixtureStep } from './support/upstream';

const SIGNER = signerAddress('one');
const OTHER = signerAddress('two');
const MINT = addressFrom(2000);

const chain = (tables: Record<string, string[]> = {}, tableOwner?: string) => chainAnswers({ tables, ...(tableOwner === undefined ? {} : { tableOwner }) });
const sends = (upstreamCalls: { body: string | undefined }[]) => upstreamCalls.filter((c) => (JSON.parse(c.body ?? '{}') as { method?: string }).method === 'sendTransaction');

const close = (user: string, n: number, over: Partial<Parameters<typeof closeAccount>[0]> = {}) => closeAccount({ account: addressFrom(n), destination: user, owner: user, program: 'token', ...over });
const burn = (user: string, n: number) => burnChecked({ account: addressFrom(n), mint: addressFrom(1000 + n), authority: user, amount: 5n, decimals: 6, program: 'token' });
const assemble = (feePayer: string, instructions: readonly InstructionSpec[]) => assembleV0({ feePayer, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });

const planBody = (user: string, closes: number[], burns: number[] = []) => ({
  closes: closes.map((n) => ({ account: addressFrom(n), program: 'token' })),
  burns: burns.map((n) => ({ account: addressFrom(n), mint: addressFrom(1000 + n), rawAmount: '5', decimals: 6, program: 'token' })),
  harvests: [],
  user,
});
const closeRequest = (user: string, bytes: Uint8Array, closes: number[], burns: number[] = []) => {
  const { user: _user, ...plan } = planBody(user, closes, burns);
  void _user;
  return { purpose: burns.length > 0 ? 'burn-close' : 'close', user, transaction: toBase64(bytes), plan };
};
const post = (body: unknown, ip = '203.0.113.7') => request('POST', '/api/send', body, { ip });
/** The status and our reason codes of an answer, read once. */
const outcome = async (response: Response) => {
  const body = await jsonOf(response);
  return { status: response.status, code: body.error?.code, reasons: (body.error?.reasons as string[] | undefined) ?? [], result: body.result };
};
const reasons = async (response: Response): Promise<string[]> => (await outcome(response)).reasons;

describe('the relay guard accepts what this app builds, and sends it', () => {
  it('a signed close batch and a signed burn+close batch', async () => {
    const api = makeApi({ helius: chain() });
    const closes = signWith('one', assemble(SIGNER, [setComputeUnitLimit(100_000), close(SIGNER, 1), close(SIGNER, 2)]).bytes);
    const ok = await outcome(await api.routes.send(post(closeRequest(SIGNER, closes, [1, 2]))));
    expect([ok.status, ok.result]).toEqual([200, { signature: SIGNATURE }]);
    const pair = signWith('one', assemble(SIGNER, [burn(SIGNER, 3), close(SIGNER, 3)]).bytes);
    expect((await api.routes.send(post(closeRequest(SIGNER, pair, [3], [3])))).status).toBe(200);
    const sent = sends(api.upstreamCalls);
    expect(sent).toHaveLength(2);
    const params = (JSON.parse(sent[0]?.body ?? '{}') as { params: [string, Record<string, unknown>] }).params;
    expect(params[0]).toBe(toBase64(closes));
    expect(params[1]).toMatchObject({ encoding: 'base64', skipPreflight: false, maxRetries: 0 });
  });

  it('the recorded Jupiter sale (version 0, with lookup tables read from the chain through our RPC)', async () => {
    const { body, parts, tables, sourceAccount, saleTerms } = swapKit;
    const remap = (i: InstructionSpec): InstructionSpec => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER ? { ...a, address: SIGNER } : a)) });
    const bytes = signWith('one', assembleV0({ feePayer: SIGNER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions: [setComputeUnitLimit(190_000), ...parts.instructions.map(remap)], lookupTables: tables }).bytes);
    const terms = saleTerms();
    const api = makeApi({ helius: chain(body.addressesByLookupTableAddress) });
    const sale = { inputAccount: sourceAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() };
    const got = await outcome(await api.routes.send(post({ purpose: 'swap', user: SIGNER, transaction: toBase64(bytes), sale })));
    expect([got.status, got.result]).toEqual([200, { signature: SIGNATURE }]);
    const read = api.upstreamCalls.map((c) => JSON.parse(c.body ?? '{}') as { method: string; params: unknown[] }).find((c) => c.method === 'getMultipleAccounts');
    expect([...(read?.params[0] as string[])].sort()).toEqual(Object.keys(body.addressesByLookupTableAddress).sort());
  });
});

describe('the signature', () => {
  const unsigned = assemble(SIGNER, [close(SIGNER, 1)]).bytes;
  const good = signWith('one', unsigned);
  const flip = (bytes: Uint8Array, at: number) => Uint8Array.from(bytes, (b, i) => (i === at ? b ^ 1 : b));
  it.each([
    ['absent (the signature slot is all zeros)', () => unsigned, 'signature_missing'],
    ['tampered (one bit of the signature)', () => flip(good, 10), 'signature_invalid'],
    ['over another message (one bit of the blockhash changed after signing)', () => flip(good, good.findIndex((_b, i) => i > 65 && good.subarray(i, i + 32).every((x) => x === 0))), 'signature_invalid'],
    ['made with another key', () => signWith('two', unsigned), 'signature_invalid'],
  ] as const)('%s is rejected and nothing is sent', async (_name, make, reason) => {
    const api = makeApi({ helius: chain() });
    const got = await outcome(await api.routes.send(post(closeRequest(SIGNER, make(), [1]))));
    expect([got.status, got.code, got.reasons]).toEqual([422, 'rejected', [reason]]);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });

  it('a user who is not the signer, and a transaction that needs two signatures, are rejected', async () => {
    const api = makeApi({ helius: chain() });
    const other = await api.routes.send(post(closeRequest(OTHER, good, [1])));
    expect(await reasons(other)).toEqual(['signer_not_user']);
    const two = fixtureStep('jupiter', 'order-with-taker').response.body as { transaction: string };
    const { sale } = { sale: { inputAccount: addressFrom(5), inputMint: { address: MINT, token2022: false, transferHookProgram: null, unknownExtension: false }, requestedAmount: '1', minimumReceived: '1' } };
    const got = await outcome(await api.routes.send(post({ purpose: 'swap', user: SIGNER, transaction: two.transaction, sale })));
    expect(got.status).toBe(422);
    expect(got.reasons).toHaveLength(1);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });
});

describe('every crafted case of R0.6 is rejected by the same policy, and nothing is sent', () => {
  const closeBody = (c: CloseCase) => {
    const plan = c.plan;
    const bytes = assemble(c.feePayer ?? USER, c.instructions).bytes;
    return {
      purpose: c.purpose ?? 'close',
      user: USER,
      transaction: toBase64(bytes),
      plan: {
        closes: plan.closes,
        burns: plan.burns.map((b) => ({ account: b.account, mint: b.mint, rawAmount: b.rawAmount.toString(), decimals: b.decimals, program: b.program })),
        harvests: plan.harvests ?? [],
      },
    };
  };
  // The policy tests give these transactions to a signer nobody holds a key for; here the signature check is replaced so the
  // policy is what is on trial. The signature checks above run the real one.
  const checkSignature = async () => null;

  it.each(CLOSE_CASES.filter(([, , c]) => c.maxBytes === undefined))('closes and burns: %s', async (_name, code, c) => {
    const api = makeApi({ helius: chain() }, { checkSignature });
    const got = await outcome(await api.routes.send(post(closeBody(c))));
    expect([got.status, got.reasons]).toEqual([422, expect.arrayContaining([code])]);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });

  it.each(SWAP_CASES)('a sale: %s', async (_name, code, mutate) => {
    const { body, parts, sourceAccount, saleTerms, assembleBuild, withLimit } = swapKit;
    const terms = saleTerms();
    const bytes = assembleBuild(withLimit(mutate(parts.instructions))).bytes;
    const api = makeApi({ helius: chain(body.addressesByLookupTableAddress) }, { checkSignature });
    const sale = { inputAccount: sourceAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() };
    const got = await outcome(await api.routes.send(post({ purpose: 'swap', user: USER, transaction: toBase64(bytes), sale })));
    expect([got.status, got.reasons]).toEqual([422, expect.arrayContaining([code])]);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });
});

describe('size, tables, pacing', () => {
  it('a transaction over 1,232 bytes is rejected before it is decoded; more than the base64 cap, or not base64, never gets that far', async () => {
    const api = makeApi({ helius: chain() });
    const over = toBase64(new Uint8Array(BATCH.maxTransactionBytes + 1).fill(7));
    expect(over.length).toBeLessThanOrEqual(API.maxTransactionBase64Chars);
    const got = await outcome(await api.routes.send(post(closeRequest(SIGNER, new Uint8Array(BATCH.maxTransactionBytes + 1).fill(7), [1]))));
    expect([got.status, got.reasons]).toEqual([422, ['transaction_too_large']]);
    for (const transaction of ['A'.repeat(API.maxTransactionBase64Chars + 4), 'not base64 !!', '']) {
      const { plan } = closeRequest(SIGNER, new Uint8Array(10), [1]);
      expect((await api.routes.send(post({ purpose: 'close', user: SIGNER, transaction, plan }))).status, transaction.slice(0, 12)).toBe(400);
    }
    expect(api.upstreamCalls).toHaveLength(0);
  });

  it('bytes that are not a transaction are undecodable', async () => {
    const api = makeApi({ helius: chain() });
    const response = await api.routes.send(post(closeRequest(SIGNER, new Uint8Array(80).fill(3), [1])));
    expect(await reasons(response)).toEqual(['undecodable']);
  });

  it('a lookup table that the chain does not hold as a table rejects the transaction; the caller\'s own list is never an input', async () => {
    const { body, parts, sourceAccount, saleTerms, assembleBuild, withLimit } = swapKit;
    const bytes = assembleBuild(withLimit(parts.instructions)).bytes;
    const terms = saleTerms();
    const sale = { inputAccount: sourceAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() };
    const wrongOwner = makeApi({ helius: chain(body.addressesByLookupTableAddress, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') }, { checkSignature: async () => null });
    expect(await reasons(await wrongOwner.routes.send(post({ purpose: 'swap', user: USER, transaction: toBase64(bytes), sale })))).toEqual(['lookup_table_unreadable']);
    const missing = makeApi({ helius: chain({}) }, { checkSignature: async () => null });
    expect(await reasons(await missing.routes.send(post({ purpose: 'swap', user: USER, transaction: toBase64(bytes), sale })))).toEqual(['lookup_table_unreadable']);
    const smuggled = await makeApi({ helius: chain(body.addressesByLookupTableAddress) }, { checkSignature: async () => null }).routes.send(post({ purpose: 'swap', user: USER, transaction: toBase64(bytes), sale, tables: { [addressFrom(1)]: [addressFrom(2)] } }));
    expect(smuggled.status).toBe(400);
  });

  it('sends go out one a second, and one client gets six a minute', async () => {
    const api = makeApi({ helius: chain() });
    const bytes = signWith('one', assemble(SIGNER, [close(SIGNER, 1)]).bytes);
    for (let i = 0; i < 2; i += 1) expect((await api.routes.send(post(closeRequest(SIGNER, bytes, [1])))).status).toBe(200);
    expect(api.t.sleeps).toContain(1_000); // the second send waited for the provider's one-a-second limit
    const limited = makeApi({ helius: chain() });
    for (let i = 0; i < API.perMinute.send; i += 1) await limited.routes.send(post(closeRequest(SIGNER, bytes, [1])));
    const seventh = await limited.routes.send(post(closeRequest(SIGNER, bytes, [1])));
    expect([seventh.status, (await jsonOf(seventh)).error?.code]).toEqual([429, 'rate_limited']);
  });

  it('the answer to a rejection names our own reason codes and nothing the caller sent', async () => {
    const api = makeApi({ helius: chain() });
    const bytes = signWith('one', assemble(SIGNER, [close(SIGNER, 1, { destination: OTHER })]).bytes);
    const response = await api.routes.send(post(closeRequest(SIGNER, bytes, [1])));
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'rejected', message: 'This transaction is not one this app relays.', reasons: ['close_destination_not_user'] } });
    for (const secret of [SIGNER, OTHER, toBase64(bytes)]) expect(text).not.toContain(secret);
    expect(api.logText()).not.toContain(SIGNER);
    expect(api.logText()).not.toContain(toBase64(bytes));
    expect(fromBase64(toBase64(bytes)).length).toBe(bytes.length);
  });
});
