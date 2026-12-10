// Schemas of the CoinGecko answers the app uses, written from the recorded fixtures (test/fixtures/coingecko). Unknown
// extra fields are ignored; a missing or mistyped field makes the whole body `malformed_response` (fail closed: a row is
// never dropped, because dropping it would read as "unlisted"). Prices and reserves are decimal STRINGS and are parsed
// exactly; candle and SOL-price numbers are JSON doubles and are flagged double-sourced.
import 'server-only';

import { z } from 'zod';

import { isMint } from '@core/address';
import { COIN_INDEX, MONEY_ASSETS, REFERENCE_PRICE_IDS } from '@core/constants';
import { isCoinId } from '@core/links';
import type { PoolMoney } from '@core/market';
import { fromJsonDouble, parseDecimal, tryParseDecimal, type Decimal, type DoubleSourced } from '@core/money';
import { safeImageUrl, sanitizeTokenName, sanitizeTokenSymbol, type UntrustedText } from '@core/untrusted-text';
import type { Mint } from '@core/address';

/** A non-negative decimal string, parsed exactly. */
const decimalString = z
  .string()
  .refine((s) => tryParseDecimal(s) !== undefined && !s.startsWith('-'), { error: 'not a non-negative decimal string' })
  .transform((s) => parseDecimal(s));
const optionalDecimal = z.union([decimalString, z.null()]).optional().transform((v): Decimal | null => v ?? null);
const mintString = z.string().refine((s) => isMint(s), { error: 'not an address' });
const timestampSeconds = z.string().regex(/^\d{1,12}$/).transform((s) => parseInt(s, 10));

const poolAttributes = z.object({
  address: mintString,
  name: z.string(),
  pool_created_at: z.string().nullable().optional(),
  reserve_in_usd: optionalDecimal,
  volume_usd: z.object({ h24: optionalDecimal }).optional(),
});

export interface CgPool {
  readonly address: string;
  readonly name: UntrustedText;
  /** ISO time the pool was created, or null. */
  readonly createdAt: string | null;
  readonly reserveUsd: Decimal | null;
  readonly volume24hUsd: Decimal | null;
}

const toPool = (a: z.output<typeof poolAttributes>): CgPool => ({
  address: a.address,
  name: sanitizeTokenName(a.name),
  createdAt: a.pool_created_at ?? null,
  reserveUsd: a.reserve_in_usd,
  volume24hUsd: a.volume_usd?.h24 ?? null,
});

// With `include_composition`, a pool carries each side's value. Read leniently: a split that cannot be read costs the figure, not
// the price.
const side = z.object({ data: z.object({ id: z.string() }) });
const composition = z.object({
  attributes: z.object({ base_token_liquidity_usd: z.unknown(), quote_token_liquidity_usd: z.unknown() }),
  relationships: z.object({ base_token: side, quote_token: side }),
});

/**
 * The money in a pool a sale of the token could draw on: the other side's value, only when that side is SOL, USDC or USDT. Another
 * token's side is valued at its own price and can be anything (a fake token paired with USDC reads as billions). Null otherwise.
 */
function moneyIn(item: unknown, mint: string): PoolMoney | null {
  const parsed = composition.safeParse(item);
  if (!parsed.success) return null;
  const { attributes: a, relationships: r } = parsed.data;
  const [base, quote] = [r.base_token.data.id.replace('solana_', ''), r.quote_token.data.id.replace('solana_', '')];
  const [other, value] = base === mint ? [quote, a.quote_token_liquidity_usd] : quote === mint ? [base, a.base_token_liquidity_usd] : [null, null];
  const asset = other !== null && Object.hasOwn(MONEY_ASSETS, other) ? MONEY_ASSETS[other as keyof typeof MONEY_ASSETS] : null;
  const usd = typeof value === 'string' ? tryParseDecimal(value) : undefined;
  return asset !== null && usd !== undefined && !usd.lt('0') ? { asset, usd } : null;
}

/**
 * What the pool pairs the token with, from the same composition: `money` (SOL, USDC or USDT), `token` (any other mint: its side is
 * valued at its own price and says nothing about money), or `unknown` (the composition could not be read, or is not about this token).
 */
export type OtherSide = 'money' | 'token' | 'unknown';

function otherSideOf(item: unknown, mint: string): OtherSide {
  const parsed = composition.safeParse(item);
  if (!parsed.success) return 'unknown';
  const [base, quote] = [parsed.data.relationships.base_token.data.id.replace('solana_', ''), parsed.data.relationships.quote_token.data.id.replace('solana_', '')];
  const other = base === mint ? quote : quote === mint ? base : null;
  return other === null ? 'unknown' : Object.hasOwn(MONEY_ASSETS, other) ? 'money' : 'token';
}

export interface CgTopPool extends CgPool {
  readonly money: PoolMoney | null;
  readonly otherSide: OtherSide;
}

// ---- row-level readings ---------------------------------------------------------------------------------------------
// A response whose STRUCTURE is wrong is rejected whole. A single malformed row is different: its token (or pool list) gets
// the explicit state "data unreadable" and the other rows are kept. An unreadable token is NEVER the same as an unlisted one:
// "unlisted" is only what the answer does not contain, and an unreadable token is never priced or treated as "no market".
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What a request for a list of mints came back with: every requested mint is in exactly one of the three. */
export interface MintReadings<T> {
  readonly read: readonly T[];
  /** The answer had a row for it that could not be read. */
  readonly unreadable: readonly Mint[];
  /** The answer has no row for it: CoinGecko does not know it. */
  readonly unlisted: readonly Mint[];
}

const partition = <T extends { mint: Mint }>(requested: readonly string[], read: readonly T[], unreadable: ReadonlySet<string>): MintReadings<T> => ({
  read: requested.flatMap((m) => read.filter((t) => t.mint === m)),
  unreadable: requested.filter((m) => unreadable.has(m)) as Mint[],
  unlisted: requested.filter((m) => !unreadable.has(m) && !read.some((t) => t.mint === m)) as Mint[],
});

// ---- tokens/multi ----------------------------------------------------------------------------------------------
const tokenRow = z.object({
  attributes: z.object({
    address: mintString,
    name: z.string(),
    symbol: z.string(),
    decimals: z.number().int().min(0).max(255),
    image_url: z.string().nullable().optional(),
    price_usd: optionalDecimal,
    total_reserve_in_usd: optionalDecimal,
    volume_usd: z.object({ h24: optionalDecimal }).optional(),
    /** Only in an answer asked with `include_inactive_source`: the last trade of the pool the price comes from. */
    last_trade_timestamp: z.union([timestampSeconds, z.null()]).optional(),
  }),
  relationships: z.object({ top_pools: z.object({ data: z.array(z.object({ id: z.string() })) }).optional() }).optional(),
});

export interface CgToken {
  readonly mint: Mint;
  readonly name: UntrustedText;
  readonly symbol: UntrustedText;
  readonly decimals: number;
  readonly imageUrl: string | null;
  readonly priceUsd: Decimal | null;
  readonly totalReserveUsd: Decimal | null;
  readonly volume24hUsd: Decimal | null;
  readonly topPools: readonly CgTopPool[];
  /** Epoch seconds; null when the answer carries none. */
  readonly lastTradeAt: number | null;
}

/** The mint a row is about, from its address attribute and its id; undefined when it cannot be told (then the body is rejected). */
function rowMint(row: unknown): string | undefined {
  if (!isRecord(row)) return undefined;
  const attributes = row['attributes'];
  const fromAddress = isRecord(attributes) && typeof attributes['address'] === 'string' && isMint(attributes['address']) ? attributes['address'] : undefined;
  const id = row['id'];
  const match = typeof id === 'string' ? /^solana_(.+)$/.exec(id) : null;
  const fromId = match?.[1] !== undefined && isMint(match[1]) ? match[1] : undefined;
  if (fromAddress !== undefined && fromId !== undefined && fromAddress !== fromId) return undefined;
  return fromAddress ?? fromId;
}

export function tokensMultiSchemaFor(requested: readonly string[]) {
  const wanted = new Set(requested);
  return {
    safeParse(body: unknown): { success: true; data: MintReadings<CgToken> } | { success: false } {
      if (!isRecord(body) || !Array.isArray(body['data']) || (body['included'] !== undefined && !Array.isArray(body['included']))) return { success: false };
      const included = new Map<string, CgPool | 'unreadable'>();
      const items = new Map<string, unknown>();
      for (const item of (body['included'] ?? []) as unknown[]) {
        if (!isRecord(item) || typeof item['id'] !== 'string' || item['type'] !== 'pool') continue;
        const parsed = poolAttributes.safeParse(item['attributes']);
        included.set(item['id'], parsed.success ? toPool(parsed.data) : 'unreadable');
        items.set(item['id'], item);
      }
      const tokens = new Map<string, CgToken>();
      const unreadable = new Set<string>();
      const seen = new Set<string>();
      for (const row of body['data'] as unknown[]) {
        const mint = rowMint(row);
        if (mint === undefined) return { success: false }; // a row that cannot be attributed could hide a requested mint
        if (!wanted.has(mint)) continue;
        if (seen.has(mint)) {
          unreadable.add(mint); // two rows for one mint: neither can be trusted
          continue;
        }
        seen.add(mint);
        const parsed = tokenRow.safeParse(row);
        const refs = parsed.success ? (parsed.data.relationships?.top_pools?.data ?? []) : [];
        const pools = refs.map((ref) => included.get(ref.id));
        if (!parsed.success || pools.some((p) => p === undefined || p === 'unreadable')) {
          unreadable.add(mint);
          continue;
        }
        const a = parsed.data.attributes;
        tokens.set(mint, {
          mint: a.address as Mint,
          name: sanitizeTokenName(a.name),
          symbol: sanitizeTokenSymbol(a.symbol),
          decimals: a.decimals,
          imageUrl: safeImageUrl(a.image_url),
          priceUsd: a.price_usd,
          totalReserveUsd: a.total_reserve_in_usd,
          volume24hUsd: a.volume_usd?.h24 ?? null,
          topPools: (pools as CgPool[]).map((pool, i) => ({ ...pool, money: moneyIn(items.get(refs[i]?.id ?? ''), mint), otherSide: otherSideOf(items.get(refs[i]?.id ?? ''), mint) })),
          lastTradeAt: a.last_trade_timestamp ?? null,
        });
      }
      for (const mint of unreadable) tokens.delete(mint);
      return { success: true, data: partition(requested, [...tokens.values()], unreadable) };
    },
  };
}

// ---- token info ---------------------------------------------------------------------------------------------------
const authority = z.string().nullable().optional().transform((v): 'yes' | 'no' | 'unknown' => (v === 'yes' || v === 'no' ? v : 'unknown'));
export const tokenInfoSchema = z
  .object({
    data: z.object({
      attributes: z.object({
        address: mintString,
        gt_score: z.number().nullable().optional(),
        holders: z.object({ count: z.number().int().nonnegative().nullable().optional(), last_updated: z.string().nullable().optional(), distribution_percentage: z.object({ top_10: optionalDecimal.optional() }).optional() }).nullable().optional(),
        mint_authority: authority,
        freeze_authority: authority,
      }),
    }),
  })
  .transform(({ data: { attributes: a } }) => ({
    mint: a.address as Mint,
    gtScore: a.gt_score ?? null,
    holderCount: a.holders?.count ?? null,
    /** When CoinGecko last counted the holders (ISO time); it can be days behind. */
    holdersAsOf: a.holders?.last_updated ?? null,
    /** Percent of supply held by the top 10 holders. */
    top10SharePercent: a.holders?.distribution_percentage?.top_10 ?? null,
    mintAuthority: a.mint_authority,
    freezeAuthority: a.freeze_authority,
  }));
export type CgTokenInfo = z.output<typeof tokenInfoSchema>;

// ---- pools of a token -----------------------------------------------------------------------------------------------
export type PoolList =
  | { readonly state: 'ok'; readonly pools: readonly CgPool[] }
  /** At least one pool row could not be read: the list is incomplete, so nothing may be concluded from it (never "no market"). */
  | { readonly state: 'unreadable'; readonly pools: readonly CgPool[]; readonly unreadableRows: number };

export const tokenPoolsSchema = {
  safeParse(body: unknown): { success: true; data: PoolList } | { success: false } {
    if (!isRecord(body) || !Array.isArray(body['data'])) return { success: false };
    const pools: CgPool[] = [];
    let unreadableRows = 0;
    for (const row of body['data'] as unknown[]) {
      const parsed = z.object({ attributes: poolAttributes }).safeParse(row);
      if (parsed.success) pools.push(toPool(parsed.data.attributes));
      else unreadableRows += 1;
    }
    return { success: true, data: unreadableRows === 0 ? { state: 'ok', pools } : { state: 'unreadable', pools, unreadableRows } };
  },
};

// ---- OHLCV day candles ----------------------------------------------------------------------------------------------
const candleRow = z.tuple([z.number().int().nonnegative(), z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative()]);
export const ohlcvSchema = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(candleRow) }) }) }).transform(({ data }) =>
  data.attributes.ohlcv_list.map(([timestamp, open, high, low, close, volume]) => ({
    /** Epoch seconds of the start of the UTC day. */
    timestamp,
    open: fromJsonDouble(open).value,
    high: fromJsonDouble(high).value,
    low: fromJsonDouble(low).value,
    close: fromJsonDouble(close).value,
    volumeUsd: fromJsonDouble(volume).value,
  })),
);
export interface Candle {
  readonly timestamp: number;
  readonly open: Decimal;
  readonly high: Decimal;
  readonly low: Decimal;
  readonly close: Decimal;
  readonly volumeUsd: Decimal;
}

// ---- SOL price -------------------------------------------------------------------------------------------------------
const referenceUsd = (entry: unknown): Decimal | undefined =>
  isRecord(entry) && typeof entry['usd'] === 'number' && Number.isFinite(entry['usd']) && entry['usd'] > 0 ? fromJsonDouble(entry['usd']).value : undefined;

/** SOL in USD, and with it CoinGecko's reference price of each asset in `REFERENCE_PRICE_IDS` that came back readable (by mint). */
export interface ReferencePrices extends DoubleSourced {
  readonly reference: Readonly<Record<string, Decimal>>;
}

export const solPriceSchema = z
  .object({ solana: z.object({ usd: z.number().positive() }), 'usd-coin': z.unknown().optional(), tether: z.unknown().optional() })
  .transform((a): ReferencePrices => {
    const sol = fromJsonDouble(a.solana.usd);
    const byId: Record<string, Decimal | undefined> = { solana: sol.value, 'usd-coin': referenceUsd(a['usd-coin']), tether: referenceUsd(a.tether) };
    const reference = Object.entries(REFERENCE_PRICE_IDS).flatMap(([mint, id]) => (byId[id] ? [[mint, byId[id]] as const] : []));
    return { ...sol, reference: Object.fromEntries(reference) };
  });

// ---- the list of coins with a Solana address (R-N2) ------------------------------------------------------------------------
export interface ListedCoin {
  /** CoinGecko's id for the coin when it has the shape of one (a link is made from it); else null. */
  readonly id: string | null;
  readonly name: UntrustedText;
  readonly symbol: UntrustedText;
  readonly mint: Mint;
}

/**
 * `/coins/list?include_platform=true` answers every coin of every chain (20,952 on 2026-12-10); only those with a valid Solana
 * address are kept, their text sanitised. An answer that is not a list, is far larger than a list can be, or has no Solana coin at
 * all is not read (a broken answer must not become an empty index that says nothing).
 */
export const coinListSchema = {
  safeParse(body: unknown): { success: true; data: ListedCoin[] } | { success: false } {
    if (!Array.isArray(body) || body.length > COIN_INDEX.maxCoins) return { success: false };
    const coins: ListedCoin[] = [];
    for (const item of body as unknown[]) {
      if (!isRecord(item) || !isRecord(item['platforms'])) continue;
      const mint = item['platforms']['solana'];
      if (typeof mint !== 'string' || !isMint(mint)) continue;
      coins.push({ id: isCoinId(item['id']) ? item['id'] : null, name: sanitizeTokenName(item['name']), symbol: sanitizeTokenSymbol(item['symbol']), mint });
    }
    return coins.length > 0 ? { success: true, data: coins } : { success: false };
  },
};
