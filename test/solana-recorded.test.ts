// R0.6 against the recorded live run (fixtures captured by test/live/r06.live.test.ts): the parity gate, a fresh sale
// verified end to end, and what the independent RPC did when asked from a browser.
// The one direct import of a Solana library below is a test oracle for our own address validator.
/* eslint-disable no-restricted-imports */
import { createHash } from 'node:crypto';

import { isAddress as kitIsAddress } from '@solana/kit';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { isAddress } from '@core/address';
import { PROGRAM_IDS } from '@core/constants';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  assembleV0,
  base58Of32Bytes,
  clientTerms,
  closedAccountsOf,
  decodeTransaction,
  fromBase64,
  LookupTableError,
  lookupTablesFromAccounts,
  minimumReceivedFor,
  partsFromJupiterBuild,
  type SaleTerms,
  setComputeUnitLimit,
  verifySale,
  writableAccountsOf,
} from '@core/solana';

import { verifyTransaction } from '@core/solana/internal';

import { loadFixture } from './support/fixtures';
import { BLOCKHASH, encodeLookupTableAccount, paritySelection, recordedAccounts, rpcStates, type RpcAccount, USER } from './support/solana';

interface SimBody {
  result: { value: { err: unknown; unitsConsumed: number; accounts?: (RpcAccount | null)[] } };
}
const sim = (name: string) => loadFixture<SimBody>('helius', name);

describe('parity gate (recorded Helius simulations of transactions rebuilt with Kit)', () => {
  const expected: Record<string, { units?: number; custom?: number }> = {
    'parity-27-closes': { units: 3240 },
    'parity-12-burn-close-pairs': { units: 3096 },
    'parity-withheld-fee-close': { custom: 35 },
    'parity-frozen-burn-close': { custom: 17 },
  };
  it.each(paritySelection())('$name: the rebuilt transaction is byte for byte the one that was simulated, and the result is the research result', ({ name, instructions }) => {
    const fixture = sim(name);
    const requested = (fixture.provenance.requestBody as { params: [string] }).params[0];
    expect(assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions }).base64).toBe(requested);
    const value = fixture.response.body?.result.value;
    const want = expected[name];
    if (want?.units !== undefined) {
      expect(value?.err).toBeNull();
      expect(value?.unitsConsumed).toBe(want.units);
    } else {
      expect(JSON.stringify(value?.err)).toContain(`"Custom":${want?.custom}}`);
    }
  });
});

describe('a fresh sale verified through chain data (recorded)', () => {
  interface BuildBody {
    inputMint: string;
    inAmount: string;
    swapInstruction: { accounts: { pubkey: string }[] };
    addressesByLookupTableAddress: Record<string, string[]>;
  }
  type Rpc<T> = { result: { value: T } };
  const build = loadFixture<BuildBody>('jupiter', 'build-xorca-sale-fresh').response.body as BuildBody;
  const parts = partsFromJupiterBuild(build);
  const quote = loadFixture<{ outAmount: string }>('jupiter', 'order-quote-only-xorca').response.body;
  const minimumReceived = minimumReceivedFor(BigInt(quote?.outAmount ?? '0'), 100n);
  const tableAddresses = Object.keys(build.addressesByLookupTableAddress);
  const tableResponse = loadFixture<Rpc<{ owner: string; data: [string, string] }[]>>('solana-rpc', 'lookup-tables-xorca-sale').response.body;
  const tables = lookupTablesFromAccounts(tableAddresses.map((address, i) => ({ address, owner: tableResponse?.result.value[i]?.owner ?? '', data: fromBase64(tableResponse?.result.value[i]?.data[0] ?? '') })));
  const simFixture = loadFixture<SimBody>('solana-rpc', 'simulate-xorca-sale');
  const simRequest = simFixture.provenance.requestBody as { params: [string, { accounts: { addresses: string[] } }] };
  const finalBase64 = simRequest.params[0];
  const watched = simRequest.params[1].accounts.addresses;
  const decoded = decodeTransaction(fromBase64(finalBase64), tables);
  const writable = writableAccountsOf(decoded);
  const preChunks = [1, 2, 3].map((n) => loadFixture<Rpc<(RpcAccount | null)[]>>('solana-rpc', `pre-state-xorca-sale-${n}`));
  const pre = rpcStates(writable, preChunks.flatMap((c) => c.response.body?.result.value ?? []));
  const post = rpcStates(watched, simFixture.response.body?.result.value.accounts ?? []);
  const inputAccount = recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === build.inputMint)?.pubkey ?? '';
  const sale = clientTerms<SaleTerms>({ user: USER, inputAccount, inputMint: { address: build.inputMint, token2022: false, transferHookProgram: null, unknownExtension: false }, requestedAmount: BigInt(build.inAmount), minimumReceived });
  const verify = (overrides: { pre?: typeof pre; post?: typeof post } = {}) => verifySale(decoded, sale, overrides.pre ?? pre, overrides.post ?? post);

  it('the lookup tables read from the chain are the ones Jupiter listed, and the transaction rebuilds byte for byte from them', () => {
    for (const address of tableAddresses) expect(tables[address]).toEqual(build.addressesByLookupTableAddress[address]);
    const units = decoded.instructions[0]?.data;
    expect(units?.[0]).toBe(2);
    const limit = new DataView(units?.buffer ?? new ArrayBuffer(5), units?.byteOffset ?? 0, 5).getUint32(1, true);
    expect(assembleV0({ feePayer: USER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions: [setComputeUnitLimit(limit), ...parts.instructions], lookupTables: tables }).base64).toBe(finalBase64);
  });

  it('passes the swap policy with the client\'s own terms, and the build\'s route arguments agree with them', () => {
    expect(inputAccount).toBe(build.swapInstruction.accounts[2]?.pubkey);
    expect(verifyTransaction(decoded, { user: USER, purpose: 'swap', sale })).toEqual({ ok: true });
  });

  it('every one of the 25 writable accounts was read, and the delta check passes on the recorded simulation', () => {
    expect(writable).toHaveLength(25);
    expect([...pre.keys()]).toEqual(writable);
    expect(verify()).toEqual({ ok: true });
    expect(post.get(closedAccountsOf(decoded)[0] ?? '')?.lamports).toBe(0n);
    expect(simFixture.response.body?.result.value.err).toBeNull();
  });

  it('the same data fails when the user would receive less, lose more input, or a writable account was not read', () => {
    const user = post.get(USER);
    const input = post.get(inputAccount);
    if (!user || !input?.token) throw new Error('recorded post-state is incomplete');
    const short = new Map(post).set(USER, { ...user, lamports: (pre.get(USER)?.lamports ?? 0n) + 1_000n });
    expect(JSON.stringify(verify({ post: short }))).toContain('sol_increase_below_minimum');
    const greedy = new Map(post).set(inputAccount, { ...input, token: { ...input.token, amount: 0n } });
    expect(JSON.stringify(verify({ post: greedy }))).toContain('input_decrease_exceeds_requested');
    const delegated = new Map(post).set(inputAccount, { ...input, token: { ...input.token, delegate: inputAccount } });
    expect(JSON.stringify(verify({ post: delegated }))).toContain('token_account_changed');
    const unread = new Map(pre);
    unread.delete(writable[5] ?? '');
    expect(JSON.stringify(verify({ pre: unread }))).toContain('state_not_covered');
  });

  it('both recorded builds are accepted by the policy', () => {
    for (const name of ['build-xorca-sale', 'build-xorca-sale-fresh']) {
      const body = loadFixture<BuildBody & { outAmount: string; slippageBps: number }>('jupiter', name).response.body as BuildBody & { outAmount: string; slippageBps: number };
      const p = partsFromJupiterBuild(body);
      const t = lookupTablesFromAccounts(Object.entries(body.addressesByLookupTableAddress).map(([address, list]) => ({ address, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: encodeLookupTableAccount(list) })));
      const tx = decodeTransaction(assembleV0({ feePayer: USER, blockhash: p.blockhash, lastValidBlockHeight: p.lastValidBlockHeight, instructions: [setComputeUnitLimit(190_000), ...p.instructions], lookupTables: t }).bytes, t);
      const own = clientTerms<SaleTerms>({ ...sale, requestedAmount: BigInt(body.inAmount), minimumReceived: minimumReceivedFor(BigInt(body.outAmount), BigInt(body.slippageBps)) });
      expect(verifyTransaction(tx, { user: USER, purpose: 'swap', sale: own }), name).toEqual({ ok: true });
    }
  });
});

describe('the Jupiter route layout the policy relies on (read from the program\'s Anchor IDL on chain)', () => {
  interface Idl {
    idlAccount: string;
    instructions: { name: string; accounts: { name: string }[]; args: { name: string; type: unknown }[] }[];
  }
  const idl = loadFixture<Idl>('jupiter', 'idl-route-instructions').response.body as Idl;
  const route = idl.instructions.find((i) => i.name === 'shared_accounts_route_v2');

  it('names the account positions and the argument order the policy reads', () => {
    expect(route?.accounts.map((a) => a.name).slice(0, 10)).toEqual(['program_authority', 'user_transfer_authority', 'source_token_account', 'program_source_token_account', 'program_destination_token_account', 'destination_token_account', 'source_mint', 'destination_mint', 'source_token_program', 'destination_token_program']);
    expect(route?.args.slice(0, 6).map((a) => [a.name, a.type])).toEqual([['id', 'u8'], ['in_amount', 'u64'], ['quoted_out_amount', 'u64'], ['slippage_bps', 'u16'], ['platform_fee_bps', 'u16'], ['positive_slippage_bps', 'u16']]);
    expect([...createHash('sha256').update('global:shared_accounts_route_v2').digest().subarray(0, 8)]).toEqual([209, 152, 83, 147, 124, 254, 216, 233]);
  });

  it('matches what both recorded builds contain, field by field', () => {
    for (const name of ['build-xorca-sale', 'build-xorca-sale-fresh']) {
      const body = loadFixture<{ inAmount: string; outAmount: string; slippageBps: number; otherAmountThreshold: string; inputMint: string; swapInstruction: { data: string; accounts: { pubkey: string }[] } }>('jupiter', name).response.body;
      const data = fromBase64(body?.swapInstruction.data ?? '');
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      expect([view.getBigUint64(9, true).toString(), view.getBigUint64(17, true).toString(), view.getUint16(25, true), view.getUint16(27, true), view.getUint16(29, true)], name).toEqual([body?.inAmount, body?.outAmount, body?.slippageBps, 0, 0]);
      // Jupiter's reported threshold is 1 lamport above floor(quoted x (10,000 - slippage) / 10,000): our guarantee is at most 1 lamport more cautious.
      expect(BigInt(body?.otherAmountThreshold ?? '0') - minimumReceivedFor(view.getBigUint64(17, true), BigInt(view.getUint16(25, true))), name).toBe(1n);
      expect(body?.swapInstruction.accounts[6]?.pubkey).toBe(body?.inputMint);
      expect(body?.swapInstruction.accounts[7]?.pubkey).toBe('So11111111111111111111111111111111111111112');
    }
  });

  it('lists the other exact-in route variants, which the policy does not accept yet (R4.3)', () => {
    expect(idl.instructions.map((i) => i.name).sort()).toEqual(['route', 'route_v2', 'route_with_attestation', 'route_with_token_ledger', 'shared_accounts_route', 'shared_accounts_route_v2', 'shared_accounts_route_with_attestation', 'shared_accounts_route_with_token_ledger']);
  });
});

describe('the independent RPC (recorded findings)', () => {
  it('allows the browser preflight but answers a POST that carries a browser Origin with 403', () => {
    const preflight = loadFixture('solana-rpc', 'cors-preflight').response;
    expect(preflight.status).toBe(200);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://app.example');
    expect(preflight.headers['access-control-allow-headers']).toContain('content-type');
    const post = loadFixture<{ error: { code: number } }>('solana-rpc', 'post-with-browser-origin-403').response;
    expect(post.status).toBe(403);
    expect(post.body?.error.code).toBe(403);
  });

  it('the provider that does answer browser POSTs (PublicNode) refuses a getMultipleAccounts of more than 10 accounts', () => {
    const refused = loadFixture<{ error: { code: number; message: string } }>('solana-rpc', 'getmultipleaccounts-over-10-accounts-refused');
    expect(refused.response.status).toBe(403);
    expect(refused.response.body?.error.message).toContain('maximum of 10 accounts');
    expect((refused.provenance.requestBody as { params: [string[]] }).params[0]).toHaveLength(25);
    for (const n of [1, 2, 3]) expect(loadFixture('solana-rpc', `pre-state-xorca-sale-${n}`).response.status).toBe(200);
  });

  it('refuses lookup-table accounts that are not valid tables', () => {
    const body = loadFixture<{ result: { value: ({ owner: string; data: [string, string] } | null)[] } }>('solana-rpc', 'hostile-lookup-table-accounts').response.body;
    const entries = (body?.result.value ?? []).filter((v): v is { owner: string; data: [string, string] } => v !== null);
    expect(entries).toHaveLength(4);
    for (const [i, entry] of entries.entries()) {
      expect(() => lookupTablesFromAccounts([{ address: base58Of32Bytes(new Uint8Array(32).fill(i + 1)), owner: entry.owner, data: fromBase64(entry.data[0]) }]), `entry ${i}`).toThrow(LookupTableError);
    }
  });
});

describe('Kit details retired in R0.6', () => {
  it('the toolkit needs no WebCrypto to assemble, encode, decode and verify, nor to validate an address', () => {
    vi.stubGlobal('crypto', undefined);
    try {
      expect(globalThis.crypto).toBeUndefined();
      const spl = recordedAccounts('accounts-spam-heavy-spl');
      const closes = spl.filter((a) => a.state === 'initialized' && a.amount === 0n && !a.delegate).slice(0, 3);
      const instructions = closes.map((a) => ({ programId: PROGRAM_IDS.token, accounts: [{ address: a.pubkey, role: 'writable' as const }, { address: USER, role: 'writable' as const }, { address: USER, role: 'readonly' as const }], data: Uint8Array.of(9) }));
      const assembled = assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
      expect(verifyTransaction(decodeTransaction(assembled.bytes), { user: USER, purpose: 'close', plan: clientTerms({ user: USER, closes: closes.map((a) => ({ account: a.pubkey, program: 'token' as const })), burns: [] }) })).toEqual({ ok: true });
      expect(isAddress(USER)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('core/address keeps its own base58 decoder and agrees with Kit on every recorded address and on random text', () => {
    const recorded = ['accounts-spam-heavy-spl', 'accounts-spam-heavy-token2022'].flatMap((name) => recordedAccounts(name as 'accounts-spam-heavy-spl').flatMap((a) => [a.pubkey, a.mint]));
    for (const value of [...recorded, 'x', '', '0'.repeat(44), '1'.repeat(32), '1'.repeat(33)]) expect(isAddress(value), value).toBe(kitIsAddress(value));
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom(...'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0OIl'.split('')), minLength: 30, maxLength: 46 }), (text) => isAddress(text) === kitIsAddress(text)));
  });
});
