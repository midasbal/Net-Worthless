// Proof: three transactions of the project's test wallet. The wide card is the change in its SOL balance over all three; the three
// below are its parts, each opening its record on Solana's explorer. The parts add up to the whole (test/landing.test.ts).
import { PROOF_TEXT } from '@core/copy/landing';
import { linkTo } from '@core/links';

import { Dots } from './Dots';
import { RUNS, SEED } from './figures';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';

const CLOSE_TX = linkTo('tx', RUNS.close.signature) ?? '';
const BURN_TX = linkTo('tx', RUNS.burn.signature) ?? '';
const SALE_TX = linkTo('tx', RUNS.sale.signature) ?? '';
/** The first transaction that set the test wallet up: its page shows the day. */
const SETUP_TX = linkTo('tx', SEED.first) ?? '';

function Run({ kind, figure, unit, detail, change }: { readonly kind: string; readonly figure: string; readonly unit: string; readonly detail: string; readonly change: string }) {
  return (
    <>
      <span className="lp-tx-kind">{kind}</span>
      <span className="lp-tx-figure">
        {figure} <small>{unit}</small>
      </span>
      <span className="lp-tx-detail">{detail}</span>
      <span className="lp-tx-change">
        <span>{PROOF_TEXT.change}</span>
        <b>+{change} SOL</b>
      </span>
      <span className="lp-tx-open">
        {PROOF_TEXT.open} <i aria-hidden="true">{'↗'}</i>
      </span>
    </>
  );
}

export function Proof() {
  const { close, burn, sale } = PROOF_TEXT;
  return (
    <section className="lp-section lp-proof" id="proof" aria-labelledby="lp-proof-h">
      <Dots id="lp-dots-proof" />
      <header className="lp-head" data-reveal>
        <SectionLabel id="proof" />
        <h2 id="lp-proof-h">
          <Mark heading={PROOF_TEXT.heading} />
        </h2>
        <p className="lp-body">{PROOF_TEXT.body}</p>
      </header>
      <div className="lp-total" data-reveal>
        <div>
          <p className="lp-total-figure">
            +{RUNS.solAddedRounded} <small>SOL</small>
          </p>
          <p className="lp-total-exact">{PROOF_TEXT.exact(RUNS.solAdded)}</p>
        </div>
        <p className="lp-total-note">{PROOF_TEXT.centre}</p>
      </div>
      <ul className="lp-txs">
        <li data-reveal>
          <a href={CLOSE_TX} target="_blank" rel="noopener noreferrer">
            <Run kind={close.kind} figure={String(RUNS.close.accounts)} unit={close.unit} detail={close.detail(RUNS.close.sol)} change={RUNS.close.change} />
          </a>
        </li>
        <li data-reveal>
          <a href={BURN_TX} target="_blank" rel="noopener noreferrer">
            <Run kind={burn.kind} figure={RUNS.burn.amount} unit={burn.unit} detail={burn.detail} change={RUNS.burn.change} />
          </a>
        </li>
        <li data-reveal>
          <a href={SALE_TX} target="_blank" rel="noopener noreferrer">
            <Run kind={sale.kind} figure={RUNS.sale.amount} unit={sale.unit} detail={sale.detail(RUNS.sale.arrived, RUNS.sale.minimum)} change={RUNS.sale.change} />
          </a>
        </li>
      </ul>
      <p className="lp-disclosure" data-reveal>
        {PROOF_TEXT.disclosure(SEED.date, SEED.bought, SEED.minted)}{' '}
        <a href={SETUP_TX} target="_blank" rel="noopener noreferrer">
          {PROOF_TEXT.setup}
        </a>
      </p>
      <p className="lp-foot lp-foot-centre">{PROOF_TEXT.footnote}</p>
    </section>
  );
}
