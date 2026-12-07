// The name and types of the one Solana wallet feature this app uses (Wallet Standard), re-exported here so that nothing outside
// core/solana imports an `@solana/*` package. `signAndSendTransaction` is deliberately not among them: what is signed is checked
// before it is sent, by us (WALLET_SIGNING.md).
export { SolanaSignTransaction } from '@solana/wallet-standard-features';
export type { SolanaSignTransactionFeature, SolanaSignTransactionInput, SolanaSignTransactionOutput } from '@solana/wallet-standard-features';
