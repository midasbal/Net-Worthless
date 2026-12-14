// The headline: what CoinGecko lists, what would really sell, the gap between them, and the wallet's own SOL beside them. A figure
// still being worked out says so and is never dressed as final; an unknown one is a dash with its reason, never zero.
import type { WalletView } from '@client/wallet-view';
import { shownGapPercent } from '@core/aggregate';
import { timeOfDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import { add, formatUsd, parseDecimal, ZERO } from '@core/money';
import { lamportsUsd } from '@core/sellable';

import { Attribution } from './Attribution';
import { formatSol } from './format';

/** An empty line that holds its place until its figure arrives. */
const NOT_YET = '\u00a0';
/** A difference under five cents is not said, as for a gap row. */
const SHOWN_FROM = parseDecimal('0.05');

interface FigureProps {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'real' | 'plain';
  readonly struck?: boolean;
  readonly notes: readonly (string | null)[];
}

function Figure({ label, value, tone = 'plain', struck = false, notes }: FigureProps) {
  return (
    <div className={`ck-headline ck-headline-${tone}`}>
      <dt>{label}</dt>
      <dd>
        {struck ? (
          <s className="ck-struck">
            {value}
            <i aria-hidden="true" />
          </s>
        ) : (
          <b>{value}</b>
        )}
        {notes.map((note) => note !== null && <small key={note}>{note}</small>)}
      </dd>
    </div>
  );
}

const Line = ({ label, value }: { readonly label: string; readonly value: string }) => (
  <div>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

export function Summary({ view }: { readonly view: WalletView }) {
  const { valuation, reading, quoted, phase } = view;
  if (!valuation || !reading) return null;
  const { listed, couldSell, cannotSell, gap, rent, notCounted, oldPrices, smallerSales } = valuation;
  const fallback = view.coingecko.unavailable;
  const pending = phase === 'pricing' || phase === 'quoting';
  const money = (usd: typeof listed.usd, rounding: 'down' | 'half-up') => (usd ? formatUsd(usd, rounding) : VIEW_TEXT.none);
  const unanswered = notCounted.errors.count;
  // The gap is said only of outcomes that are known: what sells below its listing, and what cannot be sold.
  const known = !pending && gap ? add(gap.belowListedUsd, gap.cannotSellUsd) : null;
  const leftOut = gap ? add(gap.smallerSalesUsd, gap.notYetKnownUsd) : ZERO;
  const gapUsd = known && !(known.eq(ZERO) && leftOut.gt(SHOWN_FROM)) ? known : null;
  const gapIsReal = gapUsd !== null && gapUsd.gt(SHOWN_FROM);
  const share = gapIsReal && listed.usd ? shownGapPercent(gapUsd, listed.usd) : null;
  const between = couldSell.quotedBetween;
  const price = view.sol;
  const jupiter = view.jupiterPrices?.total;

  const counted: (string | null)[] = [
    notCounted.dust.count > 0 ? VIEW_TEXT.notCounted.dust(notCounted.dust.count) : null,
    !fallback && notCounted.unlisted > 0 ? VIEW_TEXT.notCounted.unlisted(notCounted.unlisted) : null,
    notCounted.collectibles > 0 ? VIEW_TEXT.notCounted.collectibles(notCounted.collectibles) : null,
    notCounted.emptyPool.count > 0 ? VIEW_TEXT.notCounted.emptyPool(notCounted.emptyPool.count) : null,
    notCounted.unreadable > 0 ? VIEW_TEXT.notCounted.unreadable(notCounted.unreadable) : null,
    !fallback && !pending && notCounted.unchecked > 0 ? VIEW_TEXT.notCounted.unchecked(notCounted.unchecked) : null,
    unanswered > 0 && !pending ? VIEW_TEXT.notCounted.errors(unanswered) : null,
    notCounted.unreadableAccounts > 0 ? VIEW_TEXT.notCounted.accounts(notCounted.unreadableAccounts) : null,
  ];
  const notes = counted.filter((n) => n !== null);
  const verdict = () => {
    if (pending) return VIEW_TEXT.verdictWaits;
    if (cannotSell.usd?.gt(SHOWN_FROM)) return VIEW_TEXT.cannotSell(formatUsd(cannotSell.usd, 'half-up'));
    return cannotSell.complete ? VIEW_TEXT.allQuoted : VIEW_TEXT.verdictUnknown;
  };

  return (
    <section className="ck-summary">
      <dl className="ck-headlines">
        <Figure
          label={VIEW_TEXT.listed}
          value={phase === 'pricing' && view.pricedAt === null ? VIEW_TEXT.checking : money(listed.usd, 'half-up')}
          struck={gapIsReal}
          notes={[listed.why, view.pricedAt !== null && listed.usd ? VIEW_TEXT.listedSource(timeOfDay(view.pricedAt)) : null]}
        />
        <Figure
          label={VIEW_TEXT.couldSell}
          tone="real"
          value={pending && couldSell.count === 0 ? VIEW_TEXT.checking : money(couldSell.usd, 'down')}
          notes={[
            couldSell.why,
            between ? VIEW_TEXT.quotesSource(timeOfDay(between[0]), timeOfDay(between[1])) : null,
            between ? (pending ? VIEW_TEXT.soFar : unanswered > 0 ? VIEW_TEXT.incomplete(unanswered) : VIEW_TEXT.allIn) : null,
          ]}
        />
        <Figure
          label={VIEW_TEXT.gap}
          value={pending ? VIEW_TEXT.checking : gapUsd ? formatUsd(gapUsd, 'half-up') : VIEW_TEXT.none}
          notes={[share ? VIEW_TEXT.gapShare(share) : null, !pending && gap && leftOut.gt(SHOWN_FROM) ? VIEW_TEXT.gapLeftOut(formatUsd(leftOut, 'half-up')) : null]}
        />
        <Figure
          label={VIEW_TEXT.sol}
          value={reading.solLamports === null ? VIEW_TEXT.none : `${formatSol(reading.solLamports)} SOL`}
          notes={[
            reading.solLamports !== null && price ? formatUsd(lamportsUsd(reading.solLamports, price.usd), 'down') : NOT_YET,
            VIEW_TEXT.solNote,
            price ? VIEW_TEXT.solSource(VIEW_TEXT.priceSource[price.source], timeOfDay(price.at)) : null,
          ]}
        />
      </dl>

      <svg className="ck-progress" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" data-on={(phase === 'quoting' || view.refreshing) && quoted.total > 0 ? '' : undefined}>
        <rect width={quoted.total > 0 ? (quoted.done / quoted.total) * 100 : 0} height="1" />
      </svg>

      <p className="ck-verdict">{jupiter ? jupiter.text : verdict()}</p>

      <dl className="ck-lines">
        {!fallback && (
          <>
            <Line label={VIEW_TEXT.lines.oldPrices} value={formatUsd(oldPrices.usd, 'half-up')} />
            <Line label={VIEW_TEXT.lines.beyondListed} value={pending ? VIEW_TEXT.checking : couldSell.beyondListedUsd ? formatUsd(couldSell.beyondListedUsd, 'down') : VIEW_TEXT.none} />
          </>
        )}
        <Line label={VIEW_TEXT.lines.smallerSales} value={pending ? VIEW_TEXT.checking : formatUsd(smallerSales.listedUsd, 'half-up')} />
        <Line label={VIEW_TEXT.lines.rent} value={rent.accounts === 0 ? VIEW_TEXT.nothing : `${VIEW_TEXT.rent(formatSol(rent.lamports), rent.accounts)}${rent.usd ? ` · ${formatUsd(rent.usd, 'down')}` : ''}`} />
        <Line label={VIEW_TEXT.lines.notCounted} value={notes.length > 0 ? notes.join(' · ') : VIEW_TEXT.nothing} />
      </dl>
      {valuation.solCheck && <p className="ck-note ck-care">{valuation.solCheck.text}</p>}
      {view.rows.length === 0 && <Attribution coingecko={!fallback} jupiter={false} />}
    </section>
  );
}
