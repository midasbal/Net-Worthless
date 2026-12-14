// Figures of one real public wallet (4mAeCB), from the recordings the app's tests use: balances read on 6 Dec (accounts-spam-heavy-*),
// CoinGecko prices and pool money (r21-*, r33-composition*) and Jupiter quotes (r22-quoted-wallets) read on 7 Dec 2026, and
// CoinGecko's coin list read on 10 Dec (coins-list-solana). Nothing here is invented; test/design-lab.test.ts computes them again.
// No total: the wallet holds USDC and USDT, which the recordings price with a reference read on 10 Dec.
import { ROW_NOTES } from '@core/copy/design-lab';

export interface LedgerRow {
  readonly mint: string;
  readonly name: string;
  /** What CoinGecko lists the holding at, as the app writes it. */
  readonly listed: string;
  /** What Jupiter would pay: of the whole holding, or of the part named by `note`. */
  readonly real: string;
  readonly note?: string;
}

export const LEDGER: readonly LedgerRow[] = [
  { mint: 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz', name: 'sHYUSD', listed: '$4,565.09', real: '$4,552.74' },
  { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', name: 'Bonk', listed: '$632.24', real: '$629.36' },
  { mint: 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP', name: 'Epics Token', listed: '$69.76', real: '$13.76', note: ROW_NOTES.part },
  { mint: '9vMJfxuKxXBoEa7rM12mYLMwTacLMLDJqHozw96WQL8i', name: 'UST (Wormhole)', listed: '$60.13', real: '$57.22' },
  { mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo', name: 'BonkEarn', listed: '$13.61', real: '$12.11', note: ROW_NOTES.fee },
  // Of the holdings that sell, the one whose quote is furthest under its listed value for its size: little in its pool, an old price.
  { mint: 'CRMaDAzKCWYbhUfsKYA8448vaA1qUzCETd7gNBDzQ1ks', name: 'Crema', listed: '$2.57', real: '$0.12', note: ROW_NOTES.thinOld },
];

export const HOLDING = {
  mint: 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP',
  name: 'Epics Token',
  symbol: 'EPCT',
  raw: '67156178296',
  decimals: 6,
  listed: '$69.76',
  /** The pool CoinGecko's price comes from. */
  pool: '4mMDm6bhYJ6CsZtFRiYnStmkEjwsR3VtKoNgQumwW9mr',
} as const;

/**
 * The strike's story: a token called Orca whose price is 49 days old and comes from a pool with fifty cents on its other side.
 * CoinGecko lists another mint as Orca. Jupiter was not asked about it in the recording, so no quote is claimed.
 */
export const ORCA_STORY = {
  mint: 'BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x',
  oldValue: '$21,216.17',
  poolMoney: '$0.50',
  pool: 'D1w2XuG1hSFTAAgkBmph7GyQzxan7ygURP5PuASbg1DG',
  otherMint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  otherId: 'orca',
} as const;

/** The x-ray's holdings: what CoinGecko's price puts each at, and what is underneath. */
export const XRAY_ITEMS = [
  { key: 'orca', name: 'Orca', listed: ORCA_STORY.oldValue, listedNote: ROW_NOTES.oldPrice, real: ORCA_STORY.poolMoney, realNote: ROW_NOTES.inPool },
  { key: 'crema', name: 'Crema', listed: '$2.57', listedNote: '', real: '$0.12', realNote: ROW_NOTES.thinOld },
  { key: 'epics', name: 'Epics Token', listed: '$69.76', listedNote: '', real: '$13.76', realNote: ROW_NOTES.part },
  { key: 'bern', name: 'BonkEarn', listed: '$13.61', listedNote: '', real: '$12.11', realNote: ROW_NOTES.fee },
  { key: 'ust', name: 'UST (Wormhole)', listed: '$60.13', listedNote: '', real: '$57.22', realNote: '' },
] as const;
