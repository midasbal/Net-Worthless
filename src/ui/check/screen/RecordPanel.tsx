// The market record of one holding (SPEC 4.3): CoinGecko's daily closes as a flat chart, then the engine's own sentences. Asked
// for when the drawer that holds it opens.
import { useEffect } from 'react';

import type { RecordView } from '@client/wallet-view';
import { calendarDay, timeOfDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import type { DayCandle } from '@core/market-record';
import { formatPriceUsd } from '@core/money';

import { Attribution } from './Attribution';

const WIDTH = 600;
const HEIGHT = 140;
/** Up to this many days, each gets its own mark. */
const SPARSE = 45;
/** Days this far apart are not joined by a line: nothing is drawn for what was not traded. */
const BREAK_SECONDS = 14 * 86_400;

export function Chart({ series }: { readonly series: readonly DayCandle[] }) {
  const first = series[0];
  const last = series.at(-1);
  if (!first || !last || series.length < 2) return <p className="ck-note">{VIEW_TEXT.record.noChart}</p>;
  const high = series.reduce((top, c) => (c.close.gt(top.close) ? c : top), first);
  const top = Number(high.close.toString());
  const span = last.timestamp - first.timestamp || 1;
  const at = (c: DayCandle) => `${(((c.timestamp - first.timestamp) / span) * (WIDTH - 10) + 5).toFixed(1)} ${(HEIGHT - 5 - (top > 0 ? Number(c.close.toString()) / top : 0) * (HEIGHT - 10)).toFixed(1)}`;
  // A day with no neighbour is still seen: a line of no length with a round cap is a dot.
  const path = series.map((c, i) => `${i === 0 || c.timestamp - (series[i - 1] as DayCandle).timestamp > BREAK_SECONDS ? `M${at(c)}h0` : `L${at(c)}`}`).join('');
  const [from, to, highest, latest] = [calendarDay(first.timestamp), calendarDay(last.timestamp), formatPriceUsd(high.close), formatPriceUsd(last.close)];
  return (
    <figure className="ck-chart">
      <span className="ck-chart-high">{highest}</span>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={VIEW_TEXT.record.chartLabel(from, to, highest, latest)}>
        <path className="ck-axis" d={`M0.5 0V${HEIGHT - 0.5}H${WIDTH}`} />
        {/* A record of a few days is mostly gaps: each of its days is marked, so that one is not lost. */}
        {series.length <= SPARSE && <path className="ck-days" d={series.map((c) => `M${at(c)}h0`).join('')} />}
        <path className="ck-line" d={path} />
      </svg>
      <span className="ck-chart-days" aria-hidden="true">
        <span>{from}</span>
        <span>{to}</span>
      </span>
      <figcaption className="ck-note">{VIEW_TEXT.record.chartNote}</figcaption>
    </figure>
  );
}

interface Props {
  readonly mint: string;
  readonly record: RecordView | undefined;
  readonly unavailable: boolean;
  readonly onOpen: (mint: string) => void;
}

export function RecordPanel({ mint, record, unavailable, onOpen }: Props) {
  useEffect(() => {
    if (!unavailable) onOpen(mint);
    // Asked once, when the drawer opens.
  }, [mint, unavailable, onOpen]);

  const failed = record?.state === 'done' && (record.outcome === 'unavailable' || record.outcome === 'unreadable');
  return (
    <section className="ck-record" aria-busy={record?.state === 'loading'}>
      <h3>{VIEW_TEXT.record.title}</h3>
      {unavailable ? (
        <p className="ck-note">{VIEW_TEXT.record.unavailable}</p>
      ) : !record || record.state === 'loading' ? (
        <div className="ck-waiting">
          <span className="ck-still ck-still-chart" />
          <p className="ck-note">{VIEW_TEXT.record.loading}</p>
        </div>
      ) : (
        <div className="ck-arrive">
          {record.series.length > 0 && <Chart series={record.series} />}
          <ul className="ck-record-lines">
            {record.lines.map((line) => (
              <li key={line.fact}>{line.text}</li>
            ))}
          </ul>
          <p className="ck-note">{VIEW_TEXT.record.readAt(timeOfDay(record.readAt))}</p>
          {/* SPEC 7: one attribution for each market record, which is CoinGecko's own data. Nothing of Jupiter's is in it. */}
          <Attribution coingecko jupiter={false} />
          {failed && (
            <button type="button" className="ck-small-button" onClick={() => onOpen(mint)}>
              {VIEW_TEXT.record.again}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
