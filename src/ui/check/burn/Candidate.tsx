'use client';

// One token the gate has answered for: what Jupiter said and what CoinGecko shows, side by side, what comes back, and for one
// that may be burned, a box that starts empty. Token names are untrusted text and reach the page only as text.
import type { BurnRow } from '@client/burn-controller';
import { shortAddress } from '@core/address';
import { BURN_SCREEN } from '@core/copy/burn-screen';
import { calendarDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import type { GateVerdict } from '@core/gate/evaluator';
import type { DayCandle } from '@core/market-record';

import { formatSol } from '../screen/format';
import { Chart } from '../screen/RecordPanel';

const words = BURN_SCREEN.signal;

/** `market`: an answer that shows a market is jade, one that found none is amber, no answer is quiet. */
type Answer = { readonly market: boolean | null; readonly text: string };

function jupiter(verdict: GateVerdict): Answer {
  const result = verdict.quote?.result;
  if (!result) return { market: null, text: words.notAsked };
  if (result.kind === 'ok') return { market: true, text: words.sells };
  if (result.kind === 'noQuote') return result.scope === 'atAnySize' ? { market: false, text: words.noRoute } : { market: true, text: words.part };
  return { market: null, text: words.notAnswered };
}

function coingecko(verdict: GateVerdict): Answer {
  const { signal, pools, lastMeaningfulDay } = verdict.evidence;
  const read = pools && pools.listed > 0 ? ` · ${words.pools(pools.checked, pools.listed)}` : '';
  if (signal === 'no-pool') return { market: false, text: words.noPool };
  if (signal === 'quiet-pools') return { market: false, text: `${words.quiet}${read}` };
  if (lastMeaningfulDay !== null) return { market: true, text: `${words.traded(calendarDay(lastMeaningfulDay))}${read}` };
  return { market: null, text: `${words.notRead}${read}` };
}

const Signal = ({ source, answer }: { readonly source: string; readonly answer: Answer }) => (
  <div className="bn-signal" data-market={answer.market === null ? 'unknown' : answer.market ? 'yes' : 'no'}>
    <span>{source}</span>
    <b>{answer.text}</b>
  </div>
);

export const nameOf = (row: { readonly name: string | null; readonly unlisted: boolean; readonly mint: string }): string => row.name ?? (row.unlisted ? VIEW_TEXT.unlistedName : shortAddress(row.mint));

interface Props {
  readonly row: BurnRow;
  readonly verdict: GateVerdict | undefined;
  readonly amount: string | null;
  readonly rentLamports: bigint;
  readonly series: readonly DayCandle[];
  readonly locked: boolean;
  readonly onTick: (ticked: boolean) => void;
}

export function Candidate({ row, verdict, amount, rentLamports, series, locked, onTick }: Props) {
  const name = nameOf(row);
  const offered = row.state === 'offered';
  const about = (
    <span className="bn-name">
      <b>{name}</b>
      <small>
        {amount !== null && <span className="ck-figure">{amount}</span>} {row.symbol ?? shortAddress(row.mint)}
      </small>
    </span>
  );
  return (
    <li className="bn-token" data-state={row.state} data-ticked={row.ticked ? '' : undefined}>
      {offered ? (
        <label className="bn-pick">
          <input type="checkbox" checked={row.ticked} aria-label={BURN_SCREEN.tick(`${name}, ${shortAddress(row.mint)}`)} aria-disabled={locked} onChange={(event) => !locked && onTick(event.target.checked)} />
          {about}
        </label>
      ) : (
        <p className="bn-pick">{about}</p>
      )}
      {row.text !== null && <p className="bn-text">{row.text}</p>}
      {verdict && (
        <div className="bn-signals">
          <Signal source={words.jupiter} answer={jupiter(verdict)} />
          <Signal source={words.coingecko} answer={coingecko(verdict)} />
        </div>
      )}
      {series.length >= 2 && <Chart series={series} />}
      {offered && <p className="bn-deposit">{BURN_SCREEN.deposit(formatSol(rentLamports, 6))}</p>}
    </li>
  );
}
