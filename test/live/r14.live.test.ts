// R1.4 live (test:live): the whole of a real wallet planned by the product and every planned transaction simulated and verified
// through our own /api/rpc route and Helius client. Nothing is signed or sent. The burn approvals are stand-ins for the burn gate
// (R3.4) for a sample of 20 burnable holdings. Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to
// .raw-capture/r14-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r14
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { checkPlan, priorityEstimate } from '@client/plan-check';
import { planBatches } from '@core/batch-planner';
import { analyzeAccount } from '@core/closability';
import { BATCH } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from '../support/consent';
import { fromBaseUnits } from '@core/money';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { USER } from '../support/solana';

const NOTES = new URL('../../.raw-capture/r14-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);

/** What the RPC itself says about each simulation: the fee it charged and the account data it loaded. */
const simulated: { fee: number; loaded: number }[] = [];
const io = createServerIo('direct', () => undefined);
const recording = {
  ...io,
  fetch: async (input: string | URL, init?: RequestInit) => {
    spend('helius:r14');
    const response = await io.fetch(input, init);
    const text = await response.text();
    if (String(init?.body).includes('"simulateTransaction"')) {
      const value = (JSON.parse(text) as { result: { value: { fee: number; loadedAccountsDataSize: number } } }).result.value;
      simulated.push({ fee: value.fee, loaded: value.loadedAccountsDataSize });
    }
    return new Response(text, { status: response.status, headers: response.headers });
  },
};
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: recording }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r14', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r14', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

const approve = (a: TokenAccount) => consent(createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: a.address, mint: a.mint as NonNullable<TokenAccount['mint']>, rawAmount: a.amount as NonNullable<TokenAccount['amount']>, decimals: a.decimals as number, program: a.program }));
const sol = (lamports: bigint) => fromBaseUnits(lamports, 9).toFixed();
const withheld = (a: TokenAccount) => a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n);
const hooked = (a: TokenAccount) => a.accountExtensions.some((e) => e.kind === 'transferHookAccount');

describe('R1.4 live: a real wallet planned and every transaction simulated', { timeout: 300_000 }, () => {
  it('every planned transaction simulates, keeps 1.2 x compute headroom and passes verifyClosePlan', async () => {
    const reading = await readWallet(USER, { rpc, clock });
    const burnable = reading.accounts.filter((a) => analyzeAccount(a).closability.kind === 'burn-close');
    // The harvest case and the hooked one first, then 10 more Token-2022 and the rest SPL.
    const rank = (a: TokenAccount) => (withheld(a) ? 4 : 0) + (hooked(a) ? 2 : 0) + (a.program === 'token-2022' ? 1 : 0);
    const t22 = burnable.filter((a) => a.program === 'token-2022').sort((a, b) => rank(b) - rank(a)).slice(0, 12);
    const sample = [...t22, ...burnable.filter((a) => a.program === 'token').slice(0, 20 - t22.length)];
    const estimate = await priorityEstimate(rpc, [USER, ...reading.accounts.slice(0, 19).map((a) => a.address as string)]);
    const plan = planBatches({ reading, burns: sample.map(approve), nowMs: 0, priorityEstimate: estimate });
    const reasons = plan.excluded.reduce<Record<string, number>>((n, e) => ({ ...n, [e.reason]: (n[e.reason] ?? 0) + 1 }), {});
    note(`wallet: ${reading.counts.total} accounts, burnable ${burnable.length}, burn sample ${sample.length} (token-2022 ${t22.length}); priority estimate ${estimate} micro-lamports/CU; sol balance ${reading.solLamports}`);
    note(`plan: ${plan.closes.length} close + ${plan.burns.length} burn+close transactions, waves ${plan.waves.map((w) => w.length).join('+')}, excluded ${JSON.stringify(reasons)}, notices ${plan.notices.length}`);

    const checked = await checkPlan(plan, { rpc });
    checked.forEach((c, i) => {
      const t = c.transaction;
      const rpcSays = simulated[i];
      note(`  #${i + 1} ${t.purpose} ${t.accounts.length} accounts, ${(t.plan.harvests ?? []).length} harvest, ${t.size} B, units ${c.unitsUsed}/${t.computeUnitLimit}, loaded ${rpcSays?.loaded}/${BATCH.loadedAccountsDataLimitBytes}, price ${t.microLamportsPerUnit}, fee ${t.feeLamports} (rpc ${rpcSays?.fee}), rent ${t.rentLamports}, net ${t.netLamports}, ${c.failure ? `FAIL ${c.failure.kind} ${c.failure.detail}` : 'pass'}${c.limitRaised ? ', limit raised' : ''}`);
    });
    const raised = checked.filter((c) => c.limitRaised).length;
    const { totals } = plan;
    const idle = checked.reduce((n, c) => n + (c.transaction.microLamportsPerUnit * BigInt(c.transaction.computeUnitLimit - Math.ceil((c.unitsUsed ?? 0) * 1.2))) / 1_000_000n, 0n);
    note(`totals: ${totals.transactions} transactions, ${totals.accounts} accounts, rent ${sol(totals.rentLamports)} SOL, fees ${sol(totals.feeLamports)} SOL, net ${sol(totals.netLamports)} SOL; passed ${checked.filter((c) => c.failure === null).length}/${checked.length}; limits raised ${raised}; priority paid on units above 1.2 x use: ${idle} lamports; helius calls ${(callCounts() as Record<string, number>)['helius:r14']}`);

    expect(checked.filter((c) => c.failure !== null)).toEqual([]);
    expect(checked).toHaveLength(totals.transactions);
    expect(checked.map((c, i) => simulated[i]?.fee === Number(c.transaction.feeLamports))).not.toContain(false);
    expect(plan.excluded.filter((e) => e.reason === 'costs-more-than-it-returns')).toEqual([]);
  });
});
