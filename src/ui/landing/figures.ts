// The landing page's figures. Holdings: one real public wallet (4mAeCB), from the recordings the app's tests use (balances 6 Dec,
// CoinGecko prices and pool figures and Jupiter quotes 7 Dec, CoinGecko's coin list 10 Dec 2026). Runs: three mainnet transactions
// of the project's test wallet, 10 Dec 2026 (test/fixtures/solana-rpc/run-*.json). test/landing.test.ts computes every one again.
import { STATEMENT_TEXT } from '@core/copy/landing';
import { renderFact, type Fact, type FactInput } from '@core/evidence';
import { parseDecimal } from '@core/money';

const usd = (text: string) => parseDecimal(text);
const pool = (target: string) => ({ kind: 'pool' as const, target });
const soldAndTraded = (volume: string, days: number): FactInput[] => [{ id: 'volume-24h', usd: usd(volume) }, { id: 'last-trade', days }];

export interface Row {
  readonly mint: string;
  readonly name: string;
  /** What CoinGecko's price puts the holding at, as the app writes it. */
  readonly listed: string;
  readonly listedNote?: string;
  /** What Jupiter would pay for the holding (or the part the note names); for the old-price row, the money in its pool. */
  readonly real: string;
  readonly realNote?: string;
  /** The app's own evidence line for this holding, built by the app's own renderer. Empty within 3 % of the listed value. */
  readonly facts: readonly Fact[];
}

const row = (about: Omit<Row, 'facts'>, facts: readonly FactInput[]): Row => ({ ...about, facts: facts.map(renderFact) });

export const HELD = 174;

export const ORCA = {
  mint: 'BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x',
  /** CoinGecko's onchain price times the balance. The app marks it an old price and leaves it out of the listed total. */
  value: '$21,216.17',
  poolMoney: '$0.50',
  pool: 'D1w2XuG1hSFTAAgkBmph7GyQzxan7ygURP5PuASbg1DG',
  otherMint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
} as const;

export const ROWS: readonly Row[] = [
  row({ mint: ORCA.mint, name: 'Orca', listed: ORCA.value, listedNote: STATEMENT_TEXT.notes.oldPrice, real: ORCA.poolMoney, realNote: STATEMENT_TEXT.notes.inPool }, [
    { id: 'old-price', usd: usd('21216.17'), days: 49 },
    { id: 'pool-money', money: { asset: 'USDC', usd: usd('0.50') }, link: pool(ORCA.pool) },
    { id: 'volume-24h', usd: usd('0') },
    { id: 'other-listing', name: 'Orca', symbol: 'ORCA', mint: ORCA.otherMint, link: { kind: 'coin', target: 'orca' } },
  ]),
  row({ mint: 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz', name: 'sHYUSD', listed: '$4,565.09', real: '$4,552.74' }, []),
  row({ mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', name: 'Bonk', listed: '$632.24', real: '$629.36' }, []),
  row({ mint: 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP', name: 'Epics Token', listed: '$69.76', real: '$13.76', realNote: STATEMENT_TEXT.notes.part }, [
    ...soldAndTraded('2.18', 0),
    { id: 'not-at-once', part: { percent: usd('43'), usd: usd('13.76') } },
  ]),
  row({ mint: '9vMJfxuKxXBoEa7rM12mYLMwTacLMLDJqHozw96WQL8i', name: 'UST (Wormhole)', listed: '$60.13', real: '$57.22' }, soldAndTraded('129.95', 0)),
  row({ mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo', name: 'BonkEarn', listed: '$13.61', real: '$12.11', realNote: STATEMENT_TEXT.notes.fee }, [
    { id: 'pool-money', money: { asset: 'SOL', usd: usd('123843.34') }, link: pool('Ebbpz3PWLaQxj2oyK967RgEPbcPypjQCoZ3tpB4fwLsk') },
    ...soldAndTraded('30.76', 0),
    { id: 'transfer-fee' },
  ]),
  row({ mint: 'CRMaDAzKCWYbhUfsKYA8448vaA1qUzCETd7gNBDzQ1ks', name: 'Crema', listed: '$2.57', real: '$0.12' }, [
    { id: 'pool-money', money: { asset: 'SOL', usd: usd('0.21') }, link: pool('5bmBcLeRMwwLTAeNqXTYQ5Shgxh3gHZSe5D6HP44YbM3') },
    ...soldAndTraded('0', 6),
  ]),
];

/** How the test wallet was set up (test/fixtures/solana-rpc/seed-transactions.json): the day in UTC, and what the chain shows. */
export const SEED = { date: '10 Dec 2026', bought: 5, minted: 8, first: '49gpFAx7G1p22zMZaBtCda48EzNb7Xv3ASrWvBeBYmhgDdgQGbSprw6Ld7pwPJN6EgZb1LbxM5sbERy36MbK2NPK' } as const;

export const RUNS = {
  /** Lamports in the test wallet: before the close and after the sale, with nothing between them but these three. */
  solAdded: '0.020978115',
  /** The same, to three places, for the large figure. */
  solAddedRounded: '0.021',
  close: { signature: 'u2Myj1b6UTCKU7gYpqHLWWKCEWq7uGu9MtGjZ8dC9tFjQM7jBkWk4b4YMnbLDqCziXH5M9jZu9zhsc7B4Z59rqA', accounts: 5, sol: '0.0038419', change: '0.00383656' },
  burn: { signature: '31x91vzzqQn2nkhdYMTKtCxTfWtcQYLDPoMp6N647nVPPTMrPntmodwHGHdwMMfe65qAjEdpk24iajxcvqMCEV75', amount: '998.01', typed: '66ia', change: '0.000792936' },
  sale: { signature: '2Yq3fdc82XKtWpdbYLL8XX4rZruGCVNayyj3LButxhy7EcWpmWky4bXCeu48SfsADvx8sUMeYU5ouxgX53WJbdXe', amount: '510,492.91668', arrived: '0.016355703', minimum: '0.016200243', change: '0.016348619' },
} as const;
