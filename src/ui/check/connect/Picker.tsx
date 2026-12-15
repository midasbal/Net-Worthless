'use client';

// The wallets the browser announces. A wallet's name is its own text and is shown only as text.
import { useEffect } from 'react';

import { CONNECT_TEXT } from '@core/copy/connect-bar';

import { Sheet } from '../Sheet';
import { StateCard } from '../StateCard';

import { closePicker, session, useWallet } from './store';

export function Picker({ prefer }: { readonly prefer: string | undefined }) {
  const state = useWallet().session;
  // Once connected the list has done its work.
  useEffect(() => {
    if (state?.status === 'connected') {
      closePicker();
      // With no wallet on screen, the connected one is opened: the address goes in the fragment, which no server is sent.
      if (window.location.hash.length <= 1) window.location.hash = state.address;
    }
  }, [state]);
  if (!state) return null;
  const { wallets } = state;
  return (
    <Sheet id="ck-connect" title={CONNECT_TEXT.title} closeLabel={CONNECT_TEXT.close} onClose={closePicker}>
      <p className="sh-lead">{CONNECT_TEXT.lead}</p>
      {wallets.length === 0 ? (
        <StateCard id="ck-nowallet" tone="care" icon="wallet" title={CONNECT_TEXT.none.title} line={CONNECT_TEXT.none.line} />
      ) : (
        <ul className="sh-wallets">
          {wallets.map((wallet) => (
            <li key={wallet.id}>
              <button type="button" onClick={() => state.status !== 'connecting' && void session()?.connect(wallet.id, prefer)} aria-disabled={state.status === 'connecting'}>
                <span>{wallet.name}</span>
                {state.status === 'connecting' && state.wallet === wallet.id && <small>{CONNECT_TEXT.waiting(wallet.name)}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div role="status">
        {state.status === 'unusable' && (
          <p className="ck-banner">
            <span>
              <b>{CONNECT_TEXT.unusable}. </b>
              {state.explanation}
            </span>
          </p>
        )}
        {state.status === 'disconnected' && state.notice !== null && <p className="ck-banner">{CONNECT_TEXT.notice[state.notice]}</p>}
      </div>
    </Sheet>
  );
}
