// One holding: what CoinGecko lists it at beside what Jupiter would pay, the engine's own sentences, and a drawer with the rest.
// Token names are untrusted text and reach the page only as text.
import { memo, useState } from 'react';

import type { RecordView, ViewRow } from '@client/wallet-view';
import { shortAddress } from '@core/address';
import { ordinaryGap, shownGapPercent } from '@core/aggregate';
import { saleOffer } from '@core/part-sale';
import { SALE_SCREEN } from '@core/copy/sale-screen';
import { LINK_LABEL, RISK_LABEL } from '@core/copy/evidence';
import { VIEW_TEXT } from '@core/copy/wallet-screen';
import type { Fact } from '@core/evidence';
import { linkTo } from '@core/links';
import { formatUsd, sub, ZERO } from '@core/money';
import { plainSymbol } from '@core/token-label';

import { Icon } from '../../landing/Icon';

import { tokenAmount } from './format';
import { RecordPanel } from './RecordPanel';

/** A row as the list names it: CoinGecko's name, else the short address. */
export function rowName({ holding }: ViewRow): string {
  const { reading } = holding;
  return reading.marketData === 'read' && reading.token.name ? reading.token.name : shortAddress(holding.mint);
}

function Logo({ url, name }: { readonly url: string | null; readonly name: string }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) return <span className="ck-logo ck-logo-none" aria-hidden="true">{[...name][0]}</span>;
  // Straight from CoinGecko's image hosts, as the disclosure says: the policy allows those two and no other.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="ck-logo" src={url} alt="" width={36} height={36} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}

/** What Jupiter's side of the row says: the figure, or the reason there is none. */
function Sale({ row, gapIsReal }: { readonly row: ViewRow; readonly gapIsReal: boolean }) {
  const { holding, sellUsd, partUsd } = row;
  const { status, why, quote, listedValueUsd } = holding;
  const chip = (tone: 'refused' | 'care' | 'quiet', words: string) => <span className={`ck-chip-status ck-${tone}`}>{words}</span>;
  if (quote.kind === 'ok') {
    if (!sellUsd) return chip('quiet', VIEW_TEXT.notRead);
    const gap = gapIsReal && listedValueUsd ? sub(listedValueUsd, sellUsd) : null;
    const percent = gap && listedValueUsd ? shownGapPercent(gap.lt(ZERO) ? sub(ZERO, gap) : gap, listedValueUsd) : null;
    return (
      <span className="ck-sale ck-settle">
        <b>{VIEW_TEXT.about(formatUsd(sellUsd, 'down'))}</b>
        {gap && percent && <small>{gap.lt(ZERO) ? VIEW_TEXT.above(percent) : VIEW_TEXT.below(percent)}</small>}
        {quote.approximate && <small>{VIEW_TEXT.approximate}</small>}
      </span>
    );
  }
  if (status === 'Blocked') return chip('refused', VIEW_TEXT.status.blocked);
  if (status === 'Collectible') return chip('quiet', VIEW_TEXT.status.collectible);
  if (status === 'Dust') return chip('quiet', VIEW_TEXT.status.dust);
  if (why === 'unlisted') return chip('quiet', VIEW_TEXT.status.notAsked);
  if (why === 'empty-pool') return chip('refused', VIEW_TEXT.status.emptyPool);
  if (why === 'waiting') return chip('quiet', VIEW_TEXT.status.checking);
  if (why === 'error') return chip('care', VIEW_TEXT.status.notReached);
  if (why === 'not-at-once') {
    return (
      <span className="ck-sale ck-settle">
        {chip('care', VIEW_TEXT.status.notAtOnce)}
        {partUsd && <small>{VIEW_TEXT.part(formatUsd(partUsd, 'down'))}</small>}
      </span>
    );
  }
  return <span className="ck-sale ck-settle">{chip('refused', VIEW_TEXT.status.noQuote)}</span>;
}

function Listed({ row, struck }: { readonly row: ViewRow; readonly struck: boolean }) {
  const { listedValueUsd, oldValueUsd, marketData } = row.holding;
  if (listedValueUsd) {
    const figure = formatUsd(listedValueUsd, 'half-up');
    return (
      <span className="ck-listed">
        {struck ? (
          <s className="ck-struck">
            {figure}
            <i aria-hidden="true" />
          </s>
        ) : (
          figure
        )}
      </span>
    );
  }
  if (oldValueUsd) {
    return (
      <span className="ck-listed ck-old">
        {formatUsd(oldValueUsd, 'half-up')}
        <small>{VIEW_TEXT.oldPrice}</small>
      </span>
    );
  }
  return (
    <span className="ck-listed ck-old">
      {VIEW_TEXT.none}
      <small>{marketData === 'unlisted' ? VIEW_TEXT.notListed : VIEW_TEXT.notRead}</small>
    </span>
  );
}

const FactLine = ({ fact }: { readonly fact: Fact }) => (
  <li>
    <span className="ck-source">{VIEW_TEXT.source[fact.source]}</span>
    <span>
      {fact.text}
      {fact.link && (
        <>
          {' '}
          <a
            // @ts-expect-error a fact carries a link only when linkTo builds one
            href={linkTo(fact.link.kind, fact.link.target)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {fact.link.label}
          </a>
        </>
      )}
    </span>
  </li>
);

interface Props {
  readonly row: ViewRow;
  readonly open: boolean;
  readonly record: RecordView | undefined;
  /** In fallback: Jupiter's own price of the balance, said under the row. */
  readonly jupiterPrice: string | undefined;
  readonly unavailable: boolean;
  readonly onToggle: (mint: string) => void;
  readonly onRecord: (mint: string) => void;
  /** The connected owner's way into selling this row; absent for anyone else. */
  readonly onSell?: ((mint: string) => void) | undefined;
}

/**
 * What a row draws, as one string. Every published view holds new row objects, so without this each new quote would draw every
 * row again.
 */
function drawn({ holding, sellUsd, partUsd, evidence, delegated }: ViewRow): string {
  const { reading, quote, status, why, listedValueUsd, oldValueUsd, shown, flags } = holding;
  const token = reading.marketData === 'read' ? reading.token : null;
  const said = [...evidence.line, ...evidence.risk].map((fact) => `${fact.text}${fact.link?.target ?? ''}`);
  return JSON.stringify([status, why, quote.kind, quote.kind === 'ok' && quote.approximate, sellUsd, partUsd, listedValueUsd, oldValueUsd, delegated, shown?.value, shown?.basis, flags.saleNotHere, holding.marketData, token?.name, token?.symbol, token?.imageUrl, token?.topPools[0]?.address, said, evidence.notes]);
}

const unchanged = (before: Props, after: Props): boolean =>
  before.open === after.open &&
  before.record === after.record &&
  before.jupiterPrice === after.jupiterPrice &&
  before.unavailable === after.unavailable &&
  before.onToggle === after.onToggle &&
  before.onRecord === after.onRecord &&
  before.onSell === after.onSell &&
  drawn(before.row) === drawn(after.row);

export const Row = memo(function Row({ row, open, record, jupiterPrice, unavailable, onToggle, onRecord, onSell }: Props) {
  const { holding, evidence, delegated } = row;
  const name = rowName(row);
  const symbol = holding.reading.marketData === 'read' ? plainSymbol(holding.reading.token.symbol, holding.mint) : null;
  const unlisted = holding.marketData === 'unlisted';
  const listed = holding.listedValueUsd;
  const gapIsReal =
    listed !== null &&
    (holding.status === 'Blocked' || holding.why === 'no-quote' || holding.why === 'empty-pool' || (holding.quote.kind === 'ok' && row.sellUsd !== null && !ordinaryGap({ outcome: 'sells', gapUsd: sub(listed, row.sellUsd), listedUsd: listed })));
  const drawer = `ck-drawer-${holding.mint}`;
  const amount = holding.shown ? tokenAmount(holding.shown.value) : null;
  const pool = holding.reading.marketData === 'read' ? holding.reading.token.topPools[0]?.address : undefined;
  const linked = new Set(evidence.line.flatMap((f) => (f.link ? [f.link.kind] : [])));
  const poolTarget = { kind: 'pool', target: pool ?? '' };
  // Only a holding Jupiter quoted, whole or in part, and only for the wallet that is connected.
  const offer = onSell ? saleOffer(holding) : null;
  return (
    <li
      className="ck-row"
      data-open={open ? '' : undefined}
      onKeyDown={(event) => {
        // Escape closes the drawer and gives the focus back to the row that opened it.
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        onToggle(holding.mint);
        event.currentTarget.querySelector<HTMLButtonElement>('.ck-row-top')?.focus();
      }}
    >
      <button type="button" className="ck-row-top" aria-expanded={open} aria-controls={drawer} onClick={() => onToggle(holding.mint)}>
        <Logo url={holding.reading.marketData === 'read' ? holding.reading.token.imageUrl : null} name={symbol ?? name} />
        <span className="ck-name">
          <b>{unlisted ? VIEW_TEXT.unlistedName : name}</b>
          <small>
            {delegated && <span className="ck-tag ck-care">{VIEW_TEXT.approval}</span>}
            {holding.flags.token2022 && <span className="ck-tag">{VIEW_TEXT.token2022}</span>}
            {amount !== null && <span className="ck-figure">{amount}</span>} {unlisted ? shortAddress(holding.mint) : (symbol ?? shortAddress(holding.mint))}
          </small>
        </span>
        <span className="ck-cell ck-cell-listed">
          <span className="ck-cell-label">{VIEW_TEXT.column.listed}</span>
          <Listed row={row} struck={gapIsReal} />
        </span>
        <span className="ck-cell ck-cell-sale">
          <span className="ck-cell-label">{VIEW_TEXT.column.sell}</span>
          <Sale key={holding.quote.kind} row={row} gapIsReal={gapIsReal} />
        </span>
        <span className="ck-chevron" aria-hidden="true">
          <Icon name="down" />
        </span>
      </button>
      {/* Every row has its line, so that a quote arriving changes words and not the list's shape. */}
      <div className="ck-row-foot">
        <p className="ck-evidence">
          {jupiterPrice !== undefined && <span>{jupiterPrice}</span>}
          {evidence.line.map((fact) => (
            <span key={fact.id}>{fact.text}</span>
          ))}
          {evidence.line.length === 0 && jupiterPrice === undefined && <span>{VIEW_TEXT.nothingOdd}</span>}
        </p>
        {offer && onSell && (
          <button type="button" className="ck-small-button ck-sell" onClick={() => onSell(holding.mint)} aria-label={offer.kind === 'part' ? SALE_SCREEN.row.labelPart(name) : SALE_SCREEN.row.label(name)}>
            {offer.kind === 'part' ? SALE_SCREEN.row.part : SALE_SCREEN.row.sell}
          </button>
        )}
      </div>
      <div className="ck-drawer" id={drawer} hidden={!open}>
        {open && (
          <div className="ck-arrive">
            <section>
              <h3>{VIEW_TEXT.facts}</h3>
              {evidence.line.length > 0 ? (
                <ul className="ck-facts">
                  {evidence.line.map((fact) => (
                    <FactLine key={fact.id} fact={fact} />
                  ))}
                </ul>
              ) : (
                <p className="ck-note">{VIEW_TEXT.nothingOdd}</p>
              )}
              {holding.shown && holding.shown.basis !== 'raw' && <p className="ck-note">{VIEW_TEXT.basisNote[holding.shown.basis]}</p>}
              {holding.flags.saleNotHere && <p className="ck-note">{holding.flags.saleNotHere}</p>}
            </section>
            {evidence.risk.length > 0 && (
              <section>
                <h3>{RISK_LABEL}</h3>
                <ul className="ck-facts">
                  {evidence.risk.map((fact, i) => (
                    <FactLine key={`${fact.id}-${i}`} fact={fact} />
                  ))}
                </ul>
              </section>
            )}
            {evidence.notes.map((note) => (
              <p key={note} className="ck-note">
                {note}
              </p>
            ))}
            <RecordPanel mint={holding.mint} record={record} unavailable={unavailable} onOpen={onRecord} />
            <p className="ck-mint">
              <span>{VIEW_TEXT.mint}</span> <code>{holding.mint}</code>
            </p>
            {pool && !linked.has('pool') && linkTo('pool', pool) !== null && (
              <p className="ck-verify">
                <a
                  // @ts-expect-error the link is rendered only when linkTo builds one
                  href={linkTo(poolTarget.kind, poolTarget.target)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {LINK_LABEL.pool}
                </a>
              </p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}, unchanged);
