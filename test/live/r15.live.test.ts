// R1.5 live (test:live): the simulation gate against the real chain, through our own /api/rpc route and Helius client. Nothing is
// signed or sent. The stale first reading is built from accounts recorded earlier from the wallet and altered here on purpose, so
// the plan made from it is wrong about real accounts; the simulations and the re-read are real. The candidate wallets for the
// low-SOL path are public addresses listed in .raw-capture/r15-candidates.json (git-ignored). Needs HELIUS_API_KEY (read by name).
// Notes (no key, no URL) go to .raw-capture/r15-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r15
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, type RpcCall } from '@client/account-reader';
import { prepareNextWave, type GateOptions, type GateResult } from '@client/simulation-gate';
import { yieldToBrowser } from '@client/yield-to-browser';
import { PROGRAM_IDS, RENT_SYSVAR } from '@core/constants';
import { covers, walletRentMinimum } from '@core/funding';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from '../support/consent';
import { planBatches } from '@core/batch-planner';
import { classifyTokenAccount, countAccounts, type MintRead, type WalletReading } from '@core/wallet-reading';
import { assembleV0, base58Of32Bytes, closeAccount, decodeMintData, fromBase64, tokenProgramOf, setComputeUnitLimit, setComputeUnitPrice, toBase64 } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { loadFixture } from '../support/fixtures';
import { BLOCKHASH, USER } from '../support/solana';

const NOTES = new URL('../../.raw-capture/r15-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const used = () => (callCounts() as Record<string, number>)['helius:r15'] ?? 0;

const io = createServerIo('direct', () => undefined);
const counted = { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r15'), io.fetch(input, init)) };
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r15', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r15', io: unused }),
  board: createHealthBoard(),
});
const live = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
const gate = (owner: string, rpc: RpcCall, options: GateOptions = {}) => prepareNextWave(owner, { rpc, clock, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), random: Math.random, pause: yieldToBrowser }, options);

// ---- the recorded wallet, as a stale reading -----------------------------------------------------------------------------

interface Recorded {
  pubkey: string;
  account: { owner: string; lamports: number | string; data: [string, string] };
}
const recordedAccounts = (['spl', 't22'] as const).flatMap(
  (p) => (JSON.parse(String(loadFixture('helius', `accounts-v2-many-${p}`).response.bodyText)) as { result: { value: { accounts: Recorded[] } } }).result.value.accounts,
);
const recordedOthers = new Map<string, Recorded['account'] | null>();
for (const file of readdirSync(new URL('../fixtures/helius/', import.meta.url))) {
  if (!/^mints-many-\d+\.json$/.test(file)) continue;
  const fixture = loadFixture('helius', file.replace(/\.json$/, ''));
  const addresses = (fixture.provenance.requestBody as { params: [string[]] }).params[0];
  const values = (JSON.parse(String(fixture.response.bodyText)) as { result: { value: (Recorded['account'] | null)[] } }).result.value;
  addresses.forEach((a, i) => recordedOthers.set(a, values[i] ?? null));
}

const wire = (a: Recorded['account']) => ({ owner: a.owner, lamports: String(a.lamports), data: a.data });
const bytesOf = (pubkey: string): Uint8Array => fromBase64((recordedAccounts.find((r) => r.pubkey === pubkey) as Recorded).account.data[0]);
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const amountOf = (b: Uint8Array) => view(b).getBigUint64(64, true);

/**
 * `rpc` that answers the first reading of the wallet from `stale` (recorded accounts, some altered); everything after it, the
 * simulations and the re-read included, is the live chain.
 */
function staleFirst(stale: Recorded[]): RpcCall {
  let first = true;
  return async (body) => {
    if (first && body['method'] === 'getTokenAccountsByOwnerV2') {
      const program = body['program'] === 'token' ? PROGRAM_IDS.token : PROGRAM_IDS.token2022;
      return { context: { slot: 1 }, value: { accounts: stale.filter((r) => r.account.owner === program).map((r) => ({ pubkey: r.pubkey, account: wire(r.account) })), paginationKey: null } };
    }
    if (first && body['method'] === 'getMultipleAccounts') return { value: (body['addresses'] as string[]).map((a) => (recordedOthers.get(a) ? wire(recordedOthers.get(a) as Recorded['account']) : null)) };
    first = false; // the estimate comes after the reading
    return live(body);
  };
}
const altered = (pubkey: string, lamports: number | string, change: (data: Uint8Array) => void): Recorded => {
  const original = recordedAccounts.find((r) => r.pubkey === pubkey) as Recorded;
  const data = bytesOf(pubkey);
  change(data);
  return { pubkey, account: { owner: original.account.owner, lamports, data: [toBase64(data), 'base64'] } };
};

const WITHHELD_EMPTY = 'EFMMqv87LykaCF37cAdiSnLcroMfJZAJ4at3Smg1qn84';
const FROZEN = recordedAccounts.find((r) => bytesOf(r.pubkey)[108] === 2 && amountOf(bytesOf(r.pubkey)) > 0n) as Recorded;
const summary = (r: GateResult) =>
  `${r.kind}${r.kind === 'stopped' ? ` ${r.cause} (${r.detail})` : ''}, rebuilds ${r.rebuilds}, left out ${r.leftOut.map((l) => `${l.account.slice(0, 6)}: "${l.reason}"`).join('; ') || 'none'}` +
  (r.kind === 'ready' ? `, bootstrap ${r.bootstrap}, wave ${r.wave.length} tx / ${r.wave.reduce((n, c) => n + c.transaction.accounts.length, 0)} accounts, all pass ${r.wave.every((c) => c.failure === null)}` : '');

describe('R1.5 live: the gate against the real chain', { timeout: 300_000 }, () => {
  it('a plan wrong about two real accounts: both failures are mapped, the wallet is read again and the rebuilt wave passes', async () => {
    // The reading claims the withheld-fee account holds no fee (so no harvest is planned) and the frozen holding is an empty, thawed account.
    const withheld = altered(WITHHELD_EMPTY, 2_039_280, (data) => {
      for (let at = 166; at + 4 <= data.length; at += 4 + view(data).getUint16(at + 2, true)) if (view(data).getUint16(at, true) === 2) view(data).setBigUint64(at + 4, 0n, true);
    });
    const frozen = altered(FROZEN.pubkey, '99999999999', (data) => {
      view(data).setBigUint64(64, 0n, true);
      data[108] = 1;
    });
    const empties = recordedAccounts.filter((r) => r.account.owner === PROGRAM_IDS.token && amountOf(bytesOf(r.pubkey)) === 0n && bytesOf(r.pubkey)[108] === 1).slice(0, 40);
    const seen: unknown[] = [];
    const rpc = staleFirst([frozen, withheld, ...empties]);
    const result = await gate(USER, async (body) => {
      const answer = await rpc(body);
      if (body['method'] === 'simulateTransaction') seen.push((answer as { value: { err: unknown } }).value.err);
      return answer;
    });
    note(`stale plan: simulation errors seen ${JSON.stringify(seen.filter((e) => e !== null))}; ${summary(result)}; calls so far ${used()}`);
    expect(result.kind).toBe('ready');
    expect(result.rebuilds).toBe(1);
    expect(result.leftOut.map((l) => l.account).sort()).toEqual([FROZEN.pubkey, WITHHELD_EMPTY].sort());
    expect(result.kind === 'ready' && result.wave.every((c) => c.failure === null)).toBe(true);
  });

  it('error 17: a burn of the frozen holding, from a reading that thought it thawed', async () => {
    const thawed = altered(FROZEN.pubkey, FROZEN.account.lamports, (data) => {
      data[108] = 1;
    });
    const mint = (recordedOthers.get(toMint(FROZEN.pubkey)) as Recorded['account']).data[0];
    const approval = createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: FROZEN.pubkey as never, mint: toMint(FROZEN.pubkey) as never, rawAmount: amountOf(bytesOf(FROZEN.pubkey)) as never, decimals: fromBase64(mint)[44] as number, program: 'token' });
    // The re-read is answered from the recording too (the account as it really is: frozen), to spend no calls on the whole wallet.
    let reading = 0;
    const real = recordedAccounts.find((r) => r.pubkey === FROZEN.pubkey) as Recorded;
    const errors: unknown[] = [];
    const rpc: RpcCall = async (body) => {
      if (body['method'] === 'getTokenAccountsByOwnerV2') {
        if (body['program'] === 'token') reading += 1;
        const account = reading === 1 ? thawed : real;
        return { context: { slot: 1 }, value: { accounts: body['program'] === 'token' ? [{ pubkey: account.pubkey, account: wire(account.account) }] : [], paginationKey: null } };
      }
      if (body['method'] === 'getMultipleAccounts' && !(body['addresses'] as string[]).includes(RENT_SYSVAR)) return { value: (body['addresses'] as string[]).map((a) => (recordedOthers.get(a) ? wire(recordedOthers.get(a) as Recorded['account']) : null)) };
      const answer = await live(body);
      if (body['method'] === 'simulateTransaction') errors.push((answer as { value: { err: unknown } }).value.err);
      return answer;
    };
    const result = await gate(USER, rpc, { burns: [consent(approval)] });
    note(`frozen burn: simulation errors ${JSON.stringify(errors)}; ${summary(result)}; calls so far ${used()}`);
    expect(JSON.stringify(errors)).toContain('"Custom":17');
    expect(result).toMatchObject({ kind: 'nothing-to-do', rebuilds: 1 });
    expect(result.leftOut[0]?.reason).toMatch(/froze it/);
  });

  it('low SOL: real public wallets with little SOL, and the fee-payer rule against the live runtime', async () => {
    const candidates = JSON.parse(readFileSync(new URL('../../.raw-capture/r15-candidates.json', import.meta.url), 'utf8')) as string[];
    const answer = (await live({ method: 'getMultipleAccounts', addresses: [RENT_SYSVAR, ...candidates.slice(0, 99)] })) as { value: ({ owner: string; lamports: string; data: [string, string] } | null)[] };
    const rent = walletRentMinimum(fromBase64((answer.value[0] as { data: [string, string] }).data[0])) as bigint;
    const wallets = candidates.slice(0, 99).map((address, i) => {
      const row = answer.value[i + 1];
      return { address, lamports: row ? BigInt(row.lamports) : 0n, system: !row || row.owner === PROGRAM_IDS.system };
    });
    const system = wallets.filter((w) => w.system);
    const low = system.filter((w) => w.lamports < 3_000_000n).sort((a, b) => (a.lamports < b.lamports ? -1 : 1));
    note(`rent-exempt minimum of an empty account: ${rent} lamports; candidates ${system.length} wallets, under 0.003 SOL: ${low.length} (balances ${low.map((w) => w.lamports).join(', ')})`);

    // The runtime's rule, on the live chain: a real wallet pays the fee of a close that is not its own (two signers, so the
    // owner is marked as a signer too; simulation only). At 1,000,000 units the priority fee is the price in lamports.
    const target = recordedAccounts.find((r) => r.account.owner === PROGRAM_IDS.token && amountOf(bytesOf(r.pubkey)) === 0n && bytesOf(r.pubkey)[108] === 1) as Recorded;
    const close = closeAccount({ account: target.pubkey, destination: USER, owner: USER, program: 'token' });
    const signedByOwner = { ...close, accounts: close.accounts.map((a, i) => (i === 2 ? { ...a, role: 'readonly-signer' as const } : a)) };
    const seen: { balance: bigint; fee: bigint; err: unknown }[] = [];
    const attempt = async (payer: { address: string; lamports: bigint }, price: bigint) => {
      const tx = assembleV0({ feePayer: payer.address, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: [setComputeUnitLimit(1_000_000), setComputeUnitPrice(price), signedByOwner] });
      const result = (await live({ method: 'simulateTransaction', transaction: tx.base64, accounts: [] })) as { value: { err: unknown } };
      const fee = 10_000n + price;
      seen.push({ balance: payer.lamports, fee, err: result.value.err });
      note(`fee payer ${payer.address.slice(0, 6)}: balance ${payer.lamports}, fee ${fee}, left ${payer.lamports - fee} (minimum ${rent}) -> ${JSON.stringify(result.value.err)}; covers() says ${covers(payer.lamports, fee, rent)}; calls ${used()}`);
    };
    const small = system.filter((w) => w.lamports >= rent).sort((a, b) => (a.lamports < b.lamports ? -1 : 1));
    await attempt(small[0] as (typeof small)[number], 0n); // leaves it under the minimum
    const richer = small.find((w) => w.lamports >= rent + 20_000n) as (typeof small)[number];
    await attempt(richer, richer.lamports - 10_000n - rent); // leaves exactly the minimum
    await attempt(richer, richer.lamports - 10_000n - rent + 1n); // one lamport under

    // The gate itself, on a wallet with no SOL that has something to close, if one is among the candidates.
    let found = false;
    for (const wallet of low.filter((w) => w.lamports === 0n)) {
      if (used() > 34) break;
      const page = (await live({ method: 'getTokenAccountsByOwnerV2', owner: wallet.address, program: 'token' })) as { value: { accounts: { account: { data: [string, string] } }[] } };
      const empty = page.value.accounts.filter((a) => amountOf(fromBase64(a.account.data[0])) === 0n).length;
      note(`  ${wallet.address.slice(0, 6)} (no SOL): ${page.value.accounts.length} Token accounts, ${empty} empty; calls ${used()}`);
      if (empty === 0) continue;
      const result = await gate(wallet.address, live);
      note(`  gate on ${wallet.address}: ${summary(result)}${result.kind === 'needs-sol' ? ` -- "${result.explanation}"` : ''}; calls ${used()}`);
      found = true;
      break;
    }
    if (!found) note(`  no wallet without SOL but with an empty Token account found before the call budget; calls ${used()}`);

    // The rule as coded must say what the runtime said.
    expect(seen.map((x) => covers(x.balance, x.fee, rent))).toEqual(seen.map((x) => x.err === null));
  });
});

describe('R1.5 live: the planned transaction with a low-SOL fee payer', { timeout: 60_000 }, () => {
  it("the wallet's smallest planned transaction (a second signer would push a full one over the size limit), paid by a real wallet at the minimum (refused) and by one a little above it (runs)", async () => {
    const mintRead = (m: string): MintRead => {
      const row = recordedOthers.get(m);
      const program = row ? tokenProgramOf(row.owner) : null;
      const decoded = row && program ? decodeMintData(fromBase64(row.data[0]), program) : null;
      return decoded?.ok ? { ok: true, mint: decoded.value } : { ok: false, reason: 'missing' };
    };
    const accounts = recordedAccounts.map((r) => classifyTokenAccount({ pubkey: r.pubkey, program: r.account.owner === PROGRAM_IDS.token ? 'token' : 'token-2022', chain: { owner: r.account.owner, lamports: BigInt(r.account.lamports), data: fromBase64(r.account.data[0]) }, wallet: USER, mintRead, nowMs: Date.now() }));
    const reading = { owner: USER, ownerKind: 'wallet', solLamports: null, readAt: Date.now(), accounts, pages: [], consistent: true, duplicates: 0, counts: countAccounts(accounts), notices: [] } as unknown as WalletReading;
    const first = planBatches({ reading, priorityEstimate: 10_000 }).closes.at(-1);
    if (!first) throw new Error('no plan');
    const instructions = first.instructions.map((i) => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER && a.role === 'readonly-signer' ? a : a.address === USER && i.data[0] === 9 ? { ...a, role: 'writable-signer' as const } : a)) }));
    for (const payer of ['HH4DbC', 'B1RKBd']) {
      const address = (JSON.parse(readFileSync(new URL('../../.raw-capture/r15-candidates.json', import.meta.url), 'utf8')) as string[]).find((a) => a.startsWith(payer)) as string;
      const tx = assembleV0({ feePayer: address, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
      const result = (await live({ method: 'simulateTransaction', transaction: tx.base64, accounts: [] })) as { value: { err: unknown } };
      note(`the plan's smallest transaction (${first.accounts.length} closes, ${tx.size} bytes) paid by ${payer}: ${JSON.stringify(result.value.err)}; calls ${used()}`);
      expect(result.value.err === null).toBe(payer === 'B1RKBd');
    }
  });
});

function toMint(pubkey: string): string {
  return base58Of32Bytes(bytesOf(pubkey).subarray(0, 32));
}
