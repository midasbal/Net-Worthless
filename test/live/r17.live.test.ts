// R1.7 live (test:live): the confirmation logic over real answers, through our /api/rpc route and Helius client. A confirmed and a
// failed public transaction (found with one discovery call) and a signature that was never sent are put in a run record; the real
// executor resumes it. Then one transaction of a real wallet's plan is simulated with three real assertions BEFORE our
// instructions and the planned limit untouched. Nothing is signed by that wallet and nothing is sent: the executor's send throws.
// Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to .raw-capture/r17-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r17
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { createExecutor } from '@client/executor';
import { planBatches, type PlannedTransaction } from '@core/batch-planner';
import { observe, PENDING, type SignatureStatus } from '@core/confirmation';
import { LIGHTHOUSE, PROGRAM_IDS, WALLET_GUARD_UNITS } from '@core/constants';
import { RECORD_KEY } from '@core/run-record';
import { assembleV0, checkSignedAgainstPrepared, decodeTransaction, signatureOf, type InstructionSpec } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { readRecorded } from '../support/reader';
import { signerAddress, signWith } from '../support/signing';
import { BLOCKHASH, USER } from '../support/solana';
import { HELIUS_ORIGIN } from '@server/upstream-origins';

const NOTES = new URL('../../.raw-capture/r17-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const used = () => (callCounts() as Record<string, number>)['helius:r17'] ?? 0;

const KEY = process.env['HELIUS_API_KEY'] ?? '';
const io = createServerIo('direct', () => undefined);
const counted = { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r17'), io.fetch(input, init)) };
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const unused = createServerIo('framework', () => undefined);
const helius = createHeliusClient({ apiKey: KEY, io: counted });
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius,
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r17', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r17', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

/** The one call outside our allowlist, only to find public signatures. The URL carries the key: no error of it is passed on. */
async function publicSignatures(program: string): Promise<{ signature: string; err: unknown; confirmationStatus: string }[]> {
  spend('helius:r17');
  try {
    const response = await fetch(`${HELIUS_ORIGIN}/?api-key=${KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [program, { limit: 200, commitment: 'confirmed' }] }) });
    return ((await response.json()) as { result: { signature: string; err: unknown; confirmationStatus: string }[] }).result;
  } catch {
    throw new Error('the discovery call failed');
  }
}

/** Signed with a published test key and never sent anywhere: the chain cannot know it. */
const UNKNOWN = signatureOf(signWith('one', assembleV0({ feePayer: signerAddress('one'), blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: [{ programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', accounts: [], data: new TextEncoder().encode('never sent') }] }).bytes));

describe('R1.7 live: what became of real signatures', { timeout: 200_000 }, () => {
  it('confirmed, failed and unknown come out right, and the unknown one is only called expired after a second look', async () => {
    const found = await publicSignatures(PROGRAM_IDS.jupiterV6);
    const ok = found.find((s) => s.err === null)?.signature as string;
    const bad = found.find((s) => s.err !== null);
    expect([typeof ok, typeof bad?.signature]).toEqual(['string', 'string']);

    const recent = ((await rpc({ method: 'getLatestBlockhash' })) as { value: { lastValidBlockHeight: number } }).value;
    const height = (await rpc({ method: 'getBlockHeight' })) as number;
    const statuses = ((await rpc({ method: 'getSignatureStatuses', signatures: [ok, bad?.signature, UNKNOWN] })) as { value: (SignatureStatus | null)[] }).value;
    note(`block height ${height}; latest blockhash valid ${recent.lastValidBlockHeight - height} blocks past it`);
    const decide = (status: SignatureStatus | null, lastValidBlockHeight: number) => observe(PENDING, { status, blockHeight: height, lastValidBlockHeight, nowMs: Date.now() });
    note(`confirmed ${ok}: ${decide(statuses[0] ?? null, height).kind}`);
    note(`failed ${bad?.signature}: ${decide(statuses[1] ?? null, height).kind} ${JSON.stringify(bad?.err)}`);
    note(`never sent: status ${JSON.stringify(statuses[2])}; within validity -> ${JSON.stringify(decide(statuses[2] ?? null, height + 100))}; past it -> may have landed ${(decide(statuses[2] ?? null, height - 1) as { expiredSeenAt: number | null }).expiredSeenAt !== null}`);
    expect(statuses[2]).toBeNull();

    // The same three through the executor's resume, with the real clock: they look like a run left by a closed tab.
    const owner = signerAddress('one');
    const data = new Map<string, string>();
    const pending = (signature: string, n: number) => ({ signature, purpose: 'close', accounts: [`a${n}`], keys: [`a${n}`], lastValidBlockHeight: height - 1, expiredSeenAt: null });
    const held = [pending(ok, 0), pending(bad?.signature as string, 1), pending(UNKNOWN, 2)];
    data.set(RECORD_KEY, JSON.stringify({ version: 1, owners: { [owner]: { planned: ['a0', 'a1', 'a2'], sent: held, pending: held } } }));
    const executor = createExecutor({
      rpc,
      send: () => Promise.reject(new Error('nothing is ever sent here')),
      storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
      session: { sign: () => Promise.reject(new Error('nothing is ever signed here')), mayAct: () => ({ allowed: true }) },
      clock,
      sleep,
      random: Math.random,
      pause: async () => {},
    });
    const startedAt = Date.now();
    const resumed = await executor.resume(owner);
    note(`resume: ${resumed?.transactions.map((t) => t.outcome).join(', ')} after ${Date.now() - startedAt} ms; record left: ${data.size}; calls ${used()}`);
    expect(resumed?.transactions.map((t) => t.outcome)).toEqual(['confirmed', 'failed', 'expired']);
    expect(data.size).toBe(0);
  });
});

const hex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
/** Real instruction data (see test/signed.test.ts for the signatures it is from). */
const PAYER_GUARD = hex('06040203000001000000000000000000');
const PAYER_BALANCE_GUARD = hex('06040300bcad5600000000000403000001000000000000000000');
const TOKEN_GUARD = hex('0a040402b0a6170000000000040300000600000000000000000508');
/** Holds tokens again since the wallet was recorded. */
const CHANGED = 'AF9dJzcFB2HVNXQTvWZ7kim7y9C9UMrQyJkACgLccZJk';

describe('R1.7 live: a wallet that guards in front of our instructions', { timeout: 120_000 }, () => {
  it('fits in the planned limit, and both our checks accept it', async () => {
    const { reading } = await readRecorded('many');
    const plan = planBatches({ reading, priorityEstimate: 10_000, leaveOut: new Set([CHANGED]) });
    const planned = plan.closes[0] as PlannedTransaction;
    const inPlan = new Set([...plan.closes, ...plan.burns].flatMap((t) => t.accounts.map((a) => a.address)));
    const watched = reading.accounts.find((a) => a.program === 'token' && !inPlan.has(a.address) && (a.amount ?? 0n) >= 1_550_000n && a.delegate === null && !a.frozen)?.address as string;
    const guard = (data: Uint8Array, account: string): InstructionSpec => ({ programId: LIGHTHOUSE.programId, accounts: [{ address: account, role: 'readonly' }], data });
    const assemble = (instructions: readonly InstructionSpec[]) => assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
    const prepared = assemble(planned.instructions);
    const guarded = assemble([guard(PAYER_GUARD, USER), guard(PAYER_BALANCE_GUARD, USER), guard(TOKEN_GUARD, watched), ...planned.instructions]);
    expect(checkSignedAgainstPrepared(decodeTransaction(prepared.bytes), decodeTransaction(guarded.bytes), planned.purpose)).toEqual({ ok: true });

    const simulate = async (base64: string) => ((await helius.call('simulateTransaction', [base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])) as { value: { err: unknown; unitsConsumed?: number; logs?: string[] | null } }).value;
    const alone = await simulate(prepared.base64);
    const result = await simulate(guarded.base64);
    const lighthouse = (result.logs ?? []).filter((l) => l.startsWith(`Program ${LIGHTHOUSE.programId} consumed`)).map((l) => l.split(' ')[3]);
    note(`guards first: ${planned.accounts.length} closes, ${prepared.size} -> ${guarded.size} bytes; limit ${planned.computeUnitLimit} (guard room ${WALLET_GUARD_UNITS}) unchanged; ours alone used ${alone.unitsConsumed}, guarded ${result.unitsConsumed}; assertions ${lighthouse.join('+')}; err ${JSON.stringify(result.err)}; calls ${used()}`);
    if (result.err !== null) note(`logs: ${(result.logs ?? []).slice(-6).join(' | ')}`);
    expect(result.err).toBeNull();
    expect(result.unitsConsumed).toBeLessThanOrEqual(planned.computeUnitLimit);
  });
});
