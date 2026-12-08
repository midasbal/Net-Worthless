// R5.1 live (test:live): the receipt reader on three real, already landed mainnet transactions of public wallets that the R1.8 and
// R0.6 recordings hold: two closes, nine burn-and-closes, and a Jupiter swap of 4mAeCB (cbBTC into USDC, not a sale of this app).
// Every figure of the receipt is compared with a second reading taken here, straight from Helius's raw answer. Read only. At most 10
// requests, each written down, never a URL or a key. Notes: .raw-capture/r51-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r51
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { readReceipt } from '@client/receipt-reader';
import type { TransactionReport } from '@core/receipt';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { loadFixture } from '../support/fixtures';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r51-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };

interface Raw {
  meta: { fee: number; err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances: { accountIndex: number; uiTokenAmount: { amount: string } }[]; postTokenBalances: { accountIndex: number; uiTokenAmount: { amount: string } }[] };
  transaction: { message: { accountKeys: { pubkey: string }[] } };
}

describe('the receipt of three landed transactions', () => {
  it('matches the chain figure for figure', async () => {
    note(`\n--- live ${new Date().toISOString()}`);
    const io = createServerIo('direct', () => undefined);
    const raw = new Map<string, Raw>();
    const fetch = async (input: string | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      const number = spend('helius:r51');
      const response = await io.fetch(input, init);
      note(`request ${number}: ${request.method}: HTTP ${response.status}`);
      if (request.method === 'getTransaction') raw.set(String(request.params[0]), ((await response.clone().json()) as { result: Raw }).result);
      return response;
    };
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...io, fetch } }),
      coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r51', io }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r51', io }),
      board: createHealthBoard(),
    });
    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', { ...init, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } })), origin: '' });

    const signatureOf = (name: string) => (loadFixture('helius', name).provenance.requestBody as { params: [string] }).params[0];
    // The owner of each, and what it was for: the fee payer and the accounts the R1.8 and R0.6 recordings name.
    const cases = [
      { name: 'transaction-close', purpose: 'close' as const },
      { name: 'transaction-burn-close', purpose: 'burn-close' as const },
      { name: 'transaction-swap', purpose: 'swap' as const },
    ];
    for (const { name, purpose } of cases) {
      const signature = signatureOf(name);
      const recording = loadFixture('helius', name);
      const recorded = ((recording.response.body ?? JSON.parse(String(recording.response.bodyText))) as { result: Raw }).result;
      const keys = recorded.transaction.message.accountKeys.map((k) => k.pubkey);
      const owner = keys[0]!;
      // What a run would have named: the token accounts closed, or for a swap the one that gave up tokens.
      const gave = (i: number) => BigInt(recorded.meta.preTokenBalances.find((t) => t.accountIndex === i)?.uiTokenAmount.amount ?? '0') - BigInt(recorded.meta.postTokenBalances.find((t) => t.accountIndex === i)?.uiTokenAmount.amount ?? '0');
      const accounts =
        purpose === 'swap'
          ? [keys[recorded.meta.preTokenBalances.map((t) => t.accountIndex).find((i) => gave(i) > 0n && (recorded.meta.preTokenBalances.find((t) => t.accountIndex === i) as { owner?: string }).owner === owner)!]!]
          : keys.filter((_, i) => recorded.meta.preTokenBalances.some((t) => t.accountIndex === i) && recorded.meta.postBalances[i] === 0);
      const report: TransactionReport = { outcome: 'confirmed', purpose, accounts, signature, explanation: '' };
      const receipt = await readReceipt({ owner, transactions: [report], planned: purpose === 'swap' ? [] : accounts, leftOut: [] }, { rpc, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });

      // The second reading, from the raw answer just given.
      const chain = raw.get(signature)!;
      const index = (a: string) => chain.transaction.message.accountKeys.findIndex((k) => k.pubkey === a);
      const lamports = (list: number[], a: string) => BigInt(list[index(a)]!);
      const tokens = (list: Raw['meta']['preTokenBalances'], a: string) => BigInt(list.find((t) => t.accountIndex === index(a))?.uiTokenAmount.amount ?? '0');
      const closed = purpose === 'swap' ? [] : accounts.filter((a) => lamports(chain.meta.postBalances, a) === 0n);
      const second = {
        fee: BigInt(chain.meta.fee),
        net: BigInt(chain.meta.postBalances[0]!) - BigInt(chain.meta.preBalances[0]!),
        gross: closed.reduce((n, a) => n + lamports(chain.meta.preBalances, a), 0n),
        closed: closed.length,
        left: accounts.map((a) => tokens(chain.meta.preTokenBalances, a) - tokens(chain.meta.postTokenBalances, a)).filter((n) => n > 0n).map(String).sort(),
      };
      const entry = receipt.transactions[0]!;
      const first = { fee: receipt.feeLamports, net: receipt.netChangeLamports, gross: receipt.grossReturnedLamports, closed: receipt.closedAccounts, left: [...entry.burned, ...entry.sold].map((t) => String(t.rawAmount)).sort() };
      const text = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? String(x) : x));
      note(`${name} ${signature.slice(0, 12)} (${purpose}, owner ${owner.slice(0, 6)}): receipt ${text(first)}`);
      note(`  from the raw answer ${text(second)}; match ${text(first) === text(second)}; status ${receipt.status}, standing ${entry.standing}, verified ${entry.verified}; undone ${receipt.undone?.length}`);
      note(`  received ${text(entry.received)} quoted ${text(entry.quoted)}`);
      expect(first).toEqual(second);
      expect([entry.verified, entry.standing, receipt.status]).toEqual([true, 'landed', 'complete']);
    }
    note(`Helius requests ${(callCounts() as Record<string, number>)['helius:r51']}`);
  }, 120_000);
});
