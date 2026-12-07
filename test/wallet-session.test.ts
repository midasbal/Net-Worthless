// R1.6: the wallet session's states and its signing, with wallet test doubles (test/support/wallet-double.ts).
import { describe, expect, it } from 'vitest';

import { createWalletSession, type Prepared, type SessionState, type ViewedWallet } from '@client/wallet/session';
import { computeBudgetInstructions } from '@core/close-transaction';
import { LIGHTHOUSE } from '@core/constants';
import { assembleV0, closeAccount, setComputeUnitLimit, setComputeUnitPrice, type InstructionSpec } from '@core/solana';

import { signerAddress, signWith } from './support/signing';
import { addressFrom, BLOCKHASH } from './support/solana';
import { registryDouble, signedByOne, walletDouble, type DoubleOptions } from './support/wallet-double';

const ONE = signerAddress('one');
const TWO = signerAddress('two');
const viewed: ViewedWallet = { address: ONE, ownerKind: 'wallet' };

const ours = (n: number): InstructionSpec[] => [...computeBudgetInstructions(20_000, 1_000n), closeAccount({ account: addressFrom(n), destination: ONE, owner: ONE, program: 'token' })];
const assemble = (instructions: readonly InstructionSpec[], feePayer = ONE) => assembleV0({ feePayer, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions }).bytes;
const prepared = (...ns: number[]): Prepared[] => ns.map((n) => ({ bytes: assemble(ours(n)), purpose: 'close' }));

async function connected(options: DoubleOptions = {}) {
  const double = walletDouble(options);
  const session = createWalletSession(registryDouble([double.wallet]).registry);
  await session.connect(double.wallet.name, ONE);
  return { double, session };
}

describe('finding and connecting', () => {
  it('offers Solana wallets, the three named ones first, and follows the registry', () => {
    const other = walletDouble({ name: 'Some <b>Wallet</b>' }).wallet;
    const evmOnly = { ...walletDouble({ name: 'EVM', canSign: false }).wallet, chains: ['eip155:1' as const] };
    const r = registryDouble([other, evmOnly]);
    const session = createWalletSession(r.registry);
    const seen: SessionState[] = [];
    session.subscribe((s) => seen.push(s));
    expect(session.getState()).toMatchObject({ status: 'disconnected', notice: null });
    r.add(walletDouble({ name: 'Solflare' }).wallet);
    expect(session.getState().wallets.map((w) => [w.id, w.supported])).toEqual([['Solflare', true], ['Some <b>Wallet</b>', false]]);
    expect(seen).toHaveLength(1);
  });

  it('connects, and acts only on the connected address and only for an owner that can sign', async () => {
    const r = registryDouble([walletDouble().wallet]);
    const session = createWalletSession(r.registry);
    expect(session.mayAct(viewed)).toMatchObject({ allowed: false, reason: 'not-connected' });
    await session.connect('Phantom');
    expect(session.getState()).toMatchObject({ status: 'connected', wallet: 'Phantom', address: ONE, addresses: [ONE], signing: 'batch' });
    expect(session.mayAct(viewed)).toEqual({ allowed: true });
    expect(session.mayAct({ address: ONE, ownerKind: 'unfunded' })).toEqual({ allowed: true });
    expect(session.mayAct({ address: TWO, ownerKind: 'wallet' })).toMatchObject({ allowed: false, reason: 'another-address' });
    expect(session.mayAct({ address: ONE, ownerKind: 'program-owned' })).toMatchObject({ allowed: false, reason: 'program-owned' });
  });

  it.each<[string, DoubleOptions, string]>([
    ['a wallet without signTransaction', { canSign: false }, 'cannot-sign'],
    ['a wallet that cannot sign version 0', { versions: ['legacy'] }, 'cannot-sign'],
    ['a devnet-only account', { chains: ['solana:devnet'] }, 'wrong-chain'],
    ['no Solana account', { addresses: [] }, 'no-account'],
  ])('says why %s cannot be used', async (_name, options, problem) => {
    const { session } = await connected(options);
    expect(session.getState()).toMatchObject({ status: 'unusable', problem });
    expect(session.mayAct(viewed)).toMatchObject({ allowed: false, reason: 'unusable' });
  });

  it('accepts the other forms of the mainnet chain', async () => {
    for (const chain of ['solana:mainnet-beta', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']) {
      expect((await connected({ chains: [chain] })).session.getState().status).toBe('connected');
    }
  });

  it('tells a refusal from a failure', async () => {
    expect((await connected({ connectError: Object.assign(new Error('x'), { code: 4001 }) })).session.getState()).toMatchObject({ status: 'disconnected', notice: 'declined' });
    expect((await connected({ connectError: new Error('User rejected the request.') })).session.getState()).toMatchObject({ notice: 'declined' });
    expect((await connected({ connectError: new Error('boom') })).session.getState()).toMatchObject({ notice: 'connect-failed' });
  });
});

describe('accounts, switching and leaving', () => {
  it('takes the viewed address among several, and select picks another', async () => {
    const { session } = await connected({ addresses: [TWO, ONE] });
    expect(session.getState()).toMatchObject({ address: ONE, addresses: [TWO, ONE] });
    session.select(TWO);
    expect(session.getState()).toMatchObject({ address: TWO });
    session.select(addressFrom(1));
    expect(session.getState()).toMatchObject({ address: TWO });
  });

  it('follows an account switched in the wallet, and then refuses to act on the old one', async () => {
    const { double, session } = await connected();
    double.share([TWO]);
    expect(session.getState()).toMatchObject({ status: 'connected', address: TWO });
    expect(session.mayAct(viewed)).toMatchObject({ allowed: false, reason: 'another-address' });
  });

  it('a lock, a disconnect and a removed extension all end the session and its listening', async () => {
    const locked = await connected();
    locked.double.share([]);
    expect(locked.session.getState()).toMatchObject({ status: 'disconnected', notice: 'locked-or-removed' });
    expect(locked.double.watchers()).toBe(0);

    const left = await connected();
    await left.session.disconnect();
    expect([left.session.getState().status, left.double.disconnects(), left.double.watchers()]).toEqual(['disconnected', 1, 0]);

    const double = walletDouble();
    const r = registryDouble([double.wallet]);
    const session = createWalletSession(r.registry);
    await session.connect('Phantom');
    r.remove(double.wallet);
    expect(session.getState()).toMatchObject({ status: 'disconnected', notice: 'locked-or-removed', wallets: [] });
  });
});

describe('signing', () => {
  const sign = async (options: DoubleOptions, list = prepared(1, 2, 3)) => {
    const { double, session } = await connected(options);
    return { result: await session.sign(list, viewed), double, session };
  };

  it('asks once for the whole batch, on mainnet, and returns what passes', async () => {
    const { result, double } = await sign({});
    expect(result.kind).toBe('signed');
    expect(result.kind === 'signed' && result.transactions).toHaveLength(3);
    expect(double.calls.map((c) => c.map((i) => i.chain))).toEqual([['solana:mainnet', 'solana:mainnet', 'solana:mainnet']]);
  });

  it('a wallet that signs only one at a time is asked for the rest singly, and is reported so', async () => {
    const { result, double, session } = await sign({ sign: (inputs) => signedByOne(inputs.slice(0, 1)) });
    expect(result.kind).toBe('signed');
    expect(double.calls.map((c) => c.length)).toEqual([3, 1, 1]);
    expect(session.getState()).toMatchObject({ signing: 'one-at-a-time' });
  });

  it('keeps a transaction the wallet guarded with a read-only assertion and a raised limit', async () => {
    const guard: InstructionSpec = { programId: LIGHTHOUSE.programId, accounts: [{ address: ONE, role: 'readonly' }], data: Uint8Array.from(Buffer.from('06040203000001000000000000000000', 'hex')) };
    const [, ...rest] = ours(1);
    const returned = signWith('one', assemble([setComputeUnitLimit(34_000), ...rest, guard]));
    const { result } = await sign({ sign: async () => [{ signedTransaction: returned }] }, prepared(1));
    expect(result).toEqual({ kind: 'signed', transactions: [returned] });
  });

  it('refuses the whole batch when one transaction came back changed, and says what changed', async () => {
    const [limit, , loaded, close] = ours(2) as [InstructionSpec, InstructionSpec, InstructionSpec, InstructionSpec];
    const changed = signWith('one', assemble([limit, setComputeUnitPrice(2_000n), loaded, close]));
    const { result } = await sign({ sign: async (inputs) => (await signedByOne(inputs)).map((o, i) => (i === 1 ? { signedTransaction: changed } : o)) });
    expect(result).toMatchObject({ kind: 'refused', reason: 'changed', details: ['signed_instruction_differs'] });
  });

  it('refuses a signature that is not the connected address’s, and bytes that are no transaction', async () => {
    expect((await sign({ sign: async (inputs) => inputs.map((i) => ({ signedTransaction: signWith('two', i.transaction) })) })).result).toMatchObject({ reason: 'bad-signature' });
    expect((await sign({ sign: async (inputs) => inputs.map(() => ({ signedTransaction: Uint8Array.of(1, 2, 3) })) })).result).toMatchObject({ reason: 'changed', details: ['undecodable'] });
  });

  it('does not ask again after a refusal or a failure', async () => {
    for (const [error, reason] of [[Object.assign(new Error('no'), { code: 4001 }), 'declined'], [new Error('boom'), 'wallet-failed']] as const) {
      const { result, double } = await sign({ sign: () => Promise.reject(error) });
      expect(result).toMatchObject({ kind: 'refused', reason });
      expect(double.calls).toHaveLength(1);
    }
    expect((await sign({ sign: async () => [] })).result).toMatchObject({ reason: 'wallet-failed' });
  });

  it('discards what comes back after the account changed while the wallet was open', async () => {
    const double = walletDouble({
      sign: async (inputs) => {
        const out = await signedByOne(inputs);
        double.share([TWO]);
        return out;
      },
    });
    const session = createWalletSession(registryDouble([double.wallet]).registry);
    await session.connect('Phantom');
    expect(await session.sign(prepared(1), viewed)).toMatchObject({ kind: 'refused', reason: 'account-changed' });
  });

  it('never opens the wallet for an address it may not act on, or a transaction paid by someone else', async () => {
    const { double, session } = await connected();
    expect(await session.sign(prepared(1), { address: TWO, ownerKind: 'wallet' })).toMatchObject({ reason: 'not-allowed', details: ['another-address'] });
    expect(await session.sign([{ bytes: assemble(ours(1), TWO), purpose: 'close' }], viewed)).toMatchObject({ reason: 'not-allowed', details: ['another-fee-payer'] });
    expect(await session.sign([], viewed)).toMatchObject({ reason: 'not-allowed' });
    expect(double.calls).toEqual([]);
  });
});
