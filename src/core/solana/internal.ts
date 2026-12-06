// Internal pieces of the toolkit, for tests and for the verify functions only. Lint forbids importing this module from
// anywhere in src/ outside src/core/solana (eslint.config.mjs); callers use `verifySale` and `verifyClosePlan` from the barrel.
export { checkCloseDelta, checkSwapDelta } from './delta';
export type { CloseDeltaInput, CloseSettlement, SwapDeltaInput, SwapSettlement } from './delta';
export { verifyTransaction } from './policy';
export type { ClosePolicyOptions, PolicyOptions, SwapPolicyOptions } from './policy';
