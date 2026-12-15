'use client';

// The header's one slot on /check: Connect, or the connected address with a way to disconnect. Signing needs a desktop wallet
// extension, so a phone has neither (the line saying so is on the page).
import { useEffect, useState, type ComponentType } from 'react';

import { shortAddress } from '@core/address';
import { CONNECT_TEXT } from '@core/copy/connect-bar';

import { Icon } from '../../landing/Icon';

import { closePicker, loadSession, openPicker, session, useWallet } from './store';

type PickerView = ComponentType<{ readonly prefer: string | undefined }>;

export function HeaderConnect() {
  const { session: state, picker } = useWallet();
  const [view, setView] = useState<PickerView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!picker) return;
    void loadSession()
      .then(() => import('./session-entry'))
      .then(
        (entry) => {
          setFailed(false);
          setView(() => entry.Picker);
        },
        () => {
          setFailed(true);
          closePicker();
        },
      );
  }, [picker]);

  const Picker = view;
  const viewed = () => window.location.hash.slice(1) || undefined;
  return (
    <>
    <div className="hc">
      {state?.status === 'connected' ? (
        <>
          <button type="button" className="btn hc-address" aria-label={CONNECT_TEXT.view(shortAddress(state.address))} onClick={() => (window.location.hash = state.address)}>
            <span className="hc-dot" aria-hidden="true" />
            {shortAddress(state.address)}
          </button>
          <button type="button" className="btn hc-off" onClick={() => void session()?.disconnect()}>
            {CONNECT_TEXT.disconnect}
          </button>
        </>
      ) : (
        <button type="button" className="btn" onClick={() => openPicker(viewed())}>
          <Icon name="wallet" />
          {CONNECT_TEXT.connect}
        </button>
      )}
      <p className="lp-sr" role="status">
        {failed ? CONNECT_TEXT.failed : ''}
      </p>
    </div>
      {picker && Picker && <Picker prefer={picker.prefer} />}
    </>
  );
}
