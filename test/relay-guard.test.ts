// Roadmap R0.8: the relay guard accepts the real transactions and rejects every crafted case of R0.6, and a transaction whose
// signature is missing, tampered or not the user's. All through POST /api/send, with the real Helius client over a script.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { API, BATCH } from '@core/constants';
import { assembleV0, closeAccount, burnChecked, fromBase64, setComputeUnitLimit, toBase64, type InstructionSpec } from '@core/solana';

import { chainAnswers, jsonOf, makeApi, request, SEND_SIGNATURE as SIGNATURE } from './support/api';
import { CLOSE_CASES, DIRECT_SWAP_CASES, directKit, SWAP_CASES, swapKit, type CloseCase } from './support/crafted';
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
/** The bytes as they were before the wallet signed: the signature slot empty again. */
const unsign = (bytes: Uint8Array): Uint8Array => (bytes[0] === 1 && bytes.length > 65 ? Uint8Array.from(bytes).fill(0, 1, 65) : bytes);
const closeRequest = (user: string, bytes: Uint8Array, closes: number[], burns: number[] = [], prepared: Uint8Array = unsign(bytes)) => {
  const { user: _user, ...plan } = planBody(user, closes, burns);
  void _user;
  return { purpose: burns.length > 0 ? 'burn-close' : 'close', user, transaction: toBase64(bytes), prepared: toBase64(prepared), plan };
};
const post = (body: unknown, ip = '203.0.113.7') => request('POST', '/api/send', body, { ip });
/** The recorded Jupiter sale for SIGNER (the recorded taker replaced by it), optionally mutated, signed with RFC 8032 vector one. */
const remapUser = (list: readonly InstructionSpec[]): InstructionSpec[] => list.map((i) => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER ? { ...a, address: SIGNER } : a)) }));
function signedSale(mutate: (list: readonly InstructionSpec[]) => InstructionSpec[] = (l) => [...l], kit: typeof swapKit = swapKit) {
  const { body, parts, tables, sourceAccount, saleTerms } = kit;
  const unsigned = assembleV0({ feePayer: SIGNER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions: remapUser([setComputeUnitLimit(190_000), ...mutate(parts.instructions)]), lookupTables: tables }).bytes;
  const terms = saleTerms();
  const sale = { inputAccount: sourceAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() };
  // A mutation that makes another account a required signer cannot be signed by one key: the signature step stops it.
  const signable = unsigned[0] === 1;
  return { signable, tables: body.addressesByLookupTableAddress, request: { purpose: 'swap', user: SIGNER, transaction: toBase64(signable ? signWith('one', unsigned) : unsigned), prepared: toBase64(unsigned), sale } };
}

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
    const { tables, request: sale } = signedSale();
    const api = makeApi({ helius: chain(tables) });
    const got = await outcome(await api.routes.send(post(sale)));
    expect([got.status, got.result]).toEqual([200, { signature: SIGNATURE }]);
    const read = api.upstreamCalls.map((c) => JSON.parse(c.body ?? '{}') as { method: string; params: unknown[] }).find((c) => c.method === 'getMultipleAccounts');
    expect([...(read?.params[0] as string[])].sort()).toEqual(Object.keys(tables).sort());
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
    const got = await outcome(await api.routes.send(post({ purpose: 'swap', user: SIGNER, transaction: two.transaction, prepared: two.transaction, sale })));
    expect(got.status).toBe(422);
    expect(got.reasons).toHaveLength(1);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });
});

describe('every crafted case of R0.6 is rejected by the production relay: real signature check, no bypass', () => {
  // The cases are signed with RFC 8032 vector one (the recorded user is replaced by it), so each one reaches the policy through
  // the real check. A transaction that cannot be signed that way (two required signers, a fee payer that is someone else) is
  // stopped by the signature step before the policy; the policy's own code for those two is asserted in test/solana.test.ts,
  // through the internal path that only tests may use.
  const closeBody = (c: CloseCase) => {
    const feePayer = c.feePayer ?? SIGNER;
    const unsigned = assemble(feePayer, remapUser(c.instructions)).bytes;
    const signable = unsigned[0] === 1 && feePayer === SIGNER;
    return {
      signable,
      body: {
        purpose: c.purpose ?? 'close',
        user: SIGNER,
        transaction: toBase64(signable ? signWith('one', unsigned) : unsigned),
        prepared: toBase64(unsigned),
        plan: {
          closes: c.plan.closes,
          burns: c.plan.burns.map((b) => ({ account: b.account, mint: b.mint, rawAmount: b.rawAmount.toString(), decimals: b.decimals, program: b.program })),
          harvests: c.plan.harvests ?? [],
        },
      },
    };
  };

  it.each(CLOSE_CASES.filter(([, , c]) => c.maxBytes === undefined))('closes and burns: %s', async (_name, code, c) => {
    const api = makeApi({ helius: chain() });
    const { signable, body } = closeBody(c);
    const got = await outcome(await api.routes.send(post(body)));
    expect([got.status, got.code]).toEqual([422, 'rejected']);
    if (signable) expect(got.reasons).toEqual(expect.arrayContaining([code]));
    else expect(got.reasons).toEqual([expect.stringMatching(/^(signer_count|signer_not_user)$/) as unknown as string]);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });

  it('the recorded route_v2 sale is accepted: the relay checks it by the same policy as the shared form', async () => {
    const { tables, request: sale } = signedSale((l) => [...l], directKit);
    const api = makeApi({ helius: chain(tables) });
    expect((await outcome(await api.routes.send(post(sale)))).status).toBe(200);
    expect(sends(api.upstreamCalls)).toHaveLength(1);
  });

  it.each(DIRECT_SWAP_CASES)('a route_v2 sale: %s', async (_name, code, mutate) => {
    const { signable, tables, request: sale } = signedSale(mutate, directKit);
    const api = makeApi({ helius: chain(tables) });
    const got = await outcome(await api.routes.send(post(sale)));
    expect(got.status).toBe(422);
    expect(got.reasons).toEqual(signable ? expect.arrayContaining([code]) : ['signer_count']);
    expect(sends(api.upstreamCalls)).toHaveLength(0);
  });

  it.each(SWAP_CASES)('a sale: %s', async (_name, code, mutate) => {
    const { signable, tables, request: sale } = signedSale(mutate);
    const api = makeApi({ helius: chain(tables) });
    const got = await outcome(await api.routes.send(post(sale)));
    expect(got.status).toBe(422);
    expect(got.reasons).toEqual(signable ? expect.arrayContaining([code]) : ['signer_count']);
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
      expect((await api.routes.send(post({ purpose: 'close', user: SIGNER, transaction, prepared: transaction, plan }))).status, transaction.slice(0, 12)).toBe(400);
    }
    expect(api.upstreamCalls).toHaveLength(0);
  });

  it('bytes that are not a transaction are undecodable', async () => {
    const api = makeApi({ helius: chain() });
    const response = await api.routes.send(post(closeRequest(SIGNER, new Uint8Array(80).fill(3), [1])));
    expect(await reasons(response)).toEqual(['undecodable']);
  });

  it('a lookup table that the chain does not hold as a table rejects the transaction; the caller\'s own list is never an input', async () => {
    const { tables, request } = signedSale();
    const wrongOwner = makeApi({ helius: chain(tables, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') });
    expect(await reasons(await wrongOwner.routes.send(post(request)))).toEqual(['lookup_table_unreadable']);
    const missing = makeApi({ helius: chain({}) });
    expect(await reasons(await missing.routes.send(post(request)))).toEqual(['lookup_table_unreadable']);
    const smuggled = await makeApi({ helius: chain(tables) }).routes.send(post({ ...request, tables: { [addressFrom(1)]: [addressFrom(2)] } }));
    expect(smuggled.status).toBe(400);
  });

  it('sends go out one a second, and one client gets as many a minute as that pace allows', async () => {
    const api = makeApi({ helius: chain() });
    const bytes = signWith('one', assemble(SIGNER, [close(SIGNER, 1)]).bytes);
    for (let i = 0; i < 2; i += 1) expect((await api.routes.send(post(closeRequest(SIGNER, bytes, [1])))).status).toBe(200);
    expect(api.t.sleeps).toContain(1_000); // the second send waited for the provider's one-a-second limit
    const limited = makeApi({ helius: chain() });
    // Requests the guard refuses still count, and make no wait that would refill the allowance.
    for (let i = 0; i < API.perMinute.send; i += 1) expect((await limited.routes.send(post(closeRequest(SIGNER, bytes, [2])))).status).toBe(422);
    const over = await limited.routes.send(post(closeRequest(SIGNER, bytes, [1])));
    expect([over.status, (await jsonOf(over)).error?.code]).toEqual([429, 'rate_limited']);
    expect(API.perMinute.send).toBe(60);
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

describe('what is sent is what was verified', () => {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  /** The same bytes as text that is not the canonical encoding: the padding bits of the last character are not zero. */
  function nonCanonical(text: string): string | null {
    const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    if (pad === 0) return null;
    const at = text.length - pad - 1;
    return `${text.slice(0, at)}${ALPHABET[ALPHABET.indexOf(text[at] ?? 'A') ^ 1]}${text.slice(at + 1)}`;
  }
  /** A signed close of n accounts whose base64 has padding (the length in bytes is not a multiple of three). */
  function padded() {
    for (const limit of [false, true]) {
      for (let n = 1; n < 6; n += 1) {
        const closes = Array.from({ length: n }, (_, i) => i + 1);
        const bytes = signWith('one', assemble(SIGNER, [...(limit ? [setComputeUnitLimit(100_000)] : []), ...closes.map((i) => close(SIGNER, i))]).bytes);
        if (bytes.length % 3 !== 0) return { bytes, closes };
      }
    }
    throw new Error('no padded variant');
  }

  it('the relay sends the canonical encoding of the verified bytes, not the client\'s string', async () => {
    const { bytes, closes } = padded();
    const canonical = toBase64(bytes);
    const text = nonCanonical(canonical);
    expect(text).not.toBeNull();
    expect(text).not.toBe(canonical);
    expect(fromBase64(text ?? '')).toEqual(bytes); // the lenient decoder reads both as the same bytes
    const api = makeApi({ helius: chain() });
    const got = await outcome(await api.routes.send(post({ ...closeRequest(SIGNER, bytes, closes), transaction: text })));
    expect([got.status, got.result]).toEqual([200, { signature: SIGNATURE }]);
    const sent = sends(api.upstreamCalls).map((c) => (JSON.parse(c.body ?? '{}') as { params: [string] }).params[0]);
    expect(sent).toEqual([canonical]);
    expect(sent[0]).not.toBe(text);
  });

  it('a transaction text that is not a whole number of base64 quanta is refused, not repaired', async () => {
    const { bytes, closes } = padded();
    const canonical = toBase64(bytes);
    const api = makeApi({ helius: chain() });
    for (const transaction of [canonical.replace(/=+$/, ''), `${canonical}A`, canonical.slice(0, -1)]) {
      expect((await api.routes.send(post({ ...closeRequest(SIGNER, bytes, closes), transaction }))).status, transaction.slice(-6)).toBe(400);
    }
    expect(api.upstreamCalls).toHaveLength(0);
  });

  it('a signature that is not valid over the message is rejected by the real check, for a close and for a sale', async () => {
    const api = makeApi({ helius: chain() });
    const bad = Uint8Array.from(signWith('one', assemble(SIGNER, [close(SIGNER, 1)]).bytes), (b, i) => (i === 20 ? b ^ 0x80 : b));
    expect(await reasons(await api.routes.send(post(closeRequest(SIGNER, bad, [1]))))).toEqual(['signature_invalid']);
    const sale = signedSale();
    const unsigned = fromBase64(sale.request.transaction);
    unsigned[5] = (unsigned[5] ?? 0) ^ 1;
    const swap = makeApi({ helius: chain(sale.tables) });
    expect(await reasons(await swap.routes.send(post({ ...sale.request, transaction: toBase64(unsigned) })))).toEqual(['signature_invalid']);
    expect([api, swap].flatMap((a) => sends(a.upstreamCalls))).toHaveLength(0);
  });

  it('the production relay has no way to skip the signature check: no seam in its dependencies or its wiring', () => {
    for (const file of ['src/server/relay-guard.ts', 'src/server/api/routes.ts', 'src/server/api/server-routes.ts']) {
      expect(readFileSync(join(__dirname, '..', file), 'utf8'), file).not.toMatch(/checkSignature|skipSignature|bypass/i);
    }
  });
});
