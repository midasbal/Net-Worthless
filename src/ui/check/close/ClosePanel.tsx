'use client';

// Where closing is offered on the wallet on screen: what it holds in empty accounts, and the one thing that can be done about it
// from here. Whether the connected wallet may act is the session's answer (`mayAct`), never this component's.
import { shortAddress } from '@core/address';
import { CHECK_TEXT } from '@core/copy/check';
import { CLOSE_SCREEN } from '@core/copy/close-screen';
import { MAY_NOT_ACT } from '@core/copy/wallet';
import type { WalletReading } from '@core/wallet-reading';

import { Icon } from '../../landing/Icon';
import { openPicker, session, useWallet } from '../connect/store';
import { formatSol } from '../screen/format';

interface Props {
  readonly reading: WalletReading;
  /** The empty accounts that can be closed, and what they hold. */
  readonly rent: { readonly lamports: bigint; readonly accounts: number };
  readonly onReview: () => void;
  /** The close code is on its way. */
  readonly opening: boolean;
}

export function ClosePanel({ reading, rent, onReview, opening }: Props) {
  const state = useWallet().session;
  const words = CLOSE_SCREEN.panel;
  const viewed = { address: reading.owner, ownerKind: reading.ownerKind };
  const permission = session()?.mayAct(viewed) ?? null;
  const programOwned = reading.ownerKind === 'program-owned';
  const connected = state?.status === 'connected' ? state.address : null;
  const elsewhere = permission !== null && !permission.allowed && permission.reason === 'another-address';

  if (rent.accounts === 0) {
    // Said to the wallet's own owner only: to anyone else there is nothing to offer and nothing to report.
    return permission?.allowed === true ? (
      <section className="ck-close" data-kind="none" aria-labelledby="ck-close-h">
        <span className="ck-close-mark" aria-hidden="true">
          <Icon name="tick" />
        </span>
        <div className="ck-close-words">
          <h2 id="ck-close-h">{words.noneTitle}</h2>
          <p>{words.none}</p>
        </div>
      </section>
    ) : null;
  }

  return (
    <section className="ck-close" data-kind={elsewhere ? 'read-only' : programOwned ? 'program' : 'offer'} aria-labelledby="ck-close-h">
      <span className="ck-close-mark" aria-hidden="true">
        <Icon name={elsewhere || programOwned ? 'eye' : 'coin'} />
      </span>
      <div className="ck-close-words">
        <h2 id="ck-close-h">{programOwned ? words.cannotTitle : elsewhere ? words.readOnlyTitle : words.title}</h2>
        <p>{programOwned ? MAY_NOT_ACT.programOwned : elsewhere && connected ? words.readOnly(shortAddress(connected)) : words.line(formatSol(rent.lamports), rent.accounts)}</p>
        {/* On a phone there is no Connect: the line about the desktop extension says why. */}
        {!programOwned && !connected && <p className="ck-close-how">{state?.status === 'unusable' ? state.explanation : words.connect}</p>}
        {!programOwned && <p className="ck-close-phone">{CHECK_TEXT.phone}</p>}
      </div>
      {!programOwned && (
        <div className="ck-close-act">
          {permission?.allowed === true ? (
            <button type="button" className="btn btn-primary" onClick={onReview} aria-disabled={opening}>
              {words.review(rent.accounts)}
            </button>
          ) : elsewhere && connected ? (
            <button type="button" className="btn" onClick={() => (window.location.hash = connected)}>
              {words.viewMine}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => openPicker(reading.owner)}>
              {words.connectButton}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
