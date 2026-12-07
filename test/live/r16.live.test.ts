// R1.6 live (test:live): the 900-byte plan of a real wallet simulated through our /api/rpc route and Helius client, and one of its
// transactions again as a guarding wallet would return it: the compute limit raised and real Lighthouse assertions appended (bytes
// taken from public mainnet transactions, test/signed.test.ts). The plan is made from the recorded reading; every account it writes
// is read again first. Nothing is signed by the wallet or sent: the relay is run with a send that only records, on the same
// transaction rebuilt for a published RFC 8032 test key. Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to
// .raw-capture/r16-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r16
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { checkPlan, checkTransaction, readRows, writableOf } from '@client/plan-check';
import { planBatches, raisedUnitLimit, type PlannedTransaction } from '@core/batch-planner';
import { analyzeAccount } from '@core/closability';
import { BATCH, LIGHTHOUSE } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from '../support/consent';
import { blameOf } from '@core/simulation-failure';
import { assembleV0, checkSignedAgainstPrepared, decodeTransaction, fromBase64, setComputeUnitLimit, toBase64, type InstructionSpec } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';
import { sendInput } from '@server/api/inputs';
import { relayTransaction } from '@server/relay-guard';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { readRecorded } from '../support/reader';
import { signerAddress, signWith } from '../support/signing';
import { BLOCKHASH, USER } from '../support/solana';

const NOTES = new URL('../../.raw-capture/r16-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const used = () => (callCounts() as Record<string, number>)['helius:r16'] ?? 0;

const io = createServerIo('direct', () => undefined);
const counted = { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r16'), io.fetch(input, init)) };
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r16', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r16', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

const hex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
/** Real instruction data (see test/signed.test.ts for the signatures it is from). */
const PAYER_GUARD = hex('06040203000001000000000000000000');
const PAYER_BALANCE_GUARD = hex('06040300bcad5600000000000403000001000000000000000000');
const TOKEN_GUARD = hex('0a040402b0a6170000000000040300000600000000000000000508');

const approve = (a: TokenAccount) => consent(createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: a.address, mint: a.mint as NonNullable<TokenAccount['mint']>, rawAmount: a.amount as NonNullable<TokenAccount['amount']>, decimals: a.decimals as number, program: a.program }));
const assemble = (instructions: readonly InstructionSpec[], feePayer: string) => assembleV0({ feePayer, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });

describe('R1.6 live: the 900-byte plan, and a guarded transaction', { timeout: 300_000 }, () => {
  it('every transaction of the 900-byte plan simulates, keeps its headroom and passes verifyClosePlan', async () => {
    const { reading } = await readRecorded('many');
    const burnable = reading.accounts.filter((a) => analyzeAccount(a).closability.kind === 'burn-close');
    const t22 = burnable.filter((a) => a.program === 'token-2022').slice(0, 12);
    const sample = [...t22, ...burnable.filter((a) => a.program === 'token').slice(0, 20 - t22.length)];
    const plan = planBatches({ reading, burns: sample.map(approve), nowMs: 0, priorityEstimate: 10_000 });
    const checked = await checkPlan(plan, { rpc });
    const all = checked.map((c) => c.transaction);
    note(`plan: ${plan.closes.length} close + ${plan.burns.length} burn+close = ${all.length} transactions, ${plan.totals.accounts} accounts, waves ${plan.waves.map((w) => w.length).join('+')}`);
    note(`sizes ${all.map((t) => t.size).join(',')} bytes; units used/limit ${checked.map((c) => `${c.unitsUsed}/${c.transaction.computeUnitLimit}`).join(' ')}; raised limits ${checked.filter((c) => c.limitRaised).length}`);
    note(`passed ${checked.filter((c) => c.failure === null).length}/${checked.length}${checked.filter((c) => c.failure).map((c) => ` FAIL ${c.failure?.kind} ${c.failure?.detail}`).join('')}; net ${plan.totals.netLamports} lamports; calls ${used()}`);
    expect(checked.filter((c) => c.failure !== null)).toEqual([]);
    expect(all.every((t) => t.size <= BATCH.planningLimitBytes)).toBe(true);
  });
});

// The recorded reading is hours old and the wallet is a live one: the run of 2026-12-07 found one account of the plan holding tokens
// again (custom 11 at one transaction of 18). This repairs that transaction the way the gate would, and then guards it.
describe('R1.6 live: a changed account, and the repaired transaction as a guarding wallet returns it', { timeout: 120_000 }, () => {
  let planned: PlannedTransaction;
  let watched: string;

  it('the failure is mapped to the account that changed, and the transaction without it passes', async () => {
    const { reading } = await readRecorded('many');
    const plan = planBatches({ reading, priorityEstimate: 10_000 });
    const failing = plan.closes.find((t) => t.accounts[0]?.address.startsWith('9DpsFA')) as PlannedTransaction;
    const blame = blameOf({ InstructionError: [17, { Custom: 11 }] }, failing.instructions);
    if (blame.kind !== 'accounts') throw new Error('not mapped');
    const changed = blame.accounts[0] as string;
    const rows = await readRows(rpc, writableOf([failing]));
    const row = rows.get(changed);
    const amount = row ? new DataView(fromBase64(row.data[0]).buffer).getBigUint64(64, true) : null;
    const repaired = planBatches({ reading: { ...reading, accounts: failing.accounts }, priorityEstimate: 10_000, leaveOut: new Set([changed]) }).closes[0] as PlannedTransaction;
    const checked = await checkTransaction(rpc, repaired, 10_000, rows);
    note(`changed account ${changed}: holds ${amount} now (empty when recorded); without it ${repaired.accounts.length} closes, ${repaired.size} bytes, units ${checked.unitsUsed}/${repaired.computeUnitLimit}: ${checked.failure ? `FAIL ${checked.failure.detail}` : 'pass'}; calls ${used()}`);
    expect(amount === null || amount > 0n).toBe(true);
    expect(checked.failure).toBeNull();
    planned = repaired;
    const inPlan = new Set([...plan.closes, ...plan.burns].flatMap((t) => t.accounts.map((a) => a.address)));
    // A classic holding that no transaction of the plan touches, for the token-account assertion.
    watched = reading.accounts.find((a) => a.program === 'token' && !inPlan.has(a.address) && (a.amount ?? 0n) >= 1_550_000n && a.delegate === null && !a.frozen)?.address as string;
  });

  it('as a guarding wallet returns it (limit raised, three real assertions appended) it runs, and both our checks accept it', async () => {
    const raised = raisedUnitLimit(planned.computeUnitLimit);
    const guard = (data: Uint8Array, account: string): InstructionSpec => ({ programId: LIGHTHOUSE.programId, accounts: [{ address: account, role: 'readonly' }], data });
    const guardedFor = (user: string, list: readonly InstructionSpec[]) => [setComputeUnitLimit(raised), ...list.slice(1), guard(PAYER_GUARD, user), guard(PAYER_BALANCE_GUARD, user), guard(TOKEN_GUARD, watched)];

    const prepared = assemble(planned.instructions, USER);
    const guarded = assemble(guardedFor(USER, planned.instructions), USER);
    note(`guarded: ${planned.accounts.length} closes, ${prepared.size} -> ${guarded.size} bytes (+${guarded.size - prepared.size}), limit ${planned.computeUnitLimit} -> ${raised}`);
    // Our own simulation route serves only what this app builds, so it refuses the guarded bytes (before any upstream call).
    await expect(rpc({ method: 'simulateTransaction', transaction: guarded.base64, accounts: [] })).rejects.toMatchObject({ apiCode: 'rejected' });

    expect(checkSignedAgainstPrepared(decodeTransaction(prepared.bytes), decodeTransaction(guarded.bytes), planned.purpose)).toEqual({ ok: true });

    // The same for the published test key, signed, through the relay with a send that only records.
    const signer = signerAddress('one');
    const asSigner = planned.instructions.map((i) => ({ ...i, accounts: i.accounts.map((a) => (a.address === USER ? { ...a, address: signer } : a)) }));
    const sent: string[] = [];
    await relayTransaction(
      sendInput.parse({ purpose: 'close', user: signer, prepared: assemble(asSigner, signer).base64, transaction: toBase64(signWith('one', assemble(guardedFor(signer, asSigner), signer).bytes)), plan: { closes: planned.plan.closes, burns: [], harvests: [] } }),
      { readAccounts: async () => [], send: async (base64) => (sent.push(base64), 'not-sent') },
    );
    note(`client comparison ok; relay accepted and would send ${sent.length} transaction (recorded only, never sent)`);
    expect(sent).toHaveLength(1);

    // The chain runs it: simulated by the upstream client directly, as the wallet's own RPC would.
    const direct = createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted });
    const result = (await direct.call('simulateTransaction', [guarded.base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])) as { value: { err: unknown; unitsConsumed?: number; logs?: string[] | null } };
    const lighthouse = (result.value.logs ?? []).filter((l) => l.startsWith(`Program ${LIGHTHOUSE.programId} consumed`)).map((l) => l.split(' ')[3]);
    note(`guarded simulation: err ${JSON.stringify(result.value.err)}, units ${result.value.unitsConsumed} of ${raised}; the three assertions used ${lighthouse.join(',')} units; without them the plan's limit was ${planned.computeUnitLimit}; calls ${used()}`);
    if (result.value.err !== null) note(`logs: ${(result.value.logs ?? []).slice(-6).join(' | ')}`);
    expect(result.value.err).toBeNull();
  });
});
