// Purpose-specific transaction policies (roadmap R0.6): pure functions over a decoded transaction plus the client's own
// terms (see terms.ts). Used by the relay guard (server) and by the client's check before the wallet opens.
// Every rule fails closed: a program, instruction or discriminator that is not named here is a violation, and what the
// transaction contains must equal what the client agreed to, item for item.
import { identifyTokenInstruction, TokenInstruction } from '@solana-program/token';
import { identifyToken2022Instruction, Token2022Instruction } from '@solana-program/token-2022';
import { getBase58Encoder } from '@solana/kit';

import { BATCH, PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS, VERIFIED_TRANSFER_HOOK_PROGRAMS, WRAPPED_SOL_MINT } from '../constants';
import { programIdOf } from './builders';
import { computeBudgetOf, effectiveComputeUnits, priorityFeeLamports } from './introspect';
import type { ClientTerms, RelayClosePlan, SaleTerms } from './terms';
import type { DecodedInstruction, DecodedTransaction, Verdict, Violation, ViolationCode } from './types';

export { priorityFeeLamports };

const MAX_COMPUTE_UNITS = BATCH.maxSwapComputeUnits;

type KnownProgram = (typeof PROGRAM_IDS)[keyof typeof PROGRAM_IDS];

/**
 * The Jupiter v6 route instruction we understand. Source: the program's Anchor IDL account on chain (read through
 * Helius, see BUILD_NOTES R0.6 review): `shared_accounts_route_v2`, discriminator d1 98 53 93 7c fe d8 e9.
 * Accounts: 0 program_authority, 1 user_transfer_authority, 2 source_token_account, 3 program_source_token_account,
 * 4 program_destination_token_account, 5 destination_token_account, 6 source_mint, 7 destination_mint,
 * 8 source_token_program, 9 destination_token_program, 10 event_authority, 11 program.
 * Arguments after the discriminator: id u8, in_amount u64, quoted_out_amount u64, slippage_bps u16,
 * platform_fee_bps u16, positive_slippage_bps u16, route_plan (a vector of steps, not read here).
 * Every other route variant is rejected until it is added deliberately (R4.3).
 */
const ROUTE_V2 = { discriminator: [209, 152, 83, 147, 124, 254, 216, 233], argumentsBytes: 8 + 1 + 8 + 8 + 2 + 2 + 2, planLengthBytes: 4, minAccounts: 12 } as const;
const ROUTE_ACCOUNT = { user: 1, source: 2, destination: 5, sourceMint: 6, destinationMint: 7, sourceTokenProgram: 8, destinationTokenProgram: 9 } as const;

/** What a route instruction itself says it will do. The screen shows these, from the checked bytes, never a server's report. */
export interface RouteArguments {
  readonly inAmount: bigint;
  readonly quotedOutAmount: bigint;
  readonly slippageBps: number;
  /** Steps in the route plan. */
  readonly steps: number;
}

function argumentsOfData(data: Uint8Array | undefined): RouteArguments | null {
  if (!data || !startsWith(data, ROUTE_V2.discriminator) || data.length < ROUTE_V2.argumentsBytes + ROUTE_V2.planLengthBytes) return null;
  return { inAmount: u64(data, 9), quotedOutAmount: u64(data, 17), slippageBps: u16(data, 25), steps: new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(ROUTE_V2.argumentsBytes, true) };
}

/** The arguments of the one route instruction this app understands; null if there is not exactly one. */
export function routeArgumentsOf(tx: DecodedTransaction): RouteArguments | null {
  const routes = tx.instructions.filter((i) => i.programId === PROGRAM_IDS.jupiterV6);
  return routes.length === 1 ? argumentsOfData(routes[0]?.data) : null;
}

/** An instruction as `getTransaction` (jsonParsed) writes one it does not parse: base58 data and account addresses. */
export interface RecordedInstruction {
  readonly programId: string;
  readonly data?: string | undefined;
  readonly accounts?: readonly string[] | undefined;
}

/** The same, from a landed transaction's own record, with the mint the route pays out in. Null when it cannot be read as that. */
export function recordedRouteOf(instructions: readonly RecordedInstruction[]): (RouteArguments & { readonly destinationMint: string }) | null {
  const routes = instructions.filter((i) => i.programId === PROGRAM_IDS.jupiterV6);
  const route = routes[0];
  const destinationMint = route?.accounts?.[ROUTE_ACCOUNT.destinationMint];
  if (routes.length !== 1 || !route?.data || destinationMint === undefined) return null;
  let data: Uint8Array;
  try {
    data = Uint8Array.from(getBase58Encoder().encode(route.data));
  } catch {
    return null;
  }
  const args = argumentsOfData(data);
  return args && { ...args, destinationMint };
}

export interface ClosePolicyOptions {
  readonly user: string;
  readonly purpose: 'close' | 'burn-close';
  readonly plan: ClientTerms<RelayClosePlan>;
  /** Default 1,232 (the network maximum); our own builds pass the planning limit. */
  readonly maxBytes?: number;
  /** Default: the cap of the purpose (SPEC 9). */
  readonly maxPriorityFeeLamports?: bigint;
}

export interface SwapPolicyOptions {
  readonly user: string;
  readonly purpose: 'swap';
  readonly sale: ClientTerms<SaleTerms>;
  readonly maxBytes?: number;
  readonly maxPriorityFeeLamports?: bigint;
}

export type PolicyOptions = ClosePolicyOptions | SwapPolicyOptions;

const u16 = (data: Uint8Array, offset: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(offset, true);
const u64 = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
const startsWith = (data: Uint8Array, prefix: readonly number[]): boolean => prefix.every((byte, i) => data[i] === byte);

type Add = (code: ViolationCode, message: string, instruction?: number) => void;

interface Run {
  readonly tx: DecodedTransaction;
  readonly options: PolicyOptions;
  readonly add: Add;
  // what the transaction does, collected as the instructions are read
  readonly closed: Set<string>;
  readonly burned: Set<string>;
  readonly harvested: Set<number>;
  associatedAccount?: string;
  associatedAccountClosed: boolean;
  routes: number;
  limits: number;
  prices: number;
}

type Handler = (run: Run, instruction: DecodedInstruction, index: number) => void;

const reject =
  (message: string): Handler =>
  (run, _instruction, index) => run.add('program_not_allowed', message, index);

/** One handler per program id in PROGRAM_IDS. The record type makes a new id a compile error until it has a handler. */
const HANDLERS: Record<KnownProgram, Handler> = {
  [PROGRAM_IDS.computeBudget]: (run, instruction, index) => checkComputeBudget(run, instruction, index),
  [PROGRAM_IDS.token]: (run, instruction, index) => checkTokenInstruction(run, instruction, index),
  [PROGRAM_IDS.token2022]: (run, instruction, index) => {
    if (run.options.purpose === 'swap') run.add('program_not_allowed', 'a sale takes no Token-2022 instruction of its own', index);
    else checkTokenInstruction(run, instruction, index);
  },
  [PROGRAM_IDS.associatedToken]: (run, instruction, index) => checkAssociatedToken(run, instruction, index),
  [PROGRAM_IDS.jupiterV6]: (run, instruction, index) => checkRoute(run, instruction, index),
  // Neither a close, a burn nor a token-to-SOL sale needs the System program at top level (the recorded builds show
  // none; the account-creation instruction takes it only as an account). A SOL transfer, a tip, a created account:
  // all rejected.
  [PROGRAM_IDS.system]: reject('the System program is not allowed in a transaction we build or relay'),
};

export function verifyTransaction(tx: DecodedTransaction, options: PolicyOptions): Verdict {
  const violations: Violation[] = [];
  const add: Add = (code, message, instruction) => {
    violations.push(instruction === undefined ? { code, message } : { code, message, instruction });
  };
  const { user, purpose } = options;
  const run: Run = { tx, options, add, closed: new Set(), burned: new Set(), harvested: new Set(), associatedAccountClosed: false, routes: 0, limits: 0, prices: 0 };

  // ---- common ------------------------------------------------------------------------------------------------
  if (tx.feePayer !== user) add('fee_payer_not_user', 'the fee payer is not the user');
  if (tx.requiredSigners.length !== 1) add('signer_count', `${tx.requiredSigners.length} signatures are required, exactly one is allowed`);
  else if (tx.requiredSigners[0] !== user) add('signer_count', 'the one required signer is not the user');
  if (tx.hasUnresolvedLookups) add('unresolved_lookup_tables', 'a lookup table was not resolved from chain data');
  const maxBytes = options.maxBytes ?? BATCH.maxTransactionBytes;
  if (tx.size > maxBytes) add('transaction_too_large', `${tx.size} bytes exceeds ${maxBytes}`);

  if (options.purpose === 'swap' && options.sale === undefined) add('input_mint_missing', 'the sale terms are missing');

  tx.instructions.forEach((instruction, index) => {
    if (instruction.programFromLookupTable) add('program_via_lookup_table', 'a program id is loaded through a lookup table', index);
    const handler = (HANDLERS as Partial<Record<string, Handler>>)[instruction.programId];
    if (handler === undefined) add('program_not_allowed', 'a program outside the allowlist is called', index);
    else handler(run, instruction, index);
  });

  if (options.purpose === 'swap') finishSwap(run, options);
  else finishClose(run, options);

  // ---- priority fee and compute limit ------------------------------------------------------------------------
  const budget = computeBudgetOf(tx);
  if (budget.limit !== undefined && budget.limit > BigInt(MAX_COMPUTE_UNITS)) add('compute_limit_too_high', 'the compute-unit limit is above the 1,400,000 maximum');
  if (budget.price !== undefined) {
    const cap = options.maxPriorityFeeLamports ?? BigInt(purpose === 'swap' ? PRIORITY_FEE_CAP_LAMPORTS.swap : PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn);
    if (priorityFeeLamports(budget.price, effectiveComputeUnits(budget)) > cap) add('priority_fee_exceeds_cap', 'the priority fee is above the cap for this purpose');
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

function checkComputeBudget(run: Run, instruction: DecodedInstruction, index: number): void {
  const { data } = instruction;
  const kind = data[0];
  // 2 = SetComputeUnitLimit (u32), 3 = SetComputeUnitPrice (u64), 4 = SetLoadedAccountsDataSizeLimit (u32).
  if (kind === 2 && data.length === 5) {
    run.limits += 1;
    if (run.limits > 1) run.add('compute_budget_duplicate', 'two compute-unit limit instructions', index);
  } else if (kind === 3 && data.length === 9) {
    run.prices += 1;
    if (run.prices > 1) run.add('compute_budget_duplicate', 'two compute-unit price instructions', index);
  } else if (!(kind === 4 && data.length === 5)) {
    run.add('compute_budget_not_allowed', 'only compute-unit limit, price and loaded-accounts limit are allowed', index);
  }
}

function checkTokenInstruction(run: Run, instruction: DecodedInstruction, index: number): void {
  const { options, add } = run;
  const user = options.user;
  const is2022 = instruction.programId === PROGRAM_IDS.token2022;
  let name: string;
  try {
    const id = is2022 ? identifyToken2022Instruction(instruction) : identifyTokenInstruction(instruction);
    name = (is2022 ? Token2022Instruction[id] : TokenInstruction[id]) ?? 'unknown';
  } catch {
    add('unknown_discriminator', 'a token instruction with an unknown discriminator', index);
    return;
  }
  const at = (n: number): string | undefined => instruction.accounts[n]?.address;
  const programName = is2022 ? 'token-2022' : 'token';

  if (name === 'CloseAccount') {
    if (at(1) !== user) add('close_destination_not_user', 'the rent of a closed account must go to the user', index);
    if (at(2) !== user) add('authority_not_user', 'the close authority must be the user', index);
    const account = at(0);
    if (account === undefined) {
      add('malformed_instruction', 'a close without an account', index);
      return;
    }
    if (options.purpose === 'swap') {
      // The only account a sale may close is the temporary wrapped-SOL account it created.
      if (account !== run.associatedAccount) add('instruction_not_allowed', 'a sale may only close the temporary account it created', index);
      else run.associatedAccountClosed = true;
      return;
    }
    const planned = options.plan.closes.some((c) => c.account === account && c.program === programName);
    if (!planned || run.closed.has(account)) add('plan_close_not_planned', 'a close that is not in the consented plan (or is repeated)', index);
    run.closed.add(account);
    return;
  }

  if (options.purpose === 'swap') {
    add('instruction_not_allowed', `the token instruction ${name} is not allowed in a sale`, index);
    return;
  }

  if (name === 'BurnChecked') {
    if (options.purpose !== 'burn-close') {
      add('instruction_not_allowed', 'a burn is not allowed in a close-only transaction', index);
      return;
    }
    const { data } = instruction;
    if (data.length !== 10) {
      add('malformed_instruction', 'BurnChecked data is not 10 bytes', index);
      return;
    }
    const amount = u64(data, 1);
    const decimals = data[9];
    const account = at(0);
    const planned = options.plan.burns.find((b) => b.account === account && programIdOf(b.program) === instruction.programId);
    if (planned === undefined || account === undefined || run.burned.has(account)) {
      add('plan_burn_not_planned', 'a burn that is not in the consented plan (or is repeated)', index);
      return;
    }
    run.burned.add(account);
    if (at(1) !== planned.mint) add('burn_mint_mismatch', 'the burn names a different mint than the plan', index);
    if (amount !== planned.rawAmount) add('burn_amount_mismatch', 'the burn amount differs from the planned balance', index);
    if (decimals !== planned.decimals) add('burn_decimals_mismatch', 'the burn decimals differ from the plan', index);
    if (at(2) !== user) add('authority_not_user', 'the burn authority must be the user', index);
    return;
  }

  if (name === 'HarvestWithheldTokensToMint' && is2022) {
    const planned = (options.plan.harvests ?? []).findIndex((h, n) => !run.harvested.has(n) && h.mint === at(0) && sameSet(h.sources, instruction.accounts.slice(1).map((a) => a.address)));
    if (planned === -1) add('plan_harvest_not_planned', 'a harvest that is not in the consented plan', index);
    else run.harvested.add(planned);
    return;
  }
  add('instruction_not_allowed', `the token instruction ${name} is not allowed in a ${options.purpose} transaction`, index);
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));

function checkAssociatedToken(run: Run, instruction: DecodedInstruction, index: number): void {
  const { options, add } = run;
  if (options.purpose !== 'swap') {
    add('program_not_allowed', 'creating an associated token account is not allowed here', index);
    return;
  }
  // Create (no data or 0) and CreateIdempotent (1) only; RecoverNested (2) and anything else is rejected.
  const kind = instruction.data[0];
  if (instruction.data.length > 1 || (kind !== undefined && kind !== 0 && kind !== 1)) {
    add('unknown_discriminator', 'an associated token account instruction other than create', index);
    return;
  }
  if (run.associatedAccount !== undefined) {
    add('multiple_associated_accounts', 'a sale may create at most one associated token account', index);
    return;
  }
  const [payer, account, wallet, mint, system, token] = instruction.accounts;
  if (payer?.address !== options.user || wallet?.address !== options.user) add('ata_not_for_user', 'the account must be created by and for the user', index);
  if (mint?.address !== WRAPPED_SOL_MINT) add('ata_not_wrapped_sol', 'the only account a sale may create holds wrapped SOL', index);
  if (system?.address !== PROGRAM_IDS.system || token?.address !== PROGRAM_IDS.token) add('malformed_instruction', 'an associated token account instruction with unexpected programs', index);
  if (account !== undefined) run.associatedAccount = account.address;
}

function checkRoute(run: Run, instruction: DecodedInstruction, index: number): void {
  const { options, add } = run;
  if (options.purpose !== 'swap') {
    add('program_not_allowed', 'the Jupiter program is only allowed in a sale', index);
    return;
  }
  run.routes += 1;
  const { data } = instruction;
  if (!startsWith(data, ROUTE_V2.discriminator)) {
    add('unknown_discriminator', 'a Jupiter instruction this app has not verified', index);
    return;
  }
  if (instruction.accounts.length < ROUTE_V2.minAccounts || data.length < ROUTE_V2.argumentsBytes + ROUTE_V2.planLengthBytes) {
    add('malformed_instruction', 'the route instruction is too short', index);
    return;
  }
  const sale = options.sale;
  if (sale === undefined) return;
  const account = (n: number) => instruction.accounts[n];

  const authority = account(ROUTE_ACCOUNT.user);
  if (authority?.address !== options.user || authority.signer !== true) add('route_user_not_signer', 'the route must be authorised by the user as the signer', index);
  if (account(ROUTE_ACCOUNT.source)?.address !== sale.inputAccount) add('route_source_not_input', 'the route takes tokens from an account other than the one being sold', index);
  if (account(ROUTE_ACCOUNT.sourceMint)?.address !== sale.inputMint?.address) add('route_source_mint_mismatch', 'the route\'s source mint is not the mint being sold', index);
  if (account(ROUTE_ACCOUNT.destinationMint)?.address !== WRAPPED_SOL_MINT) add('route_destination_mint_mismatch', 'the route\'s destination mint is not wrapped SOL', index);
  const destination = account(ROUTE_ACCOUNT.destination)?.address;
  if (destination === undefined || destination !== run.associatedAccount) add('route_destination_not_user', 'the route pays out to an account other than the temporary account the user\'s transaction creates', index);
  const sourceProgram = sale.inputMint?.token2022 ? PROGRAM_IDS.token2022 : PROGRAM_IDS.token;
  if (account(ROUTE_ACCOUNT.sourceTokenProgram)?.address !== sourceProgram || account(ROUTE_ACCOUNT.destinationTokenProgram)?.address !== PROGRAM_IDS.token) {
    add('route_token_program_mismatch', 'the route names token programs that do not fit the mints', index);
  }

  // Arguments: id u8 | in_amount u64 | quoted_out_amount u64 | slippage_bps u16 | platform_fee_bps u16 | positive_slippage_bps u16
  const inAmount = u64(data, 9);
  const quotedOut = u64(data, 17);
  const slippageBps = BigInt(u16(data, 25));
  const platformFeeBps = u16(data, 27);
  const positiveSlippageBps = u16(data, 29);
  if (inAmount !== sale.requestedAmount) add('route_amount_mismatch', 'the route sells a different amount than requested', index);
  // The minimum the route implies: floor(quoted x (10,000 - slippage) / 10,000). Jupiter's reported threshold is at most
  // 1 lamport higher, so this reading never overstates the guarantee.
  const impliedMinimum = slippageBps > 10_000n ? 0n : (quotedOut * (10_000n - slippageBps)) / 10_000n;
  if (impliedMinimum < sale.minimumReceived) add('route_minimum_below_agreed', 'the minimum the route enforces is below the minimum the client agreed', index);
  if (platformFeeBps !== 0 || positiveSlippageBps !== 0) add('route_fee_not_neutral', 'the route takes a platform fee or a share of positive slippage', index);
}

function finishClose(run: Run, options: ClosePolicyOptions): void {
  const { add } = run;
  const { plan } = options;
  if (options.purpose === 'close' && plan.burns.length > 0) add('plan_item_missing', 'a close-only transaction cannot carry the plan\'s burns', undefined);
  for (const planned of plan.closes) if (!run.closed.has(planned.account)) add('plan_item_missing', 'a planned close is missing from the transaction');
  for (const burn of plan.burns) if (!run.burned.has(burn.account)) add('plan_item_missing', 'a planned burn is missing from the transaction');
  (plan.harvests ?? []).forEach((_h, n) => {
    if (!run.harvested.has(n)) add('plan_item_missing', 'a planned harvest is missing from the transaction');
  });
}

function finishSwap(run: Run, options: SwapPolicyOptions): void {
  const { add } = run;
  const sale = options.sale;
  if (run.routes === 0) add('no_swap_instruction', 'the transaction has no Jupiter route instruction');
  if (run.routes > 1) add('multiple_swap_instructions', 'the transaction has more than one Jupiter route instruction');
  if (run.associatedAccount !== undefined && !run.associatedAccountClosed) add('temporary_account_not_closed', 'the temporary account the sale creates is not closed again');
  if (sale === undefined) return;
  const info = sale.inputMint;
  if (info === undefined || typeof info.address !== 'string') {
    add('input_mint_missing', 'the sale does not say which mint is being sold');
    return;
  }
  if (info.unknownExtension) add('hook_token_not_verified', 'the input mint carries an extension this app does not support');
  else if (info.token2022 && info.transferHookProgram !== null && !VERIFIED_TRANSFER_HOOK_PROGRAMS.includes(info.transferHookProgram)) {
    add('hook_token_not_verified', 'the input mint has a transfer hook that is not on the verified list');
  }
}
