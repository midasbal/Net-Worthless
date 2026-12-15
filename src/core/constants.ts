// The one constants module (roadmap R0.3). Numbers come from SPEC.md; the section is named beside each group.
// No secrets here: keys live only in the server environment (src/server/env.ts).
// USD thresholds are decimal strings so they are compared as Decimal (rule X1); ratios are integer basis points.

import { BURN_CONFIRMATION_TEMPLATE, EXAMPLE_LABEL, SUBTITLE, TAGLINE } from './copy/app';

// SPEC 1: the product name is read from here everywhere.
export const PRODUCT_NAME = 'Net Worthless';

/** The app's one address (the builder's decision, 2026-12-08): on the share card, the footer and "How this works" (TM GAP-7). */
export const CANONICAL_ADDRESS = 'https://networthless.vercel.app';

/** Where the wallet app lives; `/` is the landing page. The viewed address stays in the fragment (`/check#<address>`, SPEC 4.1). */
export const CHECK_PATH = '/check';

/** The project's source, public at submission, under the MIT licence (the LICENSE file at its root). */
export const REPOSITORY_URL = 'https://github.com/midasbal/Net-Worthless';
export const LICENSE_URL = 'https://github.com/midasbal/Net-Worthless/blob/main/LICENSE';
export const FEEDBACK_URL = 'https://github.com/midasbal/Net-Worthless/blob/main/FEEDBACK.md';

/**
 * Words a share card never carries, in its wording or as a token's symbol (R5.2, the builder's decisions E and F): SPEC 8.1's own
 * list, the partnership words, and words that judge a token. `check:copy` holds the same list for the wording file.
 */
export const CARD_BANNED_WORDS: readonly string[] = [
  ...['tax', 'taxes', 'taxable', 'gain', 'gains', 'loss', 'losses', 'deduction', 'deductions', 'profit', 'profits', 'rug', 'rugged', 'scam', 'scams', 'spam', 'died'],
  ...['partner', 'partners', 'partnership', 'partnerships', 'official', 'officially'],
  ...['dead', 'fake', 'junk', 'worthless'],
];
export { BURN_CONFIRMATION_TEMPLATE, SUBTITLE, TAGLINE };

// SPEC 5 (attribution rules) and 10 (Jupiter). One string each, used everywhere.
export const ATTRIBUTION = {
  coingecko: {
    text: 'Powered by Coingecko API',
    url: 'https://www.coingecko.com/en/api/?utm_source=networthless&utm_medium=referral',
  },
  jupiter: { text: 'Powered by Jupiter', apiLabel: 'Metis' },
} as const;

// SPEC 4.2, 4.4-4.6, 6, 8.2. USD amounts as decimal strings.
export const THRESHOLDS = {
  /** Below this a holding is dust and is not quoted. */
  dustUsd: '0.05',
  /** Above this difference (basis points) between CoinGecko's SOL price and the one Jupiter's quotes imply, the dollar figures of sales are marked approximate (R-N1). */
  solCheckBps: 200,
  /** A valuation from Jupiter above this is unreadable, not a figure (a hostile or broken answer). */
  jupiterValueMaxUsd: '1000000000000',
  /** A share-card headline needs a gap of at least this, and of at least `cardStoryBps` of the listed value it concerns. */
  cardStoryUsd: '1',
  cardStoryBps: 1000,
  /** At or above this a burn needs a typed confirmation (A15), and the size ladder applies (A4). */
  typedConsentUsd: '1',
  /** A day with at least this much traded counts as a meaningful trading day. */
  meaningfulDayUsd: '10',
  /** Length of the "recent trading" window and of "last trade is old". */
  windowDays: 30,
  /** A token whose last $10 day is longer ago than this is dormant; before that it is fading (R3.2). */
  dormantAfterDays: 90,
  /** The burn gate's quiet (R3.5, the builder's decision): no $10 day this long, and CoinGecko's last trade older too. */
  gateQuietDays: 90,
  /** The peak is the highest median of daily closes over this many days, of which at least `peakMinDays` traded $10. */
  peakWindowDays: 7,
  peakMinDays: 3,
  /** The newest $10 day within this percentage of the peak, either side: the peak says nothing the row does not (R3.4). */
  peakNearPercent: '10',
  /** An evidence line is mandatory unless the row is Sellable with a gap below this (basis points of the listed value). */
  evidenceGapBps: 300,
  /** A re-quote that moved by more than this since the row loaded requires a second click. */
  priceMovedBps: 100,
  /** Size ladder (A4): full balance, then these shares of it, in basis points. */
  sizeLadderBps: [1000, 100],
  /** Characters of the mint typed instead of the symbol when the symbol cannot be used (A15). */
  mintTailChars: 4,
} as const;

// SPEC 9 (batching) and 10. Bytes bind before compute does.
export const BATCH = {
  maxClosesPerTransaction: 24,
  maxBurnClosePairsPerTransaction: 10,
  /** Hard ceiling for a serialised transaction: the network maximum, also the relay guard's ceiling. */
  maxTransactionBytes: 1232,
  /**
   * Size limit our own builds plan to (SPEC 9): 332 bytes are left under the network maximum for what a wallet may add before
   * signing (WALLET_SIGNING.md). A signed transaction is checked against the maximum. R1.10 may relax it on evidence.
   */
  planningLimitBytes: 900,
  maxReplansPerRun: 2,
  /** Compute-unit limit is this ratio of the simulated units (6/5 = 1.2), capped for swaps. */
  computeLimitRatio: { numerator: 6, denominator: 5 },
  maxSwapComputeUnits: 1_400_000,
  /** Transactions signed against one blockhash (R1.4; a judgement, R1.7 and R1.10 may change it). */
  maxTransactionsPerWave: 8,
  /** SetLoadedAccountsDataSizeLimit of a close or burn: three times the 1.4 MB measured, nearly all of it the Token-2022 program. */
  loadedAccountsDataLimitBytes: 4_194_304,
} as const;

// Lighthouse, the assertion program a wallet may add to what it signs. Its deployed bytes are frozen (no upgrade authority) and
// match the verified build; instruction order from `programs/lighthouse/src/instruction.rs` at 90ac9750 of
// https://github.com/Jac0xb/lighthouse. The discriminator is the first data byte: 0 MemoryWrite and 1 MemoryClose write and move
// lamports; 2 to 17 are `Assert...`. 16 (merkle tree) is left out: it calls another program with accounts.
export const LIGHTHOUSE: { readonly programId: string; readonly readOnlyAssertions: readonly number[] } = {
  programId: 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95',
  readOnlyAssertions: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17],
};

// A wallet may raise the compute-unit limit before signing (it keeps the price, so the fee rises). The largest raise reported is
// 20,000 to 34,380 units in a Chrome Phantom session (https://github.com/x402-foundation/x402/issues/4437, cited in
// planning/WALLET_SIGNING.md). One observation: R1.10 measures it on our own transactions.
export const WALLET_LIMIT_RAISE = { from: 20_000, to: 34_380 } as const;

// Every transaction we plan carries room for the assertions a wallet may add, so that it need not raise the limit: three real ones
// used 1,412 + 1,818 + 4,954 = 8,184 units on one of our own transactions (R1.6, live), and that figure is doubled, since reports
// name up to nine. It costs only the priority fee on the units (164 lamports a transaction at 10,000 micro-lamports).
export const WALLET_GUARD_UNITS = 16_400;

/** Where a receipt links a signature to (SPEC 4.7): Solana's own explorer. */
export const EXPLORER_TX_URL = 'https://explorer.solana.com/tx/';
/** Where an evidence fact about a pool, or about a coin, links to (candidate 4): GeckoTerminal's pool page, CoinGecko's coin page. Both are CoinGecko's. */
export const POOL_PAGE_URL = 'https://www.geckoterminal.com/solana/pools/';
export const COIN_PAGE_URL = 'https://www.coingecko.com/en/coins/';

// R1.7: the execution state machine (planning/R17_DESIGN.md).
export const EXECUTION = {
  /** Between two looks at the block height and the signature statuses. */
  pollMs: 2_000,
  /** The same signed bytes are sent again this often while they are still valid and nothing is seen of them. */
  resendMs: 8_000,
  /** The relay's pace, kept by the client too (Helius free plan). */
  sendSpacingMs: 1_000,
  /** After the preflight refused a first send: once more, for a node that is behind. */
  preflightRetryMs: 2_000,
  /** Reading a receipt: a transaction with no record and no status is called not landed only this many blocks past its expiry. */
  receiptExpiryBlocks: 150,
  /** Past expiry with no status: looked at again no sooner than this before it is called not landed. */
  recheckMs: 5_000,
  /** Without any answer from the network for this long, the run stops and leaves them unresolved. */
  giveUpMs: 120_000,
  /** How long a blockhash is valid, in blocks, and the slack added when a wallet replaced ours and its height is unknown. */
  blockhashValidBlocks: 150,
  replacedBlockhashSlack: 30,
  /** A send is made only if the height last read is at least this far from expiry (it is up to a poll old). */
  resendMarginBlocks: 10,
  /** And only while that reading is this fresh. */
  heightMaxAgeMs: 4_000,
  /** The longest anything is watched in one go, whatever the answers; then it stays unresolved. */
  maxSettleMs: 300_000,
  /** R1.8: the record of a confirmed transaction can trail its status: asked for this often before the receipt goes without it. */
  receiptReads: 5,
  receiptReadMs: 2_000,
} as const;

// R1.4: compute-unit allowances per instruction, about twice the most seen in live simulations (planning/R14_DESIGN.md).
export const COMPUTE_UNIT_ALLOWANCE = {
  computeBudgetInstruction: 150,
  close: { token: 300, 'token-2022': 4_000 },
  burn: { token: 500, 'token-2022': 6_000 },
  harvestBase: 3_000,
  harvestPerSource: 1_500,
} as const;

// SPEC 4.3 and 6 (market record and the burn gate). Calls and ages.
export const MARKET_RECORD = {
  maxPoolsForGate: 6,
  maxPagesPerPool: 8,
  maxPagingCallsPerToken: 12,
  /** Pool list (1) plus page 0 of up to 6 pools. */
  maxGateCallsPerToken: 7,
  maxGateEvaluationsPerRun: 12,
  maxDisplayCallsPerSession: 40,
  gateEvidenceCacheMs: 10 * 60 * 1000,
  quoteCacheMs: 60 * 1000,
  /** A quote and an account reading older than this are not "now" for a burn (R3.4). */
  gateFreshMs: 60 * 1000,
  /** Day candles per request and the candle size: SPEC 4.3, step 1. */
  ohlcvLimit: 1000,
  displayModePools: 2,
} as const;

// SPEC 11 (A7): the CoinGecko circuit breaker, as data. R5.3 implements the classifier against these entries.
// Recorded bodies (test/fixtures/coingecko): error-401-invalid-key-fake (10002), error-401-missing-key,
// error-401-plan-restriction-10005, error-401-validation-holders-cap.
export const BREAKER = {
  consecutiveFailures: 3,
  windowMs: 60 * 1000,
  counted: {
    /** HTTP 401 with one of these bodies is an authentication or key failure. */
    authentication401: {
      errorCodes: [10002],
      messagePrefixes: ['Requests without API key'],
    },
    statuses: [403],
    statusRanges: [{ from: 500, to: 599 }],
    networkTimeout: true,
  },
  never: {
    statuses: [400, 404, 429],
    /** 401 plan restriction. */
    errorCodes401: [10005],
    /** Any other 401 message is a validation error (FB-08) and is not counted. */
    otherAuthentication401Messages: true,
  },
  /** A 401 matching no recorded pattern counts only when it answers the breaker's own fixed probe. */
  unrecognised401CountsOnHealthProbeOnly: true,
  /** While open, the first call after this interval runs the fixed probe (the spec says "periodically"). */
  probeIntervalMs: 30 * 1000,
} as const;

/** The hackathon key's last moment (SPEC 11): after it, a refused or switched-off key is said to have ended. */
export const HACKATHON_KEY_ENDS_AT_MS = Date.parse('2026-12-31T23:59:59Z');

// R0.7 (design check): per-call deadline, per-attempt timeouts, jitter, and the per-instance limiters. The account-wide
// limits are enforced by the providers; these keep one instance under them (SPEC 10, GAP-8).
export const UPSTREAM = {
  callDeadlineMs: 8_000,
  jitter: 0.25,
  // The keyed upstreams' hosts are in src/server/upstream-origins.ts: client code imports this object, and never learns them.
  coingecko: { timeoutMs: 10_000, perMinute: 450, burst: 30 },
  helius: { timeoutMs: 15_000, perSecond: 10, sendPerSecond: 1, maxAttempts: 5, baseMs: 1_000, capMs: 30_000 },
  jupiter: {
    origin: 'https://api.jup.ag',
    timeoutMs: 10_000,
    perSecond: 1,
    // Keyless `/swap/v2/order` pacing (R0.8): the answers' rate-limit headers govern (they are exposed to browsers through
    // access-control-expose-headers); when they are absent or unreadable the DOCUMENTED limit applies, 30 requests in a
    // 60-second sliding window (https://dev.jup.ag/docs/api-rate-limit), never the larger window observed on 2026-12-06
    // (20 per 10 s), which Jupiter does not promise. A 429 costs nothing: the limiter is a pure sliding window.
    orderPacing: { documentedLimit: 30, documentedWindowMs: 60_000, resetMarginMs: 1_000, sentMarginMs: 250 },
    /** How long `order()` may wait for a slot before it reports `rate_limited` with the time to wait. */
    orderMaxWaitMs: 70_000,
    // `/price/v3`, used only in fallback (R5.3). Measured keyless 2026-12-08: a window of its own (5 per 10 s, apart from the
    // quotes'), and IDS PAST THE 50TH ARE DROPPED with HTTP 200 and no error, so never more are asked at once.
    priceIdsPerRequest: 50,
  },
  publicnode: { timeoutMs: 15_000, maxAccountsPerRead: 10 },
} as const;

// SPEC 9 (A13, GAP-11): the priority fee (compute-unit price x limit / 1,000,000, rounded up) a transaction may carry.
// Initial values; R1.4 may adjust them with measured evidence recorded in BUILD_NOTES.md.
export const PRIORITY_FEE_CAP_LAMPORTS = { closeOrBurn: 50_000, swap: 500_000 } as const;

// R4.3: a reviewed sale is signed only while its quote is this young and its blockhash has this many blocks left; otherwise it is
// built and shown again.
export const SALE = { reviewMaxAgeMs: 45_000, minBlocksLeft: 60, tokenAccountBytes: 165n } as const;

// SPEC 4.6 (GAP-16): a price impact above this needs a second explicit confirmation.
export const PRICE_IMPACT_CONFIRM_BPS = 500;

// SPEC 10 (GAP-10, decided): PublicNode, the independent RPC the browser uses, keyless and browser-direct, to check a sale
// (lookup tables, pre-state reads, simulation). It must be in CSP connect-src (R0.8). Its terms allow production use.
export const INDEPENDENT_RPC_ORIGIN = 'https://solana-rpc.publicnode.com';

// SPEC 10 (GAP-4): the only hosts a token logo may load from, https only.
export const IMAGE_HOSTS = ['coin-images.coingecko.com', 'assets.geckoterminal.com'] as const;

// SPEC 4.6 (GAP-5): Token-2022 transfer-hook programs verified for Sell (R4.3). Empty until one is verified.
export const VERIFIED_TRANSFER_HOOK_PROGRAMS: readonly string[] = [];

// SPEC 10 (GAP-8): usage alerts at these shares of a monthly quota, where the provider offers them.
export const USAGE_ALERT_PERCENTS = [50, 80] as const;

export const SLIPPAGE_BPS = { options: [50, 100, 300], default: 100 } as const;

// SPEC 10 (A2): the only RPC methods the proxy forwards.
export const RPC_METHOD_ALLOWLIST = [
  'getTokenAccountsByOwner',
  'getTokenAccountsByOwnerV2',
  'getBalance',
  'simulateTransaction',
  'sendTransaction',
  'getSignatureStatuses',
  'getLatestBlockhash',
  'getBlockHeight',
  'getTransaction',
  'getMultipleAccounts',
  'getPriorityFeeEstimate',
] as const;

// SPEC 4.1: public on-chain addresses of unknown holders, from the research probes (read-only examples).
/**
 * The example wallets, in the order the chips show them. The first is the project's own test wallet: `check:bundle` lets its
 * address into the build only as this `id`, `address` pair, so keep the two adjacent and on one line.
 */
export const EXAMPLE_WALLETS = [
  { id: 'demo', address: 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX', label: EXAMPLE_LABEL.demo },
  { id: 'spam-heavy', address: '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW', label: EXAMPLE_LABEL.spamHeavy },
  { id: 'airdrop-heavy', address: 'PEwvWiXaDwAN5yDJ18AYn8y892U1KkdqRSwE1UfJzqi', label: EXAMPLE_LABEL.airdropHeavy },
] as const;

// SPEC 8.1. Applied by the copy guard to product copy only; token names are user data and are never checked.
export const FORBIDDEN_WORDS = [
  'tax',
  'taxable',
  'gain',
  'loss',
  'deduction',
  'profit',
  'return on investment',
  'rug',
  'scam',
  'spam',
  'died',
  'worthless-because',
] as const;
export const FORBIDDEN_PARTNERSHIP_PHRASES = [
  'partner',
  'official data partner',
  'in collaboration with',
  'endorsed by',
  'recommended by',
  'official',
] as const;

// SPEC 4.2 (R3.3): what counts as money on the other side of a pool: SOL and the two large dollar stablecoins, by mint.
export const MONEY_ASSETS = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
} as const;

// SPEC 4.2 (R-N1, the builder's decision): the assets a pool's money side can be are listed at CoinGecko's reference price, not at
// a pool's: a pool anyone opens can set theirs (FB-37). By mint; SOL and wrapped SOL are one mint. The values are CoinGecko's ids
// for `/simple/price`, the endpoint that also gives the SOL price.
export const REFERENCE_PRICE_IDS = {
  So11111111111111111111111111111111111111112: 'solana',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'usd-coin',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'tether',
} as const;

// SPEC 4.2, 5, 10 (R-N2): CoinGecko's list of coins that have a Solana address, kept as an index in each server instance. One request
// per refresh and none per wallet. The answer is large (3.8 MB measured 2026-12-10), so this call alone has its own size cap.
export const COIN_INDEX = {
  refreshMs: 6 * 60 * 60 * 1000,
  /** After a failed refresh, the next attempt waits this long. */
  retryMs: 60 * 1000,
  /** An index older than this is dropped rather than shown from: no facts, never a stale one. */
  maxAgeMs: 24 * 60 * 60 * 1000,
  maxBytes: 12_000_000,
  /** The answer is not read if it holds more coins than this (a broken or hostile answer). */
  maxCoins: 200_000,
  /** The browser asks again this often, this many times, while the index is loading. */
  pollMs: 3_000,
  polls: 10,
} as const;

/**
 * Jupiter v6's event-authority account: the PDA of the seed `__event_authority` under the program, read-only, in the sales
 * `route_v2` builds (planning/ROUTE_V2_DESIGN.md; a test derives it).
 */
export const JUPITER_EVENT_AUTHORITY = 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf';

// SPEC 9 and 10: the programs a transaction may call, and the wrapped SOL mint.
/**
 * Programs through which a user's signature can act on assets this app does not read (stake and vote accounts, a program's upgrade
 * authority, lookup tables, native loaders). No swap route has a reason to name one: a route that does is refused (R6.1,
 * planning/R61_SECURITY.md). The delta check judges the wallet and the user's token accounts; this keeps the user's signature away
 * from the rest of what it could reach, without listing every DEX.
 */
export const AUTHORITY_PROGRAMS = [
  'Stake11111111111111111111111111111111111111',
  'Vote111111111111111111111111111111111111111',
  'Config1111111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111',
  'BPFLoader2111111111111111111111111111111111',
  'LoaderV411111111111111111111111111111111111',
  'AddressLookupTab1e1111111111111111111111111',
  'NativeLoader1111111111111111111111111111111',
] as const;

export const PROGRAM_IDS = {
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  computeBudget: 'ComputeBudget111111111111111111111111111111',
  system: '11111111111111111111111111111111',
  jupiterV6: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
} as const;
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';
/** Read for the rent-exempt minimum a wallet must keep (R1.5). */
export const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';

// X4: caps for text that came from an upstream or from a token's own metadata.
export const TEXT_LIMITS = { tokenName: 64, tokenSymbol: 16, generic: 128 } as const;

// R0.8 (planning/R08_DESIGN.md): the server surface. Body caps per route (a few kilobytes: ROADMAP's common 100 KB was never needed),
// per-IP limits per instance (requests a minute), cache lifetimes of the public GET routes, and the relay's own caps.
export const API = {
  bodyCapBytes: { rpc: 16_384, send: 16_384, build: 2_048, coingecko: 8_192, listings: 24_576 },
  /** `send` matches the pace the relay itself keeps (one a second): a run sends a wave and re-sends what is slow to land (R1.7). */
  perMinute: { rpc: 120, coingecko: 120, build: 10, send: 60, health: 30 },
  /**
   * The one Vercel WAF rate-limit rule (Hobby allows one; R0.10): requests a minute per IP on `/api/`, across instances. It is the sum of the
   * per-instance limits above, rounded up: the most one client can use legitimately in a minute, so the rule catches only what
   * crosses instances. The stricter `build` limit exists per instance only.
   */
  wafPerMinutePerIp: 360,
  limiterMaxKeys: 5_000,
  /** `s-maxage` in seconds (SPEC 10); `stale-while-revalidate` is twice it. */
  cacheSeconds: {
    tokenInfo: 300,
    tokenPools: 300,
    /** Page 0 of a pool's candles: today's is still growing. */
    poolOhlcv: 300,
    /** A page of days before the day before yesterday: it does not change. */
    poolOhlcvOlder: 7 * 86_400,
    solPrice: 60,
  },
  maxTransactionBase64Chars: 1_644, // ceil(1,232 / 3) x 4
  maxLookupTablesRead: 10,
  maxMultipleAccounts: 100,
  /** R1.1: accounts per page of `getTokenAccountsByOwnerV2` (the provider allows up to 10,000; 1,000 keeps a page near 400 KB). */
  accountsPageLimit: 1_000,
  maxSimulationAccounts: 25,
  maxSignatureStatuses: 30,
} as const;

/** `tokens/multi` takes 50 addresses on the Analyst plan and above (its reference page, read 2026-12-07). */
export const MINT_LIST_MAX = { tokensMulti: 50 } as const;

// R2.1 (planning/R21_DESIGN.md): CoinGecko enrichment.
export const PRICING = {
  /**
   * A price whose pool last traded longer ago than this, with no price by default, is "old". Seven days is CoinGecko's own
   * definition of an inactive pool (changelog, 16 December 2025: "no valid swaps in the past 7 days").
   */
  oldAfterSeconds: 7 * 86_400,
  /** How long a reading is reused (SPEC 10). */
  tokenTtlMs: 30_000,
  solTtlMs: 60_000,
  concurrentBatches: 4,
  /** Token information is asked for this many gap rows (SPEC 5). */
  infoRows: 8,
  /** Of those, kept for the largest old-price holdings. */
  infoOldRows: 2,
} as const;

// R1.1 (planning/R11_DESIGN.md c, d): how much of a wallet the reader takes. Beyond the page cap the reading says so and is partial.
export const READER = {
  /** Pages of `API.accountsPageLimit` per token program: 10,000 accounts per program, 20,000 in all. */
  maxPagesPerProgram: 10,
  /** Addresses per `getMultipleAccounts` (the Solana RPC cap): the wallet's own account first, then mints. */
  addressesPerRead: 100,
  /** Reads in flight at once (Helius allows 10 requests a second on the free plan). */
  concurrency: 3,
  /** Largest `/api/rpc` answer the reader takes, in bytes (a full page of accounts is about 400 KB). */
  maxAnswerBytes: 8_000_000,
} as const;
