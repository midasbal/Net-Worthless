// R4.1 live (test:live): the carry-over's on-chain check and the close-empty plan, through our own /api/rpc route and Helius client.
// Nothing is signed by a wallet or sent. At most 12 Helius requests in all, counted. Notes (no key, no URL) go to
// .raw-capture/r41-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r41
import { appendFileSync } from 'node:fs';

// eslint-disable-next-line no-restricted-imports -- derives Raydium's authority from its program and seed, to compare with the chain
import { address, getProgramDerivedAddress } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import { createCloseController } from '@client/action-controller';
import { createRpcCall, type RpcCall } from '@client/account-reader';
import { createExecutor } from '@client/executor';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import { closedAccountsOf, computeBudgetOf, decodeMintData, decodeTransaction, fromBase64, tokenProgramOf } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { readerOver, recordedAnswers, WALLETS } from '../support/reader';
import { registryDouble, walletDouble, type SignRequest } from '../support/wallet-double';

const NOTES = new URL('../../.raw-capture/r41-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const used = () => (callCounts() as Record<string, number>)['helius:r41'] ?? 0;

const io = createServerIo('direct', () => undefined);
/** What one upstream request is for, from its own body. Never the URL: the key is in it. */
function purposeOf(body: { method: string; params: unknown[] }): string {
  if (body.method === 'getPriorityFeeEstimate') return 'the priority price the plan is built with';
  if (body.method === 'getMultipleAccounts') return `${(body.params[0] as string[]).length} accounts as they are now`;
  if (body.method !== 'simulateTransaction') return 'other';
  const closes = closedAccountsOf(decodeTransaction(fromBase64(body.params[0] as string)));
  return `simulating ${closes.length} closes from ${closes[0]?.slice(0, 6)}`;
}
// Every request that leaves for Helius is written down here, a client's own retry included.
const counted = {
  ...io,
  fetch: async (input: string | URL, init?: RequestInit) => {
    const number = spend('helius:r41');
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const line = `request ${number}: ${body.method}, ${purposeOf(body)}`;
    try {
      const response = await io.fetch(input, init);
      note(`${line}: HTTP ${response.status}`);
      return response;
    } catch (error) {
      note(`${line}: no response (${(error as Error).name})`);
      throw error;
    }
  },
};
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  // Only what our own route refused or could not serve.
  log: (line) => {
    if (line.status !== 200) note(`  route: ${JSON.stringify(line)}`);
  },
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r41', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r41', io: unused }),
  board: createHealthBoard(),
});
const live = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

// Raydium's AMM v4 program id (docs.raydium.io, developers/addresses) and the authority seed in its source
// (raydium-io/raydium-amm, program/src/processor.rs, AUTHORITY_AMM). Its docs do not print the authority itself.
const RAYDIUM_AMM_V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const CBDV = 'CBdvRhWn5uUGVjnaEvfqrPLu7e5CzDS2V74k56oi9Zkd';

describe('who can mint CBdvRh', () => {
  it('Raydium AMM v4’s authority, derived from its own program and seed, read from the chain now', async () => {
    const [derived] = await getProgramDerivedAddress({ programAddress: address(RAYDIUM_AMM_V4), seeds: ['amm authority'] });
    const answer = (await live({ method: 'getMultipleAccounts', addresses: [CBDV, RAYDIUM_AMM_V4] })) as { value: ({ owner: string; data: [string, string] } | null)[] };
    const [mint, program] = answer.value;
    const decoded = decodeMintData(fromBase64(mint!.data[0]), tokenProgramOf(mint!.owner)!);
    if (!decoded.ok) throw new Error(decoded.reason);
    const { mintAuthority, mintByProgram, supply, decimals } = decoded.value;
    note(`${new Date().toISOString()} ${CBDV}: mint authority ${mintAuthority} (program address ${mintByProgram}), supply ${supply}, decimals ${decimals}`);
    note(`derived from ${RAYDIUM_AMM_V4} with "amm authority": ${derived}; equal ${derived === mintAuthority}; the program account's owner ${program?.owner}`);
    note(`Helius requests ${used()}`);
    expect(mintAuthority).toBe(derived);
  });
});

describe('the close-empty plan for 4mAeCB, up to the wallet\u2019s request', () => {
  it('reads from the recording, checks and simulates against the chain now, and stops when the wallet declines', async () => {
    const owner = WALLETS.many;
    const recorded = readerOver(recordedAnswers('many'));
    const asked = new Map<string, Promise<unknown>>();
    const simulations: string[] = [];
    const rpc: RpcCall = async (body) => {
      const method = String(body['method']);
      // The wallet's accounts and mints are the R1.1 recording; no request is signed, so a stand-in blockhash is enough.
      if (method === 'getTokenAccountsByOwnerV2') return recorded.rpc(body);
      if (method === 'getLatestBlockhash') return { value: { blockhash: '1'.repeat(32), lastValidBlockHeight: 1 } };
      if (method === 'getMultipleAccounts') {
        try {
          return await recorded.rpc(body);
        } catch {
          // not a recorded read: the rows taken just before simulating
        }
      }
      // The check made again at confirmation asks the same things, and is answered with what the chain said at review.
      const key = JSON.stringify(body);
      if (!asked.has(key)) {
        // Every request is written down as it ends, so that a run which stops short still says where and why.
        const answer = live(body).then(
          (result) => {
            const value = (result as { value?: { err?: unknown; unitsConsumed?: number } }).value;
            const said = method === 'simulateTransaction' ? `${JSON.stringify(value?.err)}/${value?.unitsConsumed}` : 'answered';
            if (method === 'simulateTransaction') simulations.push(said);
            note(`  ${method}: ${said} (Helius requests ${used()})`);
            return result;
          },
          (error: unknown) => {
            asked.delete(key);
            note(`  ${method}: failed, ${(error as { apiCode?: string }).apiCode ?? (error as Error).name} (Helius requests ${used()})`);
            throw error;
          },
        );
        asked.set(key, answer);
      }
      return asked.get(key)!;
    };

    let requested: readonly SignRequest[] = [];
    const wallet = walletDouble({ addresses: [owner], sign: (inputs) => ((requested = inputs), Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const session = createWalletSession(registryDouble([wallet.wallet]).registry);
    await session.connect('Phantom', owner);
    const deps = { rpc, clock, session, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), random: Math.random, pause: yieldToBrowser };
    const executor = createExecutor({ ...deps, storage: memory(), send: async () => Promise.reject(new Error('nothing may be sent')) });
    const controller = createCloseController({ ...deps, executor });
    const viewed = { address: owner, ownerKind: 'wallet' as const };

    const prepared = await controller.prepare(viewed);
    if (prepared.kind !== 'offer') {
      note(`4mAeCB: ${prepared.kind}: ${prepared.explanation} (Helius requests ${used()})`);
      throw new Error(prepared.explanation);
    }
    const { review } = prepared;
    note(`4mAeCB review: ${review.accounts.length} accounts in ${review.transactions} transactions, ${review.walletRequests} wallet requests; rent ${review.rentLamports}, fees ${review.feeLamports} (at most ${review.maxFeeLamports}), net ${review.netLamports}`);
    note(`button: ${review.button}`);
    for (const line of review.lines) note(`line: ${line}`);
    const reasons = new Map<string, number>();
    for (const l of review.leftOut) reasons.set(l.reason, (reasons.get(l.reason) ?? 0) + 1);
    note(`left out: ${review.leftOut.length} ${JSON.stringify([...reasons])}`);
    note(`simulated at review (error/units): ${simulations.join(' ')}`);

    const result = await controller.confirm(review);
    note(`wallet asked for ${requested.length} transactions; closes ${requested.map((r) => closedAccountsOf(decodeTransaction(r.transaction)).length).join()}; bytes ${requested.map((r) => r.transaction.length).join()}`);
    const budget = computeBudgetOf(decodeTransaction(requested[0]!.transaction));
    note(`first transaction's compute budget: ${JSON.stringify(budget, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`);
    note(`result: ${result.kind}: ${result.explanation}`);
    note(`Helius requests ${used()}`);
    expect([result.kind, wallet.calls.length]).toEqual(['nothing-sent', 1]);
  }, 180_000);
});

