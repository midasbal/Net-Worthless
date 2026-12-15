// What a reader has to know before reading the figures: each with its mark, in the engine's own sentences where it has them.
import type { WalletView } from '@client/wallet-view';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import { VIEW_TEXT } from '@core/copy/wallet-screen';

import { Icon, type IconName } from '../../landing/Icon';

export function Notice({ icon, children }: { readonly icon: IconName; readonly children: string }) {
  return (
    <p className="ck-banner">
      <Icon name={icon} />
      <span>{children}</span>
    </p>
  );
}

export function Notices({ view }: { readonly view: WalletView }) {
  const { reading, rows, valuation, phase } = view;
  const delegated = rows.filter((row) => row.delegated).length;
  return (
    <>
      {view.coingecko.unavailable && <Notice icon="unplug">{FALLBACK_TEXT.bannerClose(view.coingecko.keyEnded)}</Notice>}
      {reading?.notices.map((notice) => (
        <Notice key={notice} icon={reading.ownerKind === 'program-owned' ? 'eye' : 'alert'}>
          {notice}
        </Notice>
      ))}
      {delegated > 0 && <Notice icon="key">{VIEW_TEXT.delegates(delegated)}</Notice>}
      {!view.coingecko.unavailable && valuation?.health.coingecko === 'partial' && phase !== 'pricing' && <Notice icon="alert">{VIEW_TEXT.partialData}</Notice>}
    </>
  );
}
