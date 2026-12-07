// R1.2 live acceptance (test:live): the analysis of a real wallet's accounts, proven by simulation through our own /api/rpc route and
// Helius client. Transactions are built with the R0.6 builders, checked with verifyClosePlan and simulated; nothing is signed or
// sent. Burn approvals here are stand-ins for the burn gate (R3.4). The account list comes from the recorded reading of the wallet;
// every account used is read again first, and analysed again from those bytes. Also the carry-over probes of the deployed
// Token-2022 program. Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to .raw-capture/r12-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r12
import { appendFileSync, readdirSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { analyzeAccount } from '@core/closability';
import { BATCH, PROGRAM_IDS } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { createGateApproved } from '@core/gate-factory';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, burnChecked, clientTerms, closeAccount, decodeMintData, decodeTransaction, fromBase64, tokenProgramOf, verifyClosePlan, type InstructionSpec } from '@core/solana';
import type { StateMap } from '@core/solana';
import { displayAmount } from '@core/ui-amount';
import { classifyTokenAccount, type MintRead, type RawChainAccount } from '@core/wallet-reading';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { spend } from '../../scripts/lib/fixture-io.mjs';
import { loadFixture } from '../support/fixtures';
import { readRecorded } from '../support/reader';
import { BLOCKHASH, USER } from '../support/solana';

const NOTES = new URL('../../.raw-capture/r12-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const SUSD = 'susdabGDNbhrnCa6ncrYo81u4s9GM8ecK2UwMyZiq4X';

const io = createServerIo('direct', () => undefined);
const counted = { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r12'), io.fetch(input, init)) };
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r12', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r12', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

interface Wire {
  readonly owner: string;
  readonly lamports: string;
  readonly data: [string, string];
}
interface Simulated {
  readonly err: unknown;
  readonly logs: readonly string[];
  readonly accounts: readonly (Wire | null)[] | null;
}

async function simulate(instructions: readonly InstructionSpec[], accounts: readonly string[] = []) {
  const assembled = assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
  expect(assembled.size).toBeLessThanOrEqual(BATCH.planningLimitBytes);
  const result = (await rpc({ method: 'simulateTransaction', transaction: assembled.base64, accounts })) as { value: Simulated };
  return { ...result.value, accounts: result.value.accounts ?? null, assembled };
}

const toChain = (a: Wire): RawChainAccount => ({ owner: a.owner, lamports: BigInt(a.lamports), data: fromBase64(a.data[0]) });
const stateMap = (addresses: readonly string[], rows: readonly (Wire | null)[]): StateMap =>
  new Map(addresses.map((address, i) => {
    const row = rows[i];
    return [address, row ? accountStateFromRaw({ address, lamports: BigInt(row.lamports), owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null];
  }));

/** The mint bytes recorded with the wallet. */
function recordedMints(): Map<string, MintRead> {
  const out = new Map<string, MintRead>();
  for (const file of readdirSync(new URL('../fixtures/helius/', import.meta.url))) {
    if (!/^mints-many-\d+\.json$/.test(file)) continue;
    const fixture = loadFixture('helius', file.replace(/\.json$/, ''));
    const addresses = (fixture.provenance.requestBody as { params: [string[]] }).params[0];
    const values = (JSON.parse(String(fixture.response.bodyText)) as { result: { value: ({ owner: string; data: [string, string] } | null)[] } }).result.value;
    addresses.forEach((address, i) => {
      const row = values[i];
      const program = row ? tokenProgramOf(row.owner) : null;
      if (!row || program === null) return;
      const decoded = decodeMintData(fromBase64(row.data[0]), program);
      if (decoded.ok) out.set(address, { ok: true, mint: decoded.value });
    });
  }
  return out;
}

interface Chosen {
  closes: TokenAccount[];
  burnT22: TokenAccount[];
  burnSpl: TokenAccount[];
  frozen: TokenAccount;
  withheldEmpty: TokenAccount;
  withheldHeld: TokenAccount;
}
let chosen: Chosen;
let pre: Map<string, Wire | null>;

const closeOf = (a: TokenAccount) => closeAccount({ account: a.address, destination: USER, owner: USER, program: a.program });
const burnOf = (a: TokenAccount) => burnChecked({ account: a.address, mint: a.mint as string, authority: USER, amount: a.amount as bigint, decimals: a.decimals as number, program: a.program });
const withheld = (a: TokenAccount) => a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n);
const blockedBy = (a: TokenAccount, reason: string) => {
  const c = analyzeAccount(a).closability;
  return c.kind === 'blocked' && c.reasons.includes(reason as never);
};

describe('R1.2 live: the outcomes of a real wallet, proven by simulation', { timeout: 300_000 }, () => {
  beforeAll(async () => {
    const { reading } = await readRecorded('many');
    const of = (predicate: (a: TokenAccount) => boolean) => reading.accounts.filter(predicate);
    // Accounts with withheld fees need a harvest first (R1.3, r13.live.test.ts); here they are tried without one.
    const kind = (a: TokenAccount) => (withheld(a) ? 'withheld' : analyzeAccount(a).closability.kind);
    const hooked = (a: TokenAccount) => a.accountExtensions.some((e) => e.kind === 'transferHookAccount');
    const nonTransferable = of((a) => a.condition.kind === 'non-transferable').slice(0, 1); // legality only: the app keeps it (0 decimals)
    const t22 = of((a) => a.program === 'token-2022' && kind(a) === 'burn-close').sort((a, b) => Number(hooked(b)) - Number(hooked(a)));
    const wanted = {
      closes: of((a) => kind(a) === 'close'),
      burnT22: [...nonTransferable, ...t22].slice(0, BATCH.maxBurnClosePairsPerTransaction),
      burnSpl: of((a) => a.program === 'token' && kind(a) === 'burn-close').slice(0, BATCH.maxBurnClosePairsPerTransaction),
      frozen: of((a) => blockedBy(a, 'frozen-with-balance'))[0] as TokenAccount,
      withheldEmpty: of((a) => withheld(a) && a.amount === 0n)[0] as TokenAccount,
      withheldHeld: of((a) => withheld(a) && a.amount !== 0n)[0] as TokenAccount,
    };
    const all = [...wanted.closes, ...wanted.burnT22, ...wanted.burnSpl, wanted.frozen, wanted.withheldEmpty, wanted.withheldHeld];
    const mintsNeeded = [...wanted.burnT22, ...wanted.burnSpl, wanted.frozen, wanted.withheldEmpty, wanted.withheldHeld].map((a) => a.mint as string);
    const addresses = [...new Set([USER, ...all.map((a) => a.address as string), ...mintsNeeded])];
    pre = new Map();
    for (let i = 0; i < addresses.length; i += 100) {
      const chunk = addresses.slice(i, i + 100);
      const result = (await rpc({ method: 'getMultipleAccounts', addresses: chunk })) as { value: (Wire | null)[] };
      chunk.forEach((address, n) => pre.set(address, result.value[n] ?? null));
    }
    // Analyse again from what the chain says now.
    const mints = recordedMints();
    const fresh = (a: TokenAccount): TokenAccount => {
      const row = pre.get(a.address);
      if (!row) throw new Error(`account ${a.address} is gone since it was recorded`);
      return classifyTokenAccount({ pubkey: a.address, program: a.program, chain: toChain(row), wallet: USER, mintRead: (m) => mints.get(m) ?? { ok: false, reason: 'missing' }, nowMs: Date.now() });
    };
    chosen = {
      closes: wanted.closes.map(fresh),
      burnT22: wanted.burnT22.map(fresh),
      burnSpl: wanted.burnSpl.map(fresh),
      frozen: fresh(wanted.frozen),
      withheldEmpty: fresh(wanted.withheldEmpty),
      withheldHeld: fresh(wanted.withheldHeld),
    };
    note(`fresh pre-state: ${addresses.length} accounts; closes ${chosen.closes.length} (token-2022 ${chosen.closes.filter((a) => a.program === 'token-2022').length}, frozen ${chosen.closes.filter((a) => a.frozen).length}), burn samples ${chosen.burnT22.length} token-2022 + ${chosen.burnSpl.length} spl`);
  });

  it('every account the analysis calls closable closes, in batches that pass verifyClosePlan', async () => {
    expect(chosen.closes.filter((a) => analyzeAccount(a).closability.kind !== 'close')).toEqual([]);
    let batches = 0;
    let closed = 0;
    let lamports = 0n;
    const sizes: number[] = [];
    for (let i = 0; i < chosen.closes.length; i += BATCH.maxClosesPerTransaction) {
      const batch = chosen.closes.slice(i, i + BATCH.maxClosesPerTransaction);
      const addresses = [USER, ...batch.map((a) => a.address as string)];
      const sim = await simulate(batch.map(closeOf), addresses);
      expect(sim.err, `batch ${batches + 1}: ${sim.logs.slice(-3).join(' | ')}`).toBeNull();
      const before = stateMap(addresses, addresses.map((a) => pre.get(a) ?? null));
      const plan = clientTerms({ user: USER, closes: batch.map((a) => ({ account: a.address as string, program: a.program })), burns: [] });
      expect(verifyClosePlan(decodeTransaction(sim.assembled.bytes), 'close', plan, before, stateMap(addresses, sim.accounts ?? []), { maxBytes: BATCH.planningLimitBytes })).toEqual({ ok: true });
      batches += 1;
      closed += batch.length;
      lamports += batch.reduce((n, a) => n + (a.lamports ?? 0n), 0n);
      sizes.push(sim.assembled.size);
    }
    note(`close: ${closed} accounts in ${batches} batches, all simulate and pass verifyClosePlan; largest ${Math.max(...sizes)} bytes; ${lamports} lamports returned`);
  });

  for (const which of ['burnT22', 'burnSpl'] as const) {
    it(`burn then close: the ${which === 'burnT22' ? 'Token-2022' : 'SPL'} sample simulates and passes verifyClosePlan`, async () => {
      const batch = chosen[which];
      const addresses = [...new Set([USER, ...batch.map((a) => a.address as string), ...batch.map((a) => a.mint as string)])];
      const sim = await simulate(batch.flatMap((a) => [burnOf(a), closeOf(a)]), addresses);
      expect(sim.err, sim.logs.slice(-3).join(' | ')).toBeNull();
      const burns = batch.map((a) => createGateApproved({ account: a.address, mint: a.mint as NonNullable<TokenAccount['mint']>, rawAmount: a.amount as NonNullable<TokenAccount['amount']>, decimals: a.decimals as number, program: a.program }));
      const plan = clientTerms({ user: USER, closes: batch.map((a) => ({ account: a.address as string, program: a.program })), burns });
      const verdict = verifyClosePlan(decodeTransaction(sim.assembled.bytes), 'burn-close', plan, stateMap(addresses, addresses.map((a) => pre.get(a) ?? null)), stateMap(addresses, sim.accounts ?? []), { maxBytes: BATCH.planningLimitBytes });
      expect(verdict).toEqual({ ok: true });
      note(`${which}: ${batch.length} pairs ok, ${sim.assembled.size} bytes; hooked ${batch.filter((a) => a.accountExtensions.some((e) => e.kind === 'transferHookAccount')).length}, non-transferable ${batch.filter((a) => a.condition.kind === 'non-transferable').length}`);
    });
  }

  it('these really fail: frozen (custom 17), and without a harvest a withheld fee, empty and funded (custom 35)', async () => {
    const frozen = await simulate([burnOf(chosen.frozen), closeOf(chosen.frozen)]);
    const empty = await simulate([closeOf(chosen.withheldEmpty)]);
    const held = await simulate([burnOf(chosen.withheldHeld), closeOf(chosen.withheldHeld)]);
    note(`blocked: frozen burn+close ${JSON.stringify(frozen.err)}; withheld empty close ${JSON.stringify(empty.err)}; withheld funded burn+close ${JSON.stringify(held.err)}`);
    expect(JSON.stringify(frozen.err)).toBe('{"InstructionError":[0,{"Custom":17}]}');
    expect(JSON.stringify(empty.err)).toBe('{"InstructionError":[0,{"Custom":35}]}');
    expect(JSON.stringify(held.err)).toBe('{"InstructionError":[1,{"Custom":35}]}');
  });

});

describe('R1.1 carry-overs live: the deployed Token-2022 program', { timeout: 120_000 }, () => {
  it("interest-bearing amounts: the deployed program's own conversion equals ours (to the nearest, not cut)", async () => {
    const amounts = Array.from({ length: 8 }, (_, i) => 1_000_000n + BigInt(i)); // consecutive: their fractions step by the factor's
    const ask = (amount: bigint): InstructionSpec => {
      const data = new Uint8Array(9);
      data[0] = 23; // AmountToUiAmount
      new DataView(data.buffer).setBigUint64(1, amount, true);
      return { programId: PROGRAM_IDS.token2022, accounts: [{ address: SUSD, role: 'readonly' }], data };
    };
    const sim = await simulate(amounts.map(ask), [SUSD]);
    expect(sim.err, sim.logs.slice(-3).join(' | ')).toBeNull();
    const row = sim.accounts?.[0];
    if (!row) throw new Error('no mint state returned');
    const mint = decodeMintData(fromBase64(row.data[0]), 'token-2022');
    if (!mint.ok) throw new Error('mint did not decode');
    expect(mint.value.extensions.some((e) => e.kind === 'interestBearing')).toBe(true);
    const program = sim.logs.filter((l) => l.startsWith(`Program return: ${PROGRAM_IDS.token2022} `)).map((l) => Buffer.from(l.split(' ')[3] ?? '', 'base64').toString('utf8'));
    const ours = (now: number) => amounts.map((a) => displayAmount(a, mint.value.decimals, mint.value.extensions, now)?.value.toFixed());
    const offset = Array.from({ length: 241 }, (_, i) => i - 120).find((s) => JSON.stringify(ours(Date.now() + s * 1000)) === JSON.stringify(program));
    const rate = mint.value.extensions.find((e) => e.kind === 'interestBearing');
    // Asking for 1,000 times the amount shows the next three places: where they are 500 or more, cutting and rounding differ.
    const roundsUp = amounts.filter((a) => BigInt(displayAmount(a * 1000n, mint.value.decimals, mint.value.extensions, Date.now())?.value.toFixed(mint.value.decimals).replace('.', '') ?? '0') % 1000n >= 500n).length;
    note(`interest-bearing ${SUSD}: rate ${rate?.kind === 'interestBearing' ? rate.currentRate : '?'} bps, decimals ${mint.value.decimals}; program ${program.join(' ')}; ours now ${ours(Date.now()).join(' ')}; equal ${offset !== undefined}; amounts where cutting would differ: ${roundsUp} of ${amounts.length}`);
    expect(offset).toBeDefined();
    expect(roundsUp).toBeGreaterThan(0);
  });

  it.each([
    ['PermissionedBurnExtension', 46],
    ['ConfidentialMintBurnExtension', 42],
  ])('the deployed program knows the %s instructions', async (name, discriminator) => {
    // A bare discriminator: the program logs which instruction family it is and then refuses the empty arguments.
    const sim = await simulate([{ programId: PROGRAM_IDS.token2022, accounts: [{ address: SUSD, role: 'readonly' }], data: Uint8Array.of(discriminator) }]);
    note(`probe ${name}: err ${JSON.stringify(sim.err)}; logged ${sim.logs.some((l) => l === `Program log: Instruction: ${name}`)}`);
    expect(sim.logs).toContain(`Program log: Instruction: ${name}`);
  });
});
