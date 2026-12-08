// R1.8 live (test:live): (a) the look before "expired" finds a transaction that landed long before a node's recent status cache:
// through our route the real executor calls it confirmed. What Helius says without the history is only noted: on 2026-12-07 it
// still knew a day-old signature, while api.mainnet-beta.solana.com answered null for the same one without the option. (b) The receipt of a
// public close transaction through our route and Helius client, its two figures held against each other. Nothing is signed or
// sent: the executor's signer and sender throw. Needs HELIUS_API_KEY (read by name). Notes go to .raw-capture/r18-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r18
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { createExecutor } from '@client/executor';
import { readReceipt } from '@client/receipt-reader';
import { RECORD_KEY } from '@core/run-record';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { signerAddress } from '../support/signing';

const NOTES = new URL('../../.raw-capture/r18-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const used = () => (callCounts() as Record<string, number>)['helius:r18'] ?? 0;

const io = createServerIo('direct', () => undefined);
const counted = { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r18'), io.fetch(input, init)) };
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const unused = createServerIo('framework', () => undefined);
const helius = createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted });
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius,
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r18', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r18', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

/** A public swap recorded on 2026-12-06 (test/fixtures/helius/transaction-swap.json), a day before this run. */
const OLD = '5UDHuWsommHxdb2XbVyHvYM4GgiPhEBWKJcamgw6J9nNJn8XrBodUt1pNxRxyzti6YvUqfNuJTsvYqfGy6kXD67L';
const CLOSE = {
  signature: '3g8ebXFkQp1qCf93Ffh4qGNPUePHBDCPwBE7Zu6Jczq86kwbo1r3AUifZNqBVpgEtd8dS4pp8ZuNKjGgnpUC5b4Z',
  owner: '6PaUbf5S8xVPzDR5QCiz8TPaP5qgrA8VpvmS22bMyauH',
  accounts: ['HVfSFGZvt6ZPd8uqcRcoPdsQ4mDYPHfMikRXj1FyKXN3', 'Bi8oQootW8D5ukoTyNC6Aop9b7atDzPMK8NJYJu3WtaY'],
};

describe('R1.8 live', { timeout: 120_000 }, () => {
  it('a transaction older than the status cache is confirmed at the look before "expired"', async () => {
    const without = await helius.call('getSignatureStatuses', [[OLD, CLOSE.signature], { searchTransactionHistory: false }]);
    note(`without history: day-old ${JSON.stringify(without.value[0])}, the close of a block found minutes earlier ${JSON.stringify(without.value[1])}`);

    const owner = signerAddress('one');
    const data = new Map<string, string>();
    // As a run would leave it: past its expiry, once seen without a status, one look away from "expired".
    const held = { signature: OLD, purpose: 'swap', accounts: [], keys: ['old'], lastValidBlockHeight: 1, expiredSeenAt: Date.now() - 60_000 };
    data.set(RECORD_KEY, JSON.stringify({ version: 1, owners: { [owner]: { planned: [], sent: [held], pending: [held] } } }));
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
    const resumed = await executor.resume(owner);
    note(`through our route (history on): ${resumed?.transactions.map((t) => t.outcome).join()}; calls ${used()}`);
    expect(resumed?.transactions.map((t) => t.outcome)).toEqual(['confirmed']);
  });

  it('the receipt of a public close: gross is what the two accounts held, net is the payer’s change, apart by the fee', async () => {
    const r = await readReceipt({ owner: CLOSE.owner, transactions: [{ outcome: 'confirmed', purpose: 'close', accounts: CLOSE.accounts, signature: CLOSE.signature, explanation: '' }], planned: CLOSE.accounts, leftOut: [] }, { rpc, sleep });
    note(`receipt: complete ${r.figuresComplete}, closed ${r.closedAccounts}, gross ${r.grossReturnedLamports}, net ${r.netChangeLamports}, fee ${r.feeLamports}, still there ${r.undone?.length}, balance now ${r.balanceLamports}; calls ${used()}`);
    expect([r.figuresComplete, r.closedAccounts]).toEqual([true, 2]);
    expect(r.grossReturnedLamports).toBe(r.transactions[0]?.closed.reduce((sum, c) => sum + c.lamports, 0n));
    expect(r.netChangeLamports).toBe(r.grossReturnedLamports - r.feeLamports);
  });
});
