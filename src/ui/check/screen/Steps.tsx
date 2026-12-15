// Where the check stands: three phases, each said only when it is true. No bar but the count of quotes, which is real.
import type { WalletView } from '@client/wallet-view';
import { VIEW_TEXT } from '@core/copy/wallet-screen';

import { Icon } from '../../landing/Icon';

type State = 'done' | 'now' | 'next';

function Step({ state, text, share }: { readonly state: State; readonly text: string; readonly share?: number | undefined }) {
  return (
    <li data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
      <span className="ck-step-mark" aria-hidden="true">
        {state === 'done' && <Icon name="tick" />}
      </span>
      <span>{text}</span>
      {share !== undefined && (
        <svg className="ck-progress" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
          <rect width={share} height="1" />
        </svg>
      )}
    </li>
  );
}

export function Steps({ view }: { readonly view: WalletView }) {
  const { phase, quoted, reading, refreshing } = view;
  const waiting = phase === 'reading' || phase === 'idle';
  const quoting = phase === 'quoting' || refreshing;
  const words = VIEW_TEXT.phase;
  const done = phase === 'ready' && !refreshing;
  return (
    <ol className="ck-steps">
      <Step state={waiting ? 'now' : 'done'} text={waiting || !reading ? words.reading(view.accountsRead) : words.read(reading.accounts.length)} />
      <Step state={waiting ? 'next' : phase === 'pricing' ? 'now' : 'done'} text={phase === 'pricing' ? words.pricing : view.coingecko.unavailable ? VIEW_TEXT.states.coingeckoPaused : waiting ? words.prices : words.priced} />
      <Step
        state={done ? 'done' : quoting ? 'now' : 'next'}
        text={refreshing ? words.refreshing(quoted.done, quoted.total) : phase === 'quoting' ? words.quoting(quoted.done, quoted.total) : done ? (quoted.total === 0 ? words.noQuotes : words.ready(quoted.done, quoted.total)) : words.quotes}
        share={quoting && quoted.total > 0 ? (quoted.done / quoted.total) * 100 : undefined}
      />
    </ol>
  );
}

/** The shape of the screen while the chain is read: the figures' own names over still lines. Nothing moves or pretends. */
export const Waiting = () => (
  <div className="ck-waiting" aria-hidden="true">
    <div className="ck-headlines">
      {[VIEW_TEXT.listed, VIEW_TEXT.couldSell, VIEW_TEXT.gap, VIEW_TEXT.sol].map((label) => (
        <div key={label} className="ck-headline">
          <span className="ck-still-label">{label}</span>
          <span className="ck-still ck-still-figure" />
          <span className="ck-still ck-still-note" />
        </div>
      ))}
    </div>
    {[0, 1, 2, 3, 4].map((i) => (
      <span key={i} className="ck-still ck-still-row" />
    ))}
  </div>
);
