'use client';

// The app's first action, on the landing page. The address is checked here and carried to the app in the fragment, which a browser
// never sends to a server. The field has no name and the form's method is `dialog`, so even without this script nothing typed here
// is submitted anywhere; spell checking is off, since some browsers send what they check.
import { useRef, useState, type FormEvent } from 'react';

import { ENTER_TEXT } from '@core/copy/landing';

import { judgeAddress } from './address-input';

export function AddressForm() {
  const field = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const warned = message === ENTER_TEXT.refused.phrase || message === ENTER_TEXT.refused.secret;

  const refuse = (kind: keyof typeof ENTER_TEXT.refused) => {
    setMessage(ENTER_TEXT.refused[kind]);
    if (field.current && (kind === 'phrase' || kind === 'secret')) field.current.value = '';
  };
  const onInput = () => {
    const verdict = judgeAddress(field.current?.value ?? '');
    // A secret is not left on the screen to be submitted.
    if (verdict.kind === 'phrase' || verdict.kind === 'secret') refuse(verdict.kind);
    else setMessage('');
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const verdict = judgeAddress(field.current?.value ?? '');
    if (verdict.kind === 'ok') window.location.assign(verdict.to);
    // Submitting the field just cleared of a secret must not replace the warning about it.
    else if (verdict.kind !== 'empty' || !warned) refuse(verdict.kind);
  };

  return (
    <form className="lp-address" method="dialog" onSubmit={onSubmit} noValidate>
      <label className="lp-sr" htmlFor="lp-address">
        {ENTER_TEXT.label}
      </label>
      <div className="lp-field">
        <input
          ref={field}
          id="lp-address"
          type="text"
          placeholder={ENTER_TEXT.placeholder}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby="lp-address-message"
          onInput={onInput}
        />
        <button type="submit" className="btn btn-primary">
          {ENTER_TEXT.button}
        </button>
      </div>
      <div className="lp-under">
        <p className="lp-refused" id="lp-address-message" role="status">
          {message}
        </p>
        <p className="lp-enter-safety">{ENTER_TEXT.safety}</p>
      </div>
    </form>
  );
}
