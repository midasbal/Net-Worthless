// The only way to create a `GateApproved` value. `createGateApproved` is INTERNAL: the evaluator beside this file imports it, and
// tests may; lint forbids it to everything else (eslint.config.mjs). Each value is frozen and remembered, so that a spread copy,
// which the type system would accept, is not an approval at run time.
import type { ConsentFacts, GateApproved, GateApprovedFacts } from '.';

const made = new WeakSet<object>();

export function createGateApproved(facts: GateApprovedFacts & { readonly expiresAt: number; readonly ask: ConsentFacts }): GateApproved {
  const approval = Object.freeze({ ...facts, ask: Object.freeze({ ...facts.ask }) }) as GateApproved;
  made.add(approval);
  return approval;
}

/** Whether the gate made this very value: a copy, or one read back from storage or another tab, was not. */
export const madeByGate = (approval: GateApproved): boolean => made.has(approval);

/** An approval made here and not yet stale at `nowMs`. */
export const usableApproval = (approval: GateApproved, nowMs: number): boolean => made.has(approval) && nowMs < approval.expiresAt;
