// PROVISIONAL COPY: what the app says about token accounts and a wallet read (SPEC 4.2; R1.1, R1.2). check:copy reads this folder.

/** Why an account could not be read; it is left alone. */
export const UNREADABLE_TEXT = {
  'malformed-account': 'The account data is not a valid token account, so it is left alone.',
  'wrong-program': 'The account is not owned by the token program it was listed under, so it is left alone.',
  'wrong-owner': 'The account does not belong to this wallet according to its own data, so it is left alone.',
  'mint-missing': 'The token (mint) of this account could not be found, so its decimals and rules are unknown and it is left alone.',
  'malformed-mint': 'The token (mint) of this account could not be read, so it is left alone.',
  'mint-program-mismatch': 'The token (mint) belongs to a different token program than the account, so it is left alone.',
  'inexact-number': 'The balance of lamports is too large to read exactly here, so the account is left alone.',
} as const;

export const FLAG_TEXT = {
  cpiGuard: 'This account blocks transfers and burns made through another program.',
  permanentDelegate: "The issuer can move or burn anyone's tokens of this mint at any time.",
  permissionedBurn: "This token can be burned only with the issuer's signature.",
  confidentialMintBurn: 'This token does not accept an ordinary burn.',
  confidentialBalance: 'This account has a confidential balance or fee, so it cannot be closed until that is cleared.',
} as const;

/** One sentence for an account's condition. */
export const CONDITION_TEXT = {
  unknownExtension: (where: 'account' | 'mint' | 'both') => `It uses a Token-2022 extension this app does not know (${where === 'both' ? 'on the account and on the token' : where === 'account' ? 'on the account' : 'on the token'}), so it is not touched.`,
  emptyBlocked: {
    'withheld-fees': 'It is empty but holds transfer fees that must be moved out first',
    'foreign-close-authority': 'It is empty but someone else is its close authority',
    'confidential-balance': 'It is empty in the open balance, but it has a confidential balance or fee that has to be cleared first',
  },
  mintGone: 'Its token no longer exists; closing the account returns its rent.',
  frozenEmpty: 'It is empty and frozen; a frozen empty account can still be closed, which returns its rent.',
  emptyWrappedSol: 'It is an empty wrapped-SOL account; closing it returns all of its lamports.',
  empty: 'It is empty; closing it returns its rent.',
  frozenHolding: 'It holds tokens and is frozen by the token issuer, so nothing can be moved.',
  pausedHolding: 'It holds tokens of a mint the issuer has paused, so nothing can be moved or burned until the issuer unpauses it.',
  nonTransferable: 'It holds tokens that cannot be transferred or sold.',
  wrappedSol: 'It holds wrapped SOL.',
  holding: 'It holds tokens.',
} as const;

export const WALLET_NOTICE = {
  programOwned: 'This address is owned by a program, not a regular wallet (for example a multisig or a smart wallet). It is shown read-only: this app cannot sign for it.',
  truncated: {
    token: 'This wallet has more than the maximum Token accounts this app reads. It shows the first ones; the rest are neither shown nor counted.',
    'token-2022': 'This wallet has more than the maximum Token-2022 accounts this app reads. It shows the first ones; the rest are neither shown nor counted.',
  },
  changed: 'The wallet changed while it was being read; read it again to be sure.',
  inexactAccounts: (n: number) => `${n} ${n === 1 ? 'account holds' : 'accounts hold'} a lamport balance too large to read exactly here and ${n === 1 ? 'is' : 'are'} left alone.`,
  inexactBalance: 'The SOL balance is too large to read exactly here, so it is not shown.',
} as const;

// ---- what can happen to an account (R1.2, R1.3) --------------------------------------------------------------------

const NOT_HERE = 'Sellable elsewhere, not offered here: ';
export const SALE_NOT_HERE = {
  cpiGuard: `${NOT_HERE}this account blocks transfers made through another program, which a Jupiter sale needs`,
  unknownExtension: `${NOT_HERE}this token uses an extension this app does not support`,
  transferHook: `${NOT_HERE}this token has a transfer hook`,
} as const;

/** Every keep and blocked explanation says what happens to the rent. */
export const RENT_STAYS = 'Its rent stays in the account.';

export const BLOCKED_TEXT = {
  'frozen-with-balance': "The token's issuer froze it, so nothing can be moved or burned.",
  paused: 'The issuer has paused this token, so nothing can be moved or burned until it is unpaused.',
  'withheld-transfer-fee': 'It holds transfer fees that cannot be moved out, because its token no longer has a transfer-fee setting.',
  'foreign-close-authority': 'Someone else can close this account, and only they can.',
  'confidential-balance': 'It has a confidential balance or fee that has to be cleared before it can be closed.',
} as const;

export const FEES_STUCK_TOKEN_GONE = 'It holds transfer fees that cannot be moved out, because its token no longer exists.';

/** For the token's own fee authority "never yours" would be untrue, so it says what is true of them too. */
export function harvestText(ownFees: boolean, purpose: 'close' | 'burn-close'): string {
  const fees = ownFees ? "They were never part of your balance and go to the token's mint, where you can still withdraw them as its fee authority" : "They were never yours and go to the token's mint";
  return purpose === 'close'
    ? `Closable after releasing the token's fees. ${fees}; then the account closes and your rent comes back.`
    : `Burn and close after releasing the token's fees. ${fees}; your tokens are burned, the account closes and your rent comes back.`;
}

export const KEEP_TEXT = {
  nativeSol: 'It is a wrapped-SOL account, which this app shows but does not close, so its rent stays in the account.',
  collectible: 'Collectibles are never burned by this app, so its rent stays in the account.',
  /** R3.1 (builder's decision): the burn gate has no evidence for a token that can never be quoted or traded. */
  nonTransferable: 'Non-transferable: often a receipt or credential, so this app never burns it; its rent stays.',
} as const;

export const BURN_AND_CLOSE = 'Burning the whole balance and closing the account returns its rent.';
