// R0.6 parity gate, live (single run, never part of CI): the research transactions rebuilt with Kit and simulated through
// Helius. Budget: 4 Helius requests. (The sale check of R0.6 now runs in r07.live.test.ts through the real clients.)
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts test/live/r06.live.test.ts
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { assembleV0, type InstructionSpec } from '@core/solana';

import { capture, helius, responseBlock } from './support';
import { BLOCKHASH, paritySelection, USER } from '../support/solana';

const SCRIPT = 'test/live/r06.live.test.ts';
// Console output of a passing test is not shown, so notes go to the git-ignored raw buffer as they happen.
const NOTES_FILE = new URL('../../.raw-capture/r06-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES_FILE, `${line}\n`);

interface SimValue {
  err: unknown;
  unitsConsumed?: number;
}
const errText = (v: SimValue): string => JSON.stringify(v.err);

async function simulateHelius(instructions: readonly InstructionSpec[], name: string, expectation: string): Promise<SimValue> {
  const assembled = assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
  const body = { jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: [assembled.base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }] };
  const result = await helius(body);
  capture('helius', name, {
    origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: body, script: SCRIPT, note: expectation,
    response: responseBlock(result.status, result.headers, result.text),
  });
  return (result.json as { result: { value: SimValue } }).result.value;
}

describe('R0.6 parity gate (Helius simulation of transactions rebuilt with Kit)', () => {
  const selection = Object.fromEntries(paritySelection().map((s) => [s.name, s.instructions]));
  const run = (name: string, expectation: string) => simulateHelius(selection[name] ?? [], name, expectation);

  it('27 closes of empty SPL accounts consume 3,240 compute units', async () => {
    const value = await run('parity-27-closes', 'parity gate: 27 closes of empty SPL accounts, no compute-budget instructions (expected 3,240 compute units)');
    note(`27 closes: err=${errText(value)} units=${value.unitsConsumed}`);
    expect(value.err).toBeNull();
    expect(value.unitsConsumed).toBe(3240);
  });

  it('12 burn+close pairs consume 3,096 compute units', async () => {
    const value = await run('parity-12-burn-close-pairs', 'parity gate: 12 burn+close pairs, no compute-budget instructions (expected 3,096 compute units)');
    note(`12 pairs: err=${errText(value)} units=${value.unitsConsumed}`);
    expect(value.err).toBeNull();
    expect(value.unitsConsumed).toBe(3096);
  });

  it('closing a Token-2022 account with a withheld fee fails with custom error 35', async () => {
    const value = await run('parity-withheld-fee-close', 'parity gate: close of a Token-2022 account with a withheld transfer fee (expected custom error 35)');
    note(`withheld-fee close: err=${errText(value)}`);
    expect(errText(value)).toMatch(/"Custom":35\}/);
  });

  it('burn+close of a frozen account with a balance fails with custom error 17', async () => {
    const value = await run('parity-frozen-burn-close', 'parity gate: burn+close of a frozen account with a balance (expected custom error 17)');
    note(`frozen burn+close: err=${errText(value)}`);
    expect(errText(value)).toMatch(/"Custom":17\}/);
  });
});
