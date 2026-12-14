// Figures of one real public wallet (4mAeCB), from the recordings the app's tests use: balances read on 6 Dec, CoinGecko prices and
// Jupiter quotes read on 7 Dec 2026 (fixtures r21-* and r22-quoted-wallets). Nothing here is invented; test/design-lab.test.ts
// computes them again from the recordings and fails if one differs.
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

export const LEDGER_TOTAL = { listed: '$6,087.55', real: '$5,981.13' } as const;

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
