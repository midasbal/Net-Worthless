import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// Seeded violations: each lint rule that protects money or the client bundle must fail on a bad line and pass on a good one.
const eslint = new ESLint();

async function messages(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax' || m.ruleId === 'no-restricted-imports').map((m) => m.message);
}

describe('money and import lint rules', () => {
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

  it('keeps big.js behind core/money and the full zod build out of client-reachable code', async () => {
    expect(await messages('src/server/seeded.ts', "import Big from 'big.js'; export const a = Big;")).not.toEqual([]);
    expect(await messages('src/core/seeded.ts', "import Big from 'big.js'; export const a = Big;")).not.toEqual([]);
    expect(await messages('src/core/money.ts', "import Big from 'big.js'; export const a = Big;")).toEqual([]);
    expect(await messages('src/client/seeded.ts', "import { z } from 'zod'; export const a = z;")).not.toEqual([]);
    expect(await messages('src/client/seeded.ts', "import * as z from 'zod/mini'; export const a = z;")).toEqual([]);
    expect(await messages('src/server/seeded.ts', "import { z } from 'zod'; export const a = z;")).toEqual([]);
  });
});
