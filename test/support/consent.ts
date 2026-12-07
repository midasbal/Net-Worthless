// For tests that plan burns: the consent a person would give, through the real check (R4.3), typing whatever it asks for.
import { grantConsent, requiredTexts, type ConsentedBurn } from '@core/consent';
import type { GateApproved } from '@core/gate';

/** The gate's facts for a token whose tick is enough. */
export const NO_TYPING = { typed: false, symbol: null } as const;

export function consent(approval: GateApproved): ConsentedBurn {
  const asked = requiredTexts([{ mint: approval.mint, symbol: approval.ask.symbol, typed: approval.ask.typed }], []).get(approval.mint);
  const { burns } = grantConsent({ approvals: [approval], ticked: [approval.mint], held: [], typed: new Map(asked ? [[approval.mint, asked.text]] : []) });
  return burns[0]!;
}
