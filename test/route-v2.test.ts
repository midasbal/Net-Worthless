// Candidate: accept Jupiter's `route_v2` in the sale verifier (planning/ROUTE_V2_DESIGN.md). The recorded build is the real one for the
// part of 4mAeCB's EPCT that Jupiter quoted (2026-12-10); every crafted case is that build changed in one way. Offline.
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

// eslint-disable-next-line no-restricted-imports -- the program-derived address and the base58 text of the real instruction, made by the library, to test the constants and the receipt's reader against
import { address, getBase58Decoder, getBase58Encoder, getProgramDerivedAddress } from '@solana/kit';

import { JUPITER_EVENT_AUTHORITY, PROGRAM_IDS, WRAPPED_SOL_MINT } from '@core/constants';
import { closedAccountsOf, decodeTransaction, minimumReceivedFor, recordedRouteOf, routeArgumentsOf, verifySale, writableAccountsOf, type AccountState } from '@core/solana';
import { buildReceipt, transactionRecordOf } from '@core/receipt';
import { verifyTransaction } from '@core/solana/internal';

import { SALE_BLOCKED_MESSAGE } from '@client/sale-check';
import { SALE_TEXT } from '@core/copy/sale';

import { codes, directKit, DIRECT_SWAP_CASES, expectRejected, ix, swapKit } from './support/crafted';
import { saleWorld } from './support/sale-world';
import { addressFrom, ATTACKER, stateMap, tokenAccount, USER, wallet } from './support/solana';

const { body, parts, sourceAccount, tables, saleTerms, swapOptions, verify, assembleBuild, withLimit } = directKit;
const routeOf = () => parts.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)!;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const discriminator = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8).toString('hex');

describe('what the recorded build is', () => {
  it('the instructions are ComputeBudget, ATA CreateIdempotent, Jupiter route_v2 and Token CloseAccount of the temporary account to the user', () => {
    expect(parts.instructions.map((i) => i.programId)).toEqual([PROGRAM_IDS.computeBudget, PROGRAM_IDS.associatedToken, PROGRAM_IDS.jupiterV6, PROGRAM_IDS.token]);
    expect(hex(routeOf().data.subarray(0, 8))).toBe('bb64facc31c4af14');
    expect(routeOf().accounts).toHaveLength(26);
    const [create, close] = [parts.instructions[1]!, parts.instructions[3]!];
    expect(create.data).toEqual(Uint8Array.of(1)); // CreateIdempotent
    // Byte 9 of the Token program is CloseAccount; SyncNative is 17 (an earlier note called this one SyncNative: it is not).
    expect(close.data).toEqual(Uint8Array.of(9));
    expect(close.accounts.map((a) => a.address)).toEqual([create.accounts[1]!.address, USER, USER]);
  });

  it('the discriminators are the hashes of the instruction names, and the event authority is the program’s PDA', async () => {
    expect([discriminator('route_v2'), discriminator('shared_accounts_route_v2')]).toEqual(['bb64facc31c4af14', 'd19853937cfed8e9']);
    const [pda] = await getProgramDerivedAddress({ programAddress: address(PROGRAM_IDS.jupiterV6), seeds: [new TextEncoder().encode('__event_authority')] });
    expect(pda).toBe(JUPITER_EVENT_AUTHORITY);
    expect(routeOf().accounts[8]?.address).toBe(JUPITER_EVENT_AUTHORITY);
  });

  it('the layout in the build is the layout in the design: the user signs, the source and the temporary account are writable, the rest of the fixed ten are read-only', () => {
    const roles = routeOf().accounts.slice(0, 10).map((a) => a.role);
    expect(roles).toEqual(['readonly-signer', 'writable', 'writable', 'readonly', 'readonly', 'readonly', 'readonly', 'readonly', 'readonly', 'readonly']);
    expect(routeOf().accounts[0]?.address).toBe(USER);
    expect(routeOf().accounts[1]?.address).toBe(sourceAccount);
    expect(routeOf().accounts[2]?.address).toBe(parts.instructions[1]?.accounts[1]?.address);
    expect(routeOf().accounts[7]?.address).toBe(PROGRAM_IDS.jupiterV6);
  });
});

describe('the policy accepts the recorded route_v2 sale, as it does the shared one', () => {
  it('with a limit of our own; and it names what is closed', () => {
    const assembled = assembleBuild(withLimit(parts.instructions));
    const decoded = decodeTransaction(assembled.bytes, tables);
    expect(decoded.requiredSigners).toEqual([USER]);
    expect(verifyTransaction(decoded, swapOptions())).toEqual({ ok: true });
    expect(closedAccountsOf(decoded)).toEqual([parts.instructions[1]?.accounts[1]?.address]);
  });

  it('the screen’s numbers come from the checked bytes: amount, quoted output, slippage, steps', () => {
    const decoded = decodeTransaction(assembleBuild(withLimit(parts.instructions)).bytes, tables);
    expect(routeArgumentsOf(decoded)).toEqual({ inAmount: BigInt(body.inAmount), quotedOutAmount: BigInt(body.outAmount), slippageBps: body.slippageBps, steps: 1 });
    expect(body.inAmount).toBe('28998137211');
  });

  it('the receipt reads a landed sale of this form the same way (base58 data, accounts as the chain records them)', () => {
    const route = routeOf();
    const recorded = { programId: route.programId, data: getBase58Decoder().decode(route.data), accounts: route.accounts.map((a) => a.address) };
    expect(recordedRouteOf([recorded])).toEqual({ inAmount: BigInt(body.inAmount), quotedOutAmount: BigInt(body.outAmount), slippageBps: body.slippageBps, steps: 1, destinationMint: WRAPPED_SOL_MINT });
    // The shared form is read the same way from its own layout.
    const shared = swapKit.parts.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)!;
    expect(recordedRouteOf([{ programId: shared.programId, data: getBase58Decoder().decode(shared.data), accounts: shared.accounts.map((a) => a.address) }])?.destinationMint).toBe(WRAPPED_SOL_MINT);
  });

  it('the minimum is the floor rule: exactly the agreed one passes, one lamport more asked is refused', () => {
    const exact = BigInt(body.outAmount) - BigInt(body.outAmount) / 100n; // floor(out x 99 / 100) up to the rounding the rule uses
    const floor = (BigInt(body.outAmount) * 9_900n) / 10_000n;
    expect(floor).toBeLessThanOrEqual(exact);
    expect(verify(parts.instructions, saleTerms({ minimumReceived: floor }))).toEqual({ ok: true });
    expectRejected(verify(parts.instructions, saleTerms({ minimumReceived: floor + 1n })), 'route_minimum_below_agreed');
  });

  it('a token with a transfer fee: the same instruction, with the Token-2022 program in the source slot', () => {
    const token2022 = (i: (typeof parts.instructions)[number]) => ({ ...i, accounts: i.accounts.map((a, n) => (n === 5 ? { ...a, address: PROGRAM_IDS.token2022 } : a)) });
    const list = parts.instructions.map((i) => (i.programId === PROGRAM_IDS.jupiterV6 ? token2022(i) : i));
    const sale = saleTerms({ inputMint: { address: body.inputMint, token2022: true, transferHookProgram: null, unknownExtension: false } });
    expect(verify(list, sale)).toEqual({ ok: true });
    expectRejected(verify(list), 'route_token_program_mismatch');
  });
});

describe('and refuses every change to it', () => {
  it.each(DIRECT_SWAP_CASES)('%s', (_name, code, mutate) => {
    const changed = mutate(parts.instructions);
    expect(changed).not.toEqual(parts.instructions);
    expectRejected(verify(changed), code);
  });

  it('each layout has its own positions: either form\u2019s bytes under the other\u2019s discriminator are refused', () => {
    const rename = (to: string) => (i: (typeof parts.instructions)[number]) => ({ ...i, data: Uint8Array.from([...Buffer.from(to, 'hex'), ...i.data.subarray(8)]) });
    // The direct build named as the shared form: its accounts are not where the shared form puts them.
    // Read at the shared form's offsets its plan length is not a plan (the bytes cannot hold it): refused before its accounts are looked at.
    expect(codes(verify(directKit.route(parts.instructions, rename('d19853937cfed8e9'))))).toEqual(expect.arrayContaining(['malformed_instruction']));
    // The shared build named as the direct form.
    expect(codes(swapKit.verify(swapKit.route(swapKit.parts.instructions, rename('bb64facc31c4af14')))).length).toBeGreaterThan(0);
    expect(swapKit.verify(swapKit.parts.instructions)).toEqual({ ok: true });
  });

  it('a Token-2022 transfer-hook or unknown extension on the input mint is refused for this form as for the other', () => {
    const mint = (extra: object) => saleTerms({ inputMint: { address: body.inputMint, token2022: true, transferHookProgram: null, unknownExtension: false, ...extra } });
    expectRejected(verify(parts.instructions, mint({ transferHookProgram: addressFrom(77) })), 'hook_token_not_verified');
    expectRejected(verify(parts.instructions, mint({ unknownExtension: true })), 'hook_token_not_verified');
  });

  it('SyncNative is named for what it is: byte 17 is refused as SyncNative, a CloseAccount of the wrong account as a close', () => {
    const sync = verify([...parts.instructions, ix(PROGRAM_IDS.token, [17], [{ address: addressFrom(5), role: 'writable' }])]);
    expect(!sync.ok && sync.violations.map((v) => v.message).join(' ')).toContain('SyncNative');
    const close = verify(parts.instructions.map((i) => (i.programId === PROGRAM_IDS.token ? { ...i, accounts: i.accounts.map((a, n) => (n === 0 ? { ...a, address: sourceAccount } : a)) } : i)));
    expect(!close.ok && close.violations.map((v) => v.message).join(' ')).toContain('may only close the temporary account');
  });
});

// ---- the direct form leans on the simulation for everything the instruction does not name ------------------------------

describe('the delta check holds the direct form to what it may do', () => {
  const tx = decodeTransaction(assembleBuild(withLimit(parts.instructions)).bytes, tables);
  const temp = closedAccountsOf(tx)[0] ?? '';
  const sale = saleTerms();
  const OTHER = addressFrom(14);
  const pools = writableAccountsOf(tx).filter((a) => a !== USER && a !== sourceAccount && a !== temp);
  const poolState = (a: string): AccountState => ({ address: a, lamports: 1_000n, owner: addressFrom(800), dataLength: 300 });
  const held = 100_000_000_000n;
  const pre = (over: (AccountState | [string, null])[] = []) => stateMap(wallet(USER, 1_000_000_000n), tokenAccount(sourceAccount, { mint: body.inputMint, amount: held }), [temp, null], ...pools.map(poolState), ...over);
  const post = (over: (AccountState | [string, null])[] = []) =>
    stateMap(wallet(USER, 1_000_000_000n + 223_271_729n), tokenAccount(sourceAccount, { mint: body.inputMint, amount: held - BigInt(body.inAmount) }), wallet(temp, 0n), ...pools.map(poolState), ...over);

  it('accepts the sale that takes the amount and pays the minimum or more', () => {
    expect(verifySale(tx, sale, pre(), post())).toEqual({ ok: true });
  });

  it.each<[string, string, () => ReturnType<typeof verifySale>]>([
    ['more taken than reviewed', 'input_decrease_exceeds_requested', () => verifySale(tx, sale, pre(), post([tokenAccount(sourceAccount, { mint: body.inputMint, amount: 0n })]))],
    ['less SOL than the minimum', 'sol_increase_below_minimum', () => verifySale(tx, sale, pre(), post([wallet(USER, 1_000_000_000n + 1_000n)]))],
    ['the route draining the wallet’s own SOL', 'sol_increase_below_minimum', () => verifySale(tx, sale, pre(), post([wallet(USER, 1_000_000_000n - 5_000n)]))],
    ['another token account of the user, which a hostile plan listed among the route’s own, emptied', 'unexpected_change', () => verifySale(tx, sale, pre([tokenAccount(OTHER, { amount: 7n })]), post([tokenAccount(OTHER, { amount: 0n })]))],
    ['an account of the user given a delegate', 'unexpected_change', () => verifySale(tx, sale, pre([tokenAccount(OTHER, { amount: 7n })]), post([tokenAccount(OTHER, { amount: 7n, delegate: ATTACKER })]))],
    ['the sold account given a delegate', 'token_account_changed', () => verifySale(tx, sale, pre(), post([tokenAccount(sourceAccount, { mint: body.inputMint, amount: held - BigInt(body.inAmount), delegate: ATTACKER, delegatedAmount: 5n })]))],
    ['the temporary account left open', 'account_not_closed', () => verifySale(tx, sale, pre(), post([tokenAccount(temp, { amount: 0n })]))],
  ])('%s', (_name, code, go) => {
    expectRejected(go(), code);
  });

  it('a hostile plan that lists another account of the user is covered: it must be read, so it must be in the pre-state', () => {
    const withOther = (list: typeof parts.instructions) => list.map((i) => (i.programId === PROGRAM_IDS.jupiterV6 ? { ...i, accounts: [...i.accounts, { address: OTHER, role: 'writable' as const }] } : i));
    const hostile = decodeTransaction(assembleBuild(withLimit(withOther(parts.instructions))).bytes, tables);
    expect(writableAccountsOf(hostile)).toContain(OTHER);
    // The same simulation of the hostile transaction, in which the plan empties that account: refused.
    expectRejected(verifySale(hostile, sale, pre([tokenAccount(OTHER, { amount: 7n })]), post([tokenAccount(OTHER, { amount: 0n })])), 'unexpected_change');
    // Not read before the simulation: refused for that.
    expectRejected(verifySale(hostile, sale, pre(), post()), 'state_not_covered');
  });
});

// ---- the sale controller, end to end, with the direct form ------------------------------------------------------------

describe('a sale built as route_v2, through the sale controller to the wallet', () => {
  const part = { amount: 2_000_000n, offeredPart: true as const, rowQuote: { amount: 2_000_000n, outLamports: 400_000n } };
  const seen = async (options: Parameters<typeof saleWorld>[0] = {}) => {
    const w = await saleWorld({ route: 'direct', outOrder: 400_000n, ...options });
    const result = await w.review(part);
    if (result.kind !== 'review') throw new Error(`no review: ${result.explanation}`);
    return { w, review: result.review };
  };

  it('is reviewed from the checked bytes: expected output, the minimum and the share, the same words as for the shared form', async () => {
    const { review } = await seen();
    expect([review.amount, review.expectedLamports, review.minimumLamports, review.slippageBps, review.remainder]).toEqual([2_000_000n, 400_000n, 396_000n, 100, 3_000_000n]);
    expect(review.lines).toContain(SALE_TEXT.partOnly('40%', '3', 'TKN'));
    expect(review.lines).toContain('Route: 1 step. Swap routing by Metis · Powered by Jupiter.');
  });

  it('is signed as reviewed and the receipt reads the landed sale’s proceeds from the route', async () => {
    const { w, review } = await seen();
    const result = await w.controller.confirm(w.viewed, review);
    expect(result).toMatchObject({ kind: 'sold', soldAmount: 2_000_000n, receivedLamports: expect.any(BigInt) });
    expect(w.wallet.calls.length).toBe(1);
  });

  it('the minimum is held to the same floor rule, and a route paying a point under its own quote is not offered', async () => {
    expect(said(await (await saleWorld({ route: 'direct', outOrder: 400_000n, outBuild: 395_999n })).review(part))).toBe(`not-sold: ${SALE_TEXT.routeShort}`);
  });

  it('a build whose route is changed after the quote is refused before the wallet, twice tried, as for the shared form', async () => {
    const w = await saleWorld({ route: 'direct', outOrder: 400_000n });
    w.knobs.alter = ((b: { swapInstruction: { data: string } }) => {
      const data = Buffer.from(b.swapInstruction.data, 'base64');
      data.set([1, 0, 0, 0, 0, 0, 0, 0], 8); // another in_amount, at this form's offset
      return { ...b, swapInstruction: { ...b.swapInstruction, data: data.toString('base64') } };
    }) as never;
    expect(said(await w.review(part))).toBe(`not-sold: ${SALE_BLOCKED_MESSAGE}`);
    expect([w.asked.order, w.asked.build, w.wallet.calls.length]).toEqual([2, 2, 0]);
  });
});

const said = (result: { kind: string; explanation?: string }) => (result.kind === 'review' ? 'review' : `${result.kind}: ${result.explanation}`);

// ---- the receipt of a landed sale, for both route forms ----------------------------------------------------------------

describe('the receipt of a landed sale reads its route from the chain, whichever form it has', () => {
  type Kit = typeof directKit;
  const SIGNATURE = '5'.repeat(88);

  /** A recorded build in the shape of a landed transaction: what `getTransaction` answers (jsonParsed) for it, in the amounts below. */
  function landedAnswer(kit: Kit, { held, arrived, fee }: { held: bigint; arrived: bigint; fee: number }) {
    const instructions = [setLimit(), ...kit.parts.instructions];
    const keys = [...new Set([USER, ...instructions.flatMap((i) => [...i.accounts.map((a) => a.address), i.programId])])];
    const at = (a: string) => keys.indexOf(a);
    const temp = kit.parts.instructions.find((i) => i.programId === PROGRAM_IDS.associatedToken)!.accounts[1]!.address;
    const before = new Map(keys.map((k) => [k, k === USER ? 5_000_000_000n : 1_000_000n]));
    const after = new Map(before);
    after.set(USER, 5_000_000_000n - BigInt(fee) + arrived); // the temporary account's rent went out and came back; the route's SOL arrived
    before.set(temp, 0n);
    after.set(temp, 0n);
    const inAmount = BigInt(kit.body.inAmount);
    const holding = (amount: bigint) => [{ accountIndex: at(kit.sourceAccount), mint: kit.body.inputMint, uiTokenAmount: { amount: amount.toString(), decimals: 6 } }];
    return {
      meta: { err: null, fee, preBalances: keys.map((k) => before.get(k)!.toString()), postBalances: keys.map((k) => after.get(k)!.toString()), preTokenBalances: holding(held), postTokenBalances: holding(held - inAmount) },
      transaction: {
        signatures: [SIGNATURE],
        message: { accountKeys: keys.map((pubkey) => ({ pubkey })), instructions: instructions.map((i) => ({ programId: i.programId, data: getBase58Decoder().decode(i.data), accounts: i.accounts.map((a) => a.address) })) },
      },
    };
  }
  const setLimit = () => ({ programId: PROGRAM_IDS.computeBudget, accounts: [], data: Uint8Array.of(2, 0x30, 0x2a, 0x02, 0x00) });

  it.each<[string, Kit]>([
    ['route_v2', directKit],
    ['shared_accounts_route_v2', swapKit],
  ])('%s: the quote, the minimum and what arrived', (_name, kit) => {
    const quoted = BigInt(kit.body.outAmount);
    const arrived = quoted - 7_777n; // the chain paid a little under the quote, as a real sale does
    const raw = landedAnswer(kit, { held: BigInt(kit.body.inAmount) + 12_345n, arrived, fee: 5_769 });
    const record = transactionRecordOf(raw, SIGNATURE);
    // The route is read from this form's own positions: the arguments and the mint the route pays in.
    expect(record?.route).toEqual({ inAmount: BigInt(kit.body.inAmount), quotedOutAmount: quoted, slippageBps: kit.body.slippageBps, steps: expect.any(Number), destinationMint: WRAPPED_SOL_MINT });
    const receipt = buildReceipt({
      owner: USER,
      transactions: [{ outcome: 'confirmed', purpose: 'swap', accounts: [kit.sourceAccount], signature: SIGNATURE, explanation: 'Confirmed.' }],
      records: new Map([[SIGNATURE, record!]]),
      planned: [kit.sourceAccount],
      leftOut: [],
      present: new Set([kit.sourceAccount]),
      balanceLamports: null,
    });
    expect(receipt.transactions[0]).toMatchObject({
      verified: true,
      quoted: { lamports: quoted, minimumLamports: minimumReceivedFor(quoted, BigInt(kit.body.slippageBps)) },
      received: { lamports: arrived, unwrappedLamports: 0n, note: null },
      sold: [{ account: kit.sourceAccount, mint: kit.body.inputMint, rawAmount: BigInt(kit.body.inAmount) }],
      feeLamports: 5_769n,
      walletChangeLamports: arrived - 5_769n,
    });
    // What arrived is inside the slippage the route enforced: at least the minimum it quotes.
    expect(receipt.transactions[0]!.received!.lamports).toBeGreaterThanOrEqual(receipt.transactions[0]!.quoted!.minimumLamports);
  });

  it('a route read at the other form’s positions would have shown wrong figures: the two layouts really differ', () => {
    const direct = landedAnswer(directKit, { held: 1n + BigInt(directKit.body.inAmount), arrived: 1n, fee: 5_000 });
    const route = direct.transaction.message.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)!;
    const bytes = Buffer.from(getBase58Encoder().encode(route.data));
    expect(bytes.readBigUInt64LE(8)).toBe(BigInt(directKit.body.inAmount)); // route_v2: in_amount at 8
    expect(bytes.readBigUInt64LE(9)).not.toBe(BigInt(directKit.body.inAmount)); // the shared form's offset reads something else
  });
});
