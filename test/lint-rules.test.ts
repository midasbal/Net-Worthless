import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

// Seeded violations: each lint rule that protects money or the client bundle must fail on a bad line and pass on a good one.
const eslint = new ESLint();

async function messages(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax' || m.ruleId === 'no-restricted-imports').map((m) => m.message);
}

// The first lint run loads the whole configuration (parser, Next and boundaries plugins): give it room, so a loaded machine
// cannot turn it into a flaky timeout.
describe('money and import lint rules', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await messages('src/core/warmup.ts', 'export {};');
  }, 60_000);

  it.each([
    ['Number()', 'export const a = (x: string) => Number(x);'],
    ['parseFloat', 'export const a = (x: string) => parseFloat(x);'],
    ['Number.parseFloat', 'export const a = (x: string) => Number.parseFloat(x);'],
    ['.toNumber()', 'export const a = (x: { toNumber(): number }) => x.toNumber();'],
    ['uiAmount access', 'export const a = (x: { uiAmount: number }) => x.uiAmount;'],
    ['uiAmount destructuring', 'export const a = ({ uiAmount }: { uiAmount: number }) => uiAmount;'],
  ])('src/server rejects %s', async (_name, code) => {
    expect(await messages('src/server/seeded.ts', code)).not.toEqual([]);
  });

  it('allows uiAmountString, Number.isInteger and the same code outside the money paths', async () => {
    expect(await messages('src/server/seeded.ts', 'export const a = (x: { uiAmountString: string }) => [x.uiAmountString, Number.isInteger(1)];')).toEqual([]);
    expect(await messages('src/ui/seeded.ts', 'export const a = (x: string) => Number(x);')).toEqual([]);
  });

  it('keeps Solana libraries inside src/core/solana', async () => {
    expect(await messages('src/core/seeded.ts', "import { address } from '@solana/kit'; export const a = address;")).not.toEqual([]);
    expect(await messages('src/server/seeded.ts', "import { getCloseAccountInstruction } from '@solana-program/token'; export const a = getCloseAccountInstruction;")).not.toEqual([]);
    expect(await messages('src/client/seeded.ts', "import { address } from '@solana/addresses'; export const a = address;")).not.toEqual([]);
    expect(await messages('src/core/solana/seeded.ts', "import { address } from '@solana/kit'; export const a = address;")).toEqual([]);
    expect(await messages('src/core/solana/seeded.ts', "import Big from 'big.js'; export const a = Big;")).not.toEqual([]);
  });

  it('forbids type assertions into the GateApproved, ClientTerms and ConsentedBurn brands outside their defining files', async () => {
    const gate = "import type { GateApproved } from '@core/gate'; export const a = (x: unknown) => x as GateApproved;";
    const terms = "import type { ClientTerms } from '@core/solana'; export const a = (x: { n: number }) => x as ClientTerms<{ n: number }>;";
    const angle = "import type { GateApproved } from '@core/gate'; export const a = (x: unknown) => <GateApproved>x;";
    for (const path of ['src/core/seeded.ts', 'src/server/seeded.ts', 'src/client/seeded.ts', 'src/ui/seeded.ts', 'test/seeded.ts']) {
      expect(await messages(path, gate), `${path} gate`).not.toEqual([]);
      expect(await messages(path, terms), `${path} terms`).not.toEqual([]);
      const consented = "import type { ConsentedBurn } from '@core/consent'; export const a = (x: unknown) => x as ConsentedBurn;";
      expect(await messages(path, consented), `${path} consent`).not.toEqual([]);
    }
    expect(await messages('src/core/seeded.ts', angle)).not.toEqual([]);
    expect(await messages('src/core/gate/factory.ts', gate)).toEqual([]);
    expect(await messages('src/core/solana/terms.ts', terms)).toEqual([]);
  });

  it('bans dangerouslySetInnerHTML in src (X4; check:render repeats it with the other sinks)', async () => {
    const code = "export const a = <p dangerouslySetInnerHTML={{ __html: 'x' }} />;";
    const ruleIds = async (filePath: string) => ((await eslint.lintText(code, { filePath }))[0]?.messages ?? []).map((m) => m.ruleId);
    expect(await ruleIds('src/ui/seeded.tsx')).toContain('react/no-danger');
    expect(await ruleIds('test/seeded.tsx')).not.toContain('react/no-danger');
  });

  it('allows clientTerms( only from tests and the named files (the relay guard so far)', async () => {
    const call = "import { clientTerms } from '@core/solana'; export const a = clientTerms({ n: 1 });";
    for (const path of ['src/server/seeded.ts', 'src/client/seeded.ts', 'src/core/seeded.ts', 'src/ui/seeded.ts', 'src/app/seeded.tsx']) expect(await messages(path, call), path).not.toEqual([]);
    expect(await messages('test/seeded.ts', call)).toEqual([]);
    expect(await messages('src/server/relay-guard.ts', call)).toEqual([]);
  });

  it('keeps the internal toolkit module and the GateApproved factory to their named users', async () => {
    const internal = "import { verifyTransaction } from '@core/solana/internal'; export const a = verifyTransaction;";
    const relative = "import { verifyTransaction } from '../solana/internal'; export const a = verifyTransaction;";
    for (const path of ['src/server/seeded.ts', 'src/client/seeded.ts', 'src/core/seeded.ts', 'src/ui/seeded.ts']) {
      expect(await messages(path, internal), path).not.toEqual([]);
      expect(await messages(path, relative), path).not.toEqual([]);
    }
    expect(await messages('test/seeded.ts', internal)).toEqual([]);
    expect(await messages('src/core/solana/seeded.ts', "import { verifyTransaction } from './internal'; export const a = verifyTransaction;")).toEqual([]);

    const factory = "import { createGateApproved } from '@core/gate/factory'; export const a = createGateApproved;";
    const beside = "import { createGateApproved } from './factory'; export const a = createGateApproved;";
    const fromCore = "import { createGateApproved } from './gate/factory'; export const a = createGateApproved;";
    const all = "import * as factory from '@core/gate/factory'; export const a = factory;";
    for (const path of ['src/server/seeded.ts', 'src/client/seeded.ts', 'src/core/seeded.ts', 'src/core/gate/other.ts', 'src/core/gate/index.ts', 'src/core/solana/seeded.ts', 'src/ui/seeded.ts']) {
      expect(await messages(path, factory), path).not.toEqual([]);
      expect(await messages(path, all), path).not.toEqual([]);
    }
    for (const path of ['src/core/gate/other.ts', 'src/core/gate/index.ts']) expect(await messages(path, beside), path).not.toEqual([]);
    expect(await messages('src/core/seeded.ts', fromCore)).not.toEqual([]);
    // Reading whether an approval is usable is open to all.
    expect(await messages('src/client/seeded.ts', "import { usableApproval } from '@core/gate/factory'; export const a = usableApproval;")).toEqual([]);
    expect(await messages('src/core/gate/evaluator.ts', beside)).toEqual([]);
    expect(await messages('test/seeded.ts', factory)).toEqual([]);
  });

  it('keeps big.js behind core/money and the full zod build out of client-reachable code', async () => {
    expect(await messages('src/server/seeded.ts', "import Big from 'big.js'; export const a = Big;")).not.toEqual([]);
    expect(await messages('src/core/seeded.ts', "import Big from 'big.js'; export const a = Big;")).not.toEqual([]);
    expect(await messages('src/core/money.ts', "import Big from 'big.js'; export const a = Big;")).toEqual([]);
    expect(await messages('src/client/seeded.ts', "import { z } from 'zod'; export const a = z;")).not.toEqual([]);
    expect(await messages('src/client/seeded.ts', "import * as z from 'zod/mini'; export const a = z;")).toEqual([]);
    expect(await messages('src/server/seeded.ts', "import { z } from 'zod'; export const a = z;")).toEqual([]);
  });
});
