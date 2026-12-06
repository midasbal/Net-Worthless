// Schemas of the CoinGecko answers the app uses, written from the recorded fixtures (test/fixtures/coingecko). Unknown
// extra fields are ignored; a missing or mistyped field makes the whole body `malformed_response` (fail closed: a row is
// never dropped, because dropping it would read as "unlisted"). Prices and reserves are decimal STRINGS and are parsed
// exactly; candle and SOL-price numbers are JSON doubles and are flagged double-sourced.
import 'server-only';

import { z } from 'zod';

import { isMint } from '@core/address';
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
/** A record whose keys are all addresses. */
const mintRecord = <T extends z.ZodType>(value: T) => z.record(z.string(), value).refine((r) => Object.keys(r).every((k) => isMint(k)), { error: 'a key is not an address' });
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

// ---- tokens/multi ----------------------------------------------------------------------------------------------
export const tokensMultiSchema = z
  .object({
    data: z.array(
      z.object({
        attributes: z.object({
          address: mintString,
          name: z.string(),
          symbol: z.string(),
          decimals: z.number().int().min(0).max(255),
          image_url: z.string().nullable().optional(),
          price_usd: optionalDecimal,
          total_reserve_in_usd: optionalDecimal,
          volume_usd: z.object({ h24: optionalDecimal }).optional(),
        }),
        relationships: z.object({ top_pools: z.object({ data: z.array(z.object({ id: z.string() })) }).optional() }).optional(),
      }),
    ),
    included: z.array(z.object({ id: z.string(), type: z.string(), attributes: z.unknown() })).optional(),
  })
  .transform((body, ctx) => {
    const pools = new Map<string, CgPool>();
    for (const item of body.included ?? []) {
      if (item.type !== 'pool') continue;
      const parsed = poolAttributes.safeParse(item.attributes);
      if (!parsed.success) {
        ctx.addIssue({ code: 'custom', message: 'an included pool is malformed' });
        return z.NEVER;
      }
      pools.set(item.id, toPool(parsed.data));
    }
    return body.data.map((row) => ({
      mint: row.attributes.address as Mint,
      name: sanitizeTokenName(row.attributes.name),
      symbol: sanitizeTokenSymbol(row.attributes.symbol),
      decimals: row.attributes.decimals,
      imageUrl: safeImageUrl(row.attributes.image_url),
      priceUsd: row.attributes.price_usd,
      totalReserveUsd: row.attributes.total_reserve_in_usd,
      volume24hUsd: row.attributes.volume_usd?.h24 ?? null,
      topPools: (row.relationships?.top_pools?.data ?? []).flatMap((ref) => {
        const pool = pools.get(ref.id);
        return pool ? [pool] : [];
      }),
    }));
  });
export type CgToken = z.output<typeof tokensMultiSchema>[number];

// ---- token_price (with include_inactive_source) ------------------------------------------------------------------
export const tokenPriceSchema = z
  .object({
    data: z.object({
      attributes: z.object({
        token_prices: mintRecord(z.union([decimalString, z.null()])),
        total_reserve_in_usd: mintRecord(z.union([decimalString, z.null()])).optional(),
        last_trade_timestamp: mintRecord(z.union([timestampSeconds, z.null()])).optional(),
      }),
    }),
  })
  .transform(({ data: { attributes } }) =>
    Object.entries(attributes.token_prices).map(([mint, priceUsd]) => ({
      mint: mint as Mint,
      priceUsd,
      totalReserveUsd: attributes.total_reserve_in_usd?.[mint] ?? null,
      /** Epoch seconds of the last trade of the price-source pool, or null. */
      lastTradeAt: attributes.last_trade_timestamp?.[mint] ?? null,
    })),
  );
export type CgPrice = z.output<typeof tokenPriceSchema>[number];

// ---- token info ---------------------------------------------------------------------------------------------------
const authority = z.string().nullable().optional().transform((v): 'yes' | 'no' | 'unknown' => (v === 'yes' || v === 'no' ? v : 'unknown'));
export const tokenInfoSchema = z
  .object({
    data: z.object({
      attributes: z.object({
        address: mintString,
        gt_score: z.number().nullable().optional(),
        holders: z.object({ count: z.number().int().nonnegative().nullable().optional(), distribution_percentage: z.object({ top_10: optionalDecimal.optional() }).optional() }).nullable().optional(),
        mint_authority: authority,
        freeze_authority: authority,
      }),
    }),
  })
  .transform(({ data: { attributes: a } }) => ({
    mint: a.address as Mint,
    gtScore: a.gt_score ?? null,
    holderCount: a.holders?.count ?? null,
    /** Percent of supply held by the top 10 holders. */
    top10SharePercent: a.holders?.distribution_percentage?.top_10 ?? null,
    mintAuthority: a.mint_authority,
    freezeAuthority: a.freeze_authority,
  }));
export type CgTokenInfo = z.output<typeof tokenInfoSchema>;

// ---- pools of a token -----------------------------------------------------------------------------------------------
export const tokenPoolsSchema = z.object({ data: z.array(z.object({ attributes: poolAttributes })) }).transform(({ data }) => data.map((row) => toPool(row.attributes)));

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
export const solPriceSchema = z.object({ solana: z.object({ usd: z.number().positive() }) }).transform(({ solana }): DoubleSourced => fromJsonDouble(solana.usd));
