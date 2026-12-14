// Proof: three transactions of the project's test wallet, each opening its record on Solana's explorer. The centre is the one
// figure a reader can check from those pages alone: the wallet's SOL before the first and after the third.
import { PROOF_TEXT } from '@core/copy/landing';
import { linkTo } from '@core/links';

import { Dots } from './Dots';
import { RUNS } from './figures';
import { PauseControl } from './PauseControl';

const CLOSE_TX = linkTo('tx', RUNS.close.signature) ?? '';
const BURN_TX = linkTo('tx', RUNS.burn.signature) ?? '';
const SALE_TX = linkTo('tx', RUNS.sale.signature) ?? '';

function Fact({ title, detail }: { readonly title: string; readonly detail: string }) {
  return (
    <>
      <strong>{title}</strong>
      <span>{detail}</span>
      <em>
        {PROOF_TEXT.open} <i aria-hidden="true">{'↗'}</i>
      </em>
    </>
  );
}

export function Proof() {
  return (
    <section className="lp-section lp-proof" aria-labelledby="lp-proof-h">
      <Dots id="lp-dots-proof" />
      <header className="lp-head" data-reveal>
        <h2 id="lp-proof-h">{PROOF_TEXT.heading}</h2>
        <p className="lp-body">{PROOF_TEXT.body}</p>
      </header>
      <PauseControl id="lp-pause-proof" pause={PROOF_TEXT.pause} play={PROOF_TEXT.play} />
      <div className="lp-orbit">
        <p className="lp-centre">
          <span className="lp-centre-figure">
            +{RUNS.solAdded} <small>SOL</small>
          </span>
          <span className="lp-centre-note">{PROOF_TEXT.centre}</span>
        </p>
        <a className="lp-chip lp-chip-1" href={CLOSE_TX} target="_blank" rel="noopener noreferrer">
          <Fact title={PROOF_TEXT.close.title(RUNS.close.accounts)} detail={PROOF_TEXT.close.detail(RUNS.close.sol)} />
        </a>
        <a className="lp-chip lp-chip-2" href={BURN_TX} target="_blank" rel="noopener noreferrer">
          <Fact title={PROOF_TEXT.burn.title(RUNS.burn.amount)} detail={PROOF_TEXT.burn.detail} />
        </a>
        <a className="lp-chip lp-chip-3" href={SALE_TX} target="_blank" rel="noopener noreferrer">
          <Fact title={PROOF_TEXT.sale.title(RUNS.sale.amount)} detail={PROOF_TEXT.sale.detail(RUNS.sale.arrived, RUNS.sale.minimum)} />
        </a>
      </div>
      <p className="lp-foot lp-foot-centre">{PROOF_TEXT.footnote}</p>
    </section>
  );
}
