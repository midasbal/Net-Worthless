// A real slice of the product in the chosen options: header, hero, the statement card, a proof chip, a warming card and one holding
// row with its evidence. Every figure is from the recorded wallet (figures.ts); every sentence is in core/copy.
import { ATTRIBUTION } from '@core/constants';
import { PREVIEW } from '@core/copy/design-lab';
import { linkTo } from '@core/links';

import { HOLDING, LEDGER, LEDGER_TOTAL } from './figures';
import type { Selection } from './options';
import { Wordmark } from './Wordmark';

const POOL_LINK = linkTo('pool', HOLDING.pool) ?? undefined;

function Headline({ motion }: { readonly motion: boolean }) {
  const [first, second] = PREVIEW.headline;
  // The first occurrence only: "less" is also inside "worthless", which stays whole.
  const at = second.indexOf(PREVIEW.accentWord);
  const before = second.slice(0, at);
  const after = second.slice(at + PREVIEW.accentWord.length);
  return (
    <h1 className="dl-h1">
      <span className={motion ? 'dl-line dl-from-right dl-d1' : 'dl-line'}>{first}</span>{' '}
      <span className={motion ? 'dl-line dl-from-right dl-d2' : 'dl-line'}>
        {before}
        <em className="dl-accent-word">{PREVIEW.accentWord}</em>
        {after}
      </span>
    </h1>
  );
}

function Ledger({ motion }: { readonly motion: boolean }) {
  return (
    <section className={motion ? 'dl-card dl-ledger dl-live' : 'dl-card dl-ledger'} aria-label={PREVIEW.ledgerTitle}>
      <header className="dl-ledger-head">
        <h2>{PREVIEW.ledgerTitle}</h2>
        <span className="dl-note">{PREVIEW.ledgerFootnote}</span>
      </header>
      <table>
        <thead>
          <tr>
            <th scope="col">{PREVIEW.ledgerColumns.token}</th>
            <th scope="col">{PREVIEW.ledgerColumns.listed}</th>
            <th scope="col">{PREVIEW.ledgerColumns.real}</th>
          </tr>
        </thead>
        <tbody>
          {LEDGER.map((row, i) => (
            <tr key={row.mint} className={`dl-row dl-r${i + 1}`}>
              <th scope="row">
                {row.name}
                {row.note && <small>{row.note}</small>}
              </th>
              <td>
                <s className="dl-mono dl-struck">{row.listed}</s>
              </td>
              <td className="dl-mono dl-real">{row.real}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="dl-row dl-r7">
            <th scope="row">{PREVIEW.ledgerTotal}</th>
            <td>
              <s className="dl-mono dl-struck">{LEDGER_TOTAL.listed}</s>
            </td>
            <td className="dl-mono dl-real">{LEDGER_TOTAL.real}</td>
          </tr>
        </tfoot>
      </table>
      <footer className="dl-attribution">
        <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
          {ATTRIBUTION.coingecko.text}
        </a>
        <span>
          {ATTRIBUTION.jupiter.text} {'·'} {ATTRIBUTION.jupiter.apiLabel}
        </span>
      </footer>
    </section>
  );
}

export function Preview({ selection }: { readonly selection: Selection }) {
  const { motion, wordmark } = selection;
  const enter = (classes: string) => (motion ? classes : '');
  return (
    <div className="dl-preview">
      <header className="dl-header">
        <Wordmark id={wordmark} className="dl-wm-header" />
        <nav aria-hidden="true">
          {PREVIEW.nav.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </nav>
        <button type="button" className="dl-button dl-button-quiet">
          {PREVIEW.primary}
        </button>
      </header>

      <div className="dl-hero">
        <div className="dl-hero-text">
          <p className={`dl-pill ${enter('dl-from-left dl-d0')}`}>
            <span aria-hidden="true" className="dl-dot" />
            {PREVIEW.pill}
          </p>
          <Headline motion={motion} />
          <p className={`dl-body ${enter('dl-from-left dl-d3')}`}>{PREVIEW.body}</p>
          <div className={`dl-actions ${enter('dl-from-left dl-d4')}`}>
            <button type="button" className="dl-button dl-button-primary">
              {PREVIEW.primary}
            </button>
            <button type="button" className="dl-button dl-button-quiet">
              {PREVIEW.secondary}
            </button>
          </div>
          <p className={`dl-safety ${enter('dl-from-left dl-d5')}`}>{PREVIEW.safety}</p>
        </div>
        <Ledger motion={motion} />
      </div>

      <div className="dl-lower">
        <article className="dl-card dl-action-card">
          <h2>{PREVIEW.cardTitle}</h2>
          <p>{PREVIEW.cardBody}</p>
          <a className="dl-chip dl-mono" href={POOL_LINK} target="_blank" rel="noopener noreferrer">
            {PREVIEW.chip}
          </a>
        </article>

        <article className="dl-card dl-holding">
          <div className="dl-holding-head">
            <span aria-hidden="true" className="dl-monogram">
              {HOLDING.name.charAt(0)}
            </span>
            <div>
              <h3>{HOLDING.name}</h3>
              <span className="dl-mono dl-muted">{PREVIEW.holdingAmount}</span>
            </div>
            <div className="dl-holding-value">
              <s className="dl-mono dl-struck">{HOLDING.listed}</s>
              <span className="dl-status">{PREVIEW.holdingStatus}</span>
            </div>
          </div>
          <ul className="dl-evidence">
            {PREVIEW.evidence.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <footer className="dl-attribution">
            <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
              {ATTRIBUTION.coingecko.text}
            </a>
          </footer>
        </article>
      </div>
    </div>
  );
}
