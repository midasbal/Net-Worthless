// The screens a wallet with little or nothing in it gets: the real figure there is, what was checked, and where to go next.
import type { WalletView } from '@client/wallet-view';
import { timeOfDay, VIEW_TEXT } from '@core/copy/wallet-screen';
import { formatUsd } from '@core/money';
import { lamportsUsd } from '@core/sellable';

import { StateCard } from '../StateCard';

import { Attribution } from './Attribution';
import { formatSol } from './format';

/** A sum of SOL as the card's figure, with its dollars, whose price it is and when it was read. */
function Figure({ label, lamports, view }: { readonly label: string; readonly lamports: bigint; readonly view: WalletView }) {
  const price = view.sol;
  return (
    <div className="st-hero">
      <p className="st-label">{label}</p>
      <p className="st-figure">
        {formatSol(lamports)} <small>SOL</small>
      </p>
      {price && (
        <p className="st-meta">
          {formatUsd(lamportsUsd(lamports, price.usd), 'down')} · {VIEW_TEXT.solSource(VIEW_TEXT.priceSource[price.source], timeOfDay(price.at))}
        </p>
      )}
    </div>
  );
}

const Checked = ({ view }: { readonly view: WalletView }) => (view.reading ? <p className="st-meta">{VIEW_TEXT.states.checked(timeOfDay(view.reading.readAt))}</p> : null);
const Sourced = ({ view }: { readonly view: WalletView }) => (view.sol?.source === 'coingecko' ? <Attribution coingecko jupiter={false} /> : null);

const Another = ({ onAnother }: { readonly onAnother: () => void }) => (
  <button type="button" className="btn" onClick={onAnother}>
    {VIEW_TEXT.another}
  </button>
);

export function Empty({ view, onExample, onAnother }: { readonly view: WalletView; readonly onExample: () => void; readonly onAnother: () => void }) {
  const lamports = view.reading?.solLamports ?? null;
  const words = VIEW_TEXT.states.empty;
  return (
    <StateCard
      id="ck-empty"
      level={1}
      tone="calm"
      icon="wallet"
      title={words.title}
      line={words.line}
      actions={
        <>
          <button type="button" className="btn btn-primary" onClick={onExample}>
            {VIEW_TEXT.example}
          </button>
          <Another onAnother={onAnother} />
        </>
      }
    >
      {lamports !== null && <Figure label={VIEW_TEXT.sol} lamports={lamports} view={view} />}
      <Checked view={view} />
      <Sourced view={view} />
    </StateCard>
  );
}

/** What can be done about the rent stands under this card (`ClosePanel`). */
export function RentOnly({ view, onAnother }: { readonly view: WalletView; readonly onAnother: () => void }) {
  const rent = view.valuation?.rent;
  const words = VIEW_TEXT.states.rentOnly;
  return (
    <StateCard
      id="ck-rent"
      level={1}
      tone="calm"
      icon="coin"
      title={words.title}
      line={words.line(view.emptyAccounts)}
      actions={<Another onAnother={onAnother} />}
    >
      {rent && <Figure label={words.figure} lamports={rent.lamports} view={view} />}
      <Checked view={view} />
      <Sourced view={view} />
    </StateCard>
  );
}

/** Holdings, but none that Jupiter is asked about. The list below still shows every one. */
export function Unpriced({ view }: { readonly view: WalletView }) {
  const rent = view.valuation?.rent;
  const lamports = view.reading?.solLamports ?? null;
  const words = VIEW_TEXT.states.unpriced;
  return (
    <StateCard id="ck-unpriced" tone="calm" icon="inbox" title={words.title} line={words.line} standsIn>
      {rent && rent.accounts > 0 ? <Figure label={words.rent} lamports={rent.lamports} view={view} /> : lamports !== null && <Figure label={VIEW_TEXT.sol} lamports={lamports} view={view} />}
      <Checked view={view} />
    </StateCard>
  );
}
