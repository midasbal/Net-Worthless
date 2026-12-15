// A sheet over the page: from the right on a wide screen, from the bottom on a phone. A modal <dialog>, so the focus stays inside
// it, Escape asks to close it, and the focus goes back to what opened it.
import { useEffect, useRef, type ReactNode } from 'react';

import { Icon } from '../landing/Icon';

interface Props {
  readonly id: string;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Kept in view under the scrolling body. */
  readonly footer?: ReactNode;
}

export function Sheet({ id, title, closeLabel, onClose, children, footer }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sh"
      aria-labelledby={`${id}-h`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A click on the dialog itself is a click on what is behind its contents.
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="sh-inner">
        <header className="sh-head">
          <h2 id={`${id}-h`}>{title}</h2>
          <button type="button" className="sh-close" aria-label={closeLabel} onClick={onClose}>
            <Icon name="cross" />
          </button>
        </header>
        <div className="sh-body">{children}</div>
        {footer !== undefined && <footer className="sh-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}
