// The only way to create a `GateApproved` value. INTERNAL: the burn-gate evaluator of R3.4 (src/core/gate/evaluator.ts)
// owns it, and tests may use it; lint forbids importing this module anywhere else (eslint.config.mjs).
import type { GateApproved, GateApprovedFacts } from './gate';

export function createGateApproved(facts: GateApprovedFacts): GateApproved {
  return facts as GateApproved;
}
