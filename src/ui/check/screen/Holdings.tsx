// Every holding, ordered by the size of its gap, a page at a time so that a wallet of hundreds stays quick. While quotes are
// arriving the order is by listed value, so that rows do not move under the reader.
import { useCallback, useMemo, useRef, useState } from 'react';

import type { ViewRow, WalletView } from '@client/wallet-view';
import { VIEW_TEXT } from '@core/copy/wallet-screen';
import { sub, ZERO, type Decimal } from '@core/money';

import { Attribution } from './Attribution';
import { Row, rowName } from './Row';

const PAGE = 50;
/** The filters that are there from the start; the others join once prices have said what a holding is. */
const ALWAYS: readonly string[] = ['all', 'sellable', 'cannot'];

type Filter = keyof typeof VIEW_TEXT.filter;
type Order = keyof typeof VIEW_TEXT.sort;

const FILTERS: Record<Exclude<Filter, 'all'>, string> = { sellable: 'Sellable', cannot: 'CantSellNow', blocked: 'Blocked', collectibles: 'Collectible', dust: 'Dust' };

const listedOf = ({ holding }: ViewRow): Decimal | null => holding.listedValueUsd;
/** Listed less what would be had; null where that is not yet known. */
const gapOf = (row: ViewRow): Decimal | null => {
  const listed = row.holding.listedValueUsd;
  const { quote } = row.holding;
  if (!listed || quote.kind === 'pending' || quote.kind === 'error') return null;
  return sub(listed, row.sellUsd ?? ZERO);
};
const sellOf = (row: ViewRow): Decimal | null => row.sellUsd;

/** Largest first, and what has no figure after what has one. */
const byFigure = (of: (row: ViewRow) => Decimal | null) => (a: ViewRow, b: ViewRow) => {
  const [x, y] = [of(a), of(b)];
  const first = x && y ? y.cmp(x) : x ? -1 : y ? 1 : 0;
  if (first !== 0) return first;
  const [p, q] = [a.holding.listedValueUsd ?? a.holding.oldValueUsd, b.holding.listedValueUsd ?? b.holding.oldValueUsd];
  return (p && q ? q.cmp(p) : p ? -1 : q ? 1 : 0) || (a.holding.mint < b.holding.mint ? -1 : 1);
};

const ORDERS: Record<Order, (a: ViewRow, b: ViewRow) => number> = {
  gap: byFigure(gapOf),
  listed: byFigure(listedOf),
  sell: byFigure(sellOf),
  name: (a, b) => rowName(a).localeCompare(rowName(b), 'en') || (a.holding.mint < b.holding.mint ? -1 : 1),
};

interface Props {
  readonly view: WalletView;
  readonly onRecord: (mint: string) => void;
  readonly onRefresh: () => void;
  /** Present only when the connected wallet is the one on screen. */
  readonly onSell?: ((mint: string) => void) | undefined;
}

export function Holdings({ view, onRecord, onRefresh, onSell }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const refresh = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [chosen, setOrder] = useState<Order>('gap');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((mint: string) => {
    setOpen((before) => {
      const after = new Set(before);
      if (!after.delete(mint)) after.add(mint);
      return after;
    });
  }, []);
  const settled = view.phase === 'ready';
  const order: Order = !settled && chosen === 'gap' ? 'listed' : chosen;
  const counts = useMemo(() => Object.fromEntries(Object.entries(FILTERS).map(([key, status]) => [key, view.rows.filter((r) => r.holding.status === status).length])), [view.rows]);
  const rows = useMemo(() => [...(filter === 'all' ? view.rows : view.rows.filter((r) => r.holding.status === FILTERS[filter]))].sort(ORDERS[order]), [view.rows, filter, order]);
  if (view.rows.length === 0) return null;
  const fallback = view.coingecko.unavailable;
  const page = rows.slice(0, shown);
  return (
    <section className="ck-holdings" aria-labelledby="ck-holdings-h">
      <div className="ck-tools">
        <h2 id="ck-holdings-h">{VIEW_TEXT.holdings(view.rows.length)}</h2>
        <label className="ck-order">
          <span>{VIEW_TEXT.sortLabel}</span>
          <select value={chosen} onChange={(event) => setOrder(event.target.value as Order)}>
            {(Object.keys(VIEW_TEXT.sort) as Order[]).map((key) => (
              <option key={key} value={key}>
                {VIEW_TEXT.sort[key]}
              </option>
            ))}
          </select>
        </label>
        <button ref={refresh} type="button" className="ck-small-button" onClick={() => settled && !view.refreshing && onRefresh()} aria-disabled={!settled || view.refreshing}>
          {VIEW_TEXT.refresh}
        </button>
      </div>
      <div className="ck-filters" role="group" aria-label={VIEW_TEXT.filterLabel}>
        {(Object.keys(VIEW_TEXT.filter) as Filter[])
          .filter((key) => ALWAYS.includes(key) || (view.phase !== 'pricing' && (counts[key] ?? 0) > 0))
          .map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              disabled={key !== 'all' && counts[key] === 0}
              onClick={() => {
                setFilter(key);
                setShown(PAGE);
              }}
            >
              {VIEW_TEXT.filter[key]}
              {key !== 'all' && <span className="ck-figure">{counts[key]}</span>}
            </button>
          ))}
      </div>
      <p className="ck-note ck-list-note">{view.waiting ? VIEW_TEXT.waiting : !settled && chosen === 'gap' ? VIEW_TEXT.sortWaits : VIEW_TEXT.quotesMove}</p>
      <Attribution coingecko={!fallback} />
      <div className="ck-columns" aria-hidden="true">
        <span>{VIEW_TEXT.column.token}</span>
        <span>{VIEW_TEXT.column.listed}</span>
        <span>{VIEW_TEXT.column.sell}</span>
      </div>
      {/* A new list when the order changes by itself, so that rows are replaced and not slid under the reader. */}
      <ul key={order} ref={list} className="ck-rows ck-arrive">
        {page.map((row) => (
          <Row
            key={row.holding.mint}
            row={row}
            open={open.has(row.holding.mint)}
            record={view.records.get(row.holding.mint)}
            jupiterPrice={view.jupiterPrices?.rows.get(row.holding.mint)?.text}
            unavailable={fallback}
            onToggle={toggle}
            onRecord={onRecord}
            onSell={onSell}
          />
        ))}
      </ul>
      {rows.length > page.length && (
        <button
          type="button"
          className="ck-more"
          onClick={() => {
            // With nothing left to show the button goes away: the focus moves to the first row it brought.
            if (rows.length <= shown + PAGE) queueMicrotask(() => list.current?.querySelectorAll<HTMLButtonElement>('.ck-row-top')[shown]?.focus());
            setShown((n) => n + PAGE);
          }}
        >
          {VIEW_TEXT.more(Math.min(PAGE, rows.length - page.length))}
        </button>
      )}
    </section>
  );
}
