// POST /api/jup/build (roadmap R0.8, SPEC 4.6): Jupiter builds, we assemble and simulate, the client checks and signs.
// The lookup-table CONTENTS come from the chain through our RPC, never from Jupiter's answer; the compute-unit limit is 1.2 times
// a simulation (at most 1,400,000); Jupiter's own price instruction is kept if it is within the cap, its limit instruction is
// replaced by ours. Nothing here is trusted by the client: it decodes the transaction again and resolves the tables itself
// through the independent RPC before the wallet opens.
import 'server-only';

import { API, BATCH, PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS } from '@core/constants';
import { UpstreamError } from '@core/upstream-error';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  assembleV0,
  computeBudgetOf,
  decodeTransaction,
  effectiveComputeUnits,
  LookupTableError,
  lookupTablesFromAccounts,
  priorityFeeLamports,
  setComputeUnitLimit,
  setComputeUnitPrice,
  type ChainLookupTables,
  type InstructionSpec,
} from '@core/solana';

import { ApiError } from './api/framework';
import type { BuildOutcome, BuildRequest } from './clients/jupiter-build';

export interface SaleBuildDeps {
  readonly build: (request: BuildRequest) => Promise<BuildOutcome>;
  readonly readAccounts: (addresses: readonly string[]) => Promise<readonly ({ readonly owner: string; readonly data: Uint8Array } | null)[]>;
  /**
   * Simulates with `sigVerify:false` and a replaced blockhash; returns whether it failed, what it failed with (a category) and the
   * units it used. Throws `ApiError('simulation_unavailable')` when it could not be run.
   */
  readonly simulate: (base64: string) => Promise<{ readonly failed: boolean; readonly category?: string; readonly unitsConsumed: number | undefined }>;
}

export interface SaleBuild {
  readonly transaction: string;
  readonly size: number;
  readonly computeUnitLimit: number;
  readonly unitsConsumed: number;
  readonly priorityFeeLamports: string;
  readonly tableAddresses: readonly string[];
  readonly lastValidBlockHeight: string;
  readonly reported: { readonly inAmount: string; readonly outAmount: string; readonly otherAmountThreshold: string; readonly priceImpactPct: string };
}

export async function buildSale(request: BuildRequest, deps: SaleBuildDeps): Promise<SaleBuild> {
  const outcome = await deps.build(request);
  if (outcome.kind === 'no_quote') throw new ApiError('no_quote');
  if (outcome.kind === 'too_much') throw new ApiError('not_all_at_once');
  const { parts, tableAddresses } = outcome;
  if (tableAddresses.length > API.maxLookupTablesRead) throw new UpstreamError('jupiter-build', 'malformed_response');

  let tables: ChainLookupTables;
  try {
    const accounts = tableAddresses.length === 0 ? [] : await deps.readAccounts(tableAddresses);
    tables = lookupTablesFromAccounts(
      tableAddresses.map((address, i) => {
        const account = accounts[i];
        if (!account || account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM) throw new LookupTableError('not a lookup table');
        return { address, owner: account.owner, data: account.data };
      }),
    );
  } catch (error) {
    if (error instanceof LookupTableError) throw new UpstreamError('helius', 'malformed_response');
    throw error;
  }

  const assemble = (instructions: readonly InstructionSpec[]) => assembleV0({ feePayer: request.taker, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions, lookupTables: tables });

  // What Jupiter asked for in compute budget terms (only the price is kept), read from the decoded draft, not from its text.
  const jupiterBudget = computeBudgetOf(decodeTransaction(assemble(parts.instructions).bytes, tables));
  const rest = parts.instructions.filter((i) => i.programId !== PROGRAM_IDS.computeBudget);
  const price = jupiterBudget.price;

  const draft = assemble([setComputeUnitLimit(BATCH.maxSwapComputeUnits), ...rest]);
  const simulated = await deps.simulate(draft.base64);
  if (simulated.failed || simulated.unitsConsumed === undefined) throw new ApiError('simulation_failed', { category: simulated.category ?? 'no-units' });
  const { numerator, denominator } = BATCH.computeLimitRatio;
  const limit = Math.min(BATCH.maxSwapComputeUnits, Math.ceil((simulated.unitsConsumed * numerator) / denominator));

  const instructions = [setComputeUnitLimit(limit), ...(price === undefined ? [] : [setComputeUnitPrice(price)]), ...rest];
  const fee = price === undefined ? 0n : priorityFeeLamports(price, effectiveComputeUnits(computeBudgetOf(decodeTransaction(assemble(instructions).bytes, tables))));
  if (fee > BigInt(PRIORITY_FEE_CAP_LAMPORTS.swap)) throw new ApiError('rejected', { reasons: ['priority_fee_exceeds_cap'] });
  const final = assemble(instructions);
  if (final.size > BATCH.maxTransactionBytes) throw new ApiError('rejected', { reasons: ['transaction_too_large'] });

  return {
    transaction: final.base64,
    size: final.size,
    computeUnitLimit: limit,
    unitsConsumed: simulated.unitsConsumed,
    priorityFeeLamports: fee.toString(),
    tableAddresses,
    lastValidBlockHeight: parts.lastValidBlockHeight.toString(),
    reported: outcome.reported,
  };
}
