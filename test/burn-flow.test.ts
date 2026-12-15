// Burning as the page wires it (client/burn-flow) over the close flow's executor: one executor, both reads of CoinGecko's state,
// the page guard, and what is told of the outcome.
import { describe, expect, it } from 'vitest';

import { burnNoticesOf } from '@client/close-notices';
import type { BurnResult } from '@client/burn-controller';
import { BURN_TEXT } from '@core/copy/burn';

const none: BurnResult = { kind: 'nothing-burned', explanation: BURN_TEXT.nothingBurned, burned: [], kept: [], mismatched: [], receipt: null };
const said = (n: number) => `${n} burned`;

describe('what is told of a burn', () => {
  it('says what was destroyed once, as a success', () => {
    expect(burnNoticesOf({ ...none, kind: 'done', explanation: BURN_TEXT.done, burned: ['a', 'b'] as never }, said)).toEqual([{ tone: 'good', outcome: 'confirmed', text: '2 burned' }]);
  });

  it('says why when nothing was, and a refusal of the network is the only assertive kind', () => {
    expect(burnNoticesOf(none, said)).toEqual([{ tone: 'care', outcome: 'stopped', text: BURN_TEXT.nothingBurned }]);
    const receipt = { transactions: [{ outcome: 'refused', explanation: 'x' }] } as never;
    expect(burnNoticesOf({ ...none, receipt }, said)).toEqual([{ tone: 'refused', outcome: 'refused', text: 'x' }]);
  });
});
