'use client';

// /check: what loads with the page. The address is kept in the fragment, which no server is ever sent. Nothing of the engine is
// imported here: the wallet view arrives with one import(), when there is an address to read.
import { useEffect, useState, type ComponentType } from 'react';

import { CHECK_PATH, EXAMPLE_WALLETS } from '@core/constants';
import { CHECK_TEXT } from '@core/copy/check';

import { judgeAddress } from '../landing/address-input';
import { AddressForm } from '../landing/AddressForm';
import { Mark } from '../landing/Mark';

import { StateCard } from './StateCard';
import { WhoSees } from './WhoSees';

import './check.css';

type Refusal = 'invalid' | 'phrase' | 'secret';
type Route = { readonly kind: 'front'; readonly refused?: Refusal } | { readonly kind: 'wallet'; readonly address: string };

/** What each example's chip says, by its id. */
const EXAMPLE_WORDS = {
  demo: CHECK_TEXT.example.demo,
  'spam-heavy': CHECK_TEXT.example.spamHeavy,
  'airdrop-heavy': CHECK_TEXT.example.airdropHeavy,
} as const;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * The screen the page's address asks for. Anything that is not an address is taken out of the address at once: it may be a secret.
 * The second value shows the warning screen for a secret pasted into the front page's own field.
 */
function useRoute(): readonly [Route | null, (route: Route) => void] {
  const [route, setRoute] = useState<Route | null>(null);
  useEffect(() => {
    let shown = '';
    let arrived = false;
    const read = () => {
      const fragment = window.location.hash.slice(1);
      // The skip link's own fragment: the screen stays, and the address goes back where it was.
      if (fragment === 'main') {
        window.history.replaceState(window.history.state, '', shown ? `${CHECK_PATH}#${shown}` : CHECK_PATH);
        document.getElementById('main')?.focus();
        if (shown !== '') return;
      }
      const text = fragment === 'main' ? '' : decoded(fragment).trim();
      const verdict = judgeAddress(text);
      if (verdict.kind === 'ok') {
        shown = text;
        setRoute({ kind: 'wallet', address: text });
      } else {
        shown = '';
        if (verdict.kind !== 'empty') window.history.replaceState(window.history.state, '', CHECK_PATH);
        setRoute(verdict.kind === 'empty' ? { kind: 'front' } : { kind: 'front', refused: verdict.kind });
      }
      window.scrollTo(0, 0);
      // Not on the first read: a page that has just opened keeps the focus where a browser puts it.
      if (arrived) document.getElementById('main')?.focus({ preventScroll: true });
      arrived = true;
    };
    queueMicrotask(read);
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return [route, setRoute];
}

type Screen = ComponentType<{ readonly address: string }>;

export function CheckApp() {
  const [route, setRoute] = useRoute();
  const [view, setView] = useState<Screen | 'failed' | null>(null);
  const wanted = route?.kind === 'wallet';

  useEffect(() => {
    if (!wanted || view !== null) return;
    void import('./screen/WalletScreen').then(
      (loaded) => setView(() => loaded.WalletScreen),
      () => setView('failed'),
    );
  }, [wanted, view]);

  if (route === null) {
    return (
      <div className="ck ck-unread">
        <noscript>
          <p className="ck-noscript">{CHECK_TEXT.noScript}</p>
        </noscript>
      </div>
    );
  }

  if (route.kind === 'front') {
    const refused = route.refused;
    const said = refused ? CHECK_TEXT.refused[refused] : null;
    return (
      <div className="ck ck-front">
        {said ? (
          <StateCard key={refused} id="ck-refused" level={1} tone={refused === 'invalid' ? 'care' : 'refused'} icon={refused === 'invalid' ? 'question' : 'lock'} title={said.title} line={said.line}>
            {said.after && <p className="st-after">{said.after}</p>}
          </StateCard>
        ) : (
          <>
            <h1 className="ck-title">
              <Mark heading={CHECK_TEXT.heading} />
            </h1>
            <p className="ck-lead">{CHECK_TEXT.lead}</p>
          </>
        )}
        <AddressForm
          key={refused ?? 'empty'}
          onSecret={(kind) => {
            setRoute({ kind: 'front', refused: kind });
            // The form is drawn anew under the warning: the focus stays on the page.
            document.getElementById('main')?.focus({ preventScroll: true });
            window.scrollTo(0, 0);
          }}
        />
        <section className="ck-examples" aria-labelledby="ck-examples-h">
          <h2 id="ck-examples-h">{CHECK_TEXT.examples}</h2>
          <ul>
            {EXAMPLE_WALLETS.map(({ id, address }) => (
              <li key={id}>
                <button
                  type="button"
                  className="ck-chip"
                  onClick={() => {
                    window.location.hash = address;
                  }}
                >
                  <b>{EXAMPLE_WORDS[id].title}</b>
                  <span>{EXAMPLE_WORDS[id].shows}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <WhoSees />
        <p className="ck-said ck-phone">{CHECK_TEXT.phone}</p>
      </div>
    );
  }

  const Screen = view === 'failed' ? null : view;
  return (
    <div className="ck ck-wallet">
      <div className="ck-bar">
        <AddressForm key={route.address} label={CHECK_TEXT.another} />
      </div>
      {Screen ? (
        <Screen key={route.address} address={route.address} />
      ) : (
        <div role="status">
          {view === 'failed' ? (
            <StateCard
              id="ck-unloaded"
              tone="care"
              icon="unplug"
              title={CHECK_TEXT.loadFailedTitle}
              line={CHECK_TEXT.loadFailed}
              actions={
                <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                  {CHECK_TEXT.retry}
                </button>
              }
            />
          ) : (
            <p className="ck-opening">{CHECK_TEXT.loading}</p>
          )}
        </div>
      )}
    </div>
  );
}
