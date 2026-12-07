// The signature of a transaction we are asked to relay (roadmap R0.8). Kit's decoder gives the signature slots and the exact
// message bytes; the check is Ed25519 over those bytes with the user's own public key (the address).
import { getBase58Decoder, getPublicKeyFromAddress, getTransactionDecoder, verifySignature, type Address, type SignatureBytes } from '@solana/kit';

/** The transaction's identifier: its first signature, in base58. Call it only with bytes that passed `signatureProblem`. */
export const signatureOf = (signed: Uint8Array): string => getBase58Decoder().decode(signed.subarray(1, 65));

export type SignatureProblem = 'undecodable' | 'signer_count' | 'signer_not_user' | 'signature_missing' | 'signature_invalid';

/**
 * Null when the transaction has exactly one signature slot, it belongs to `user`, it is present (not all zeros) and it verifies
 * over the message; otherwise the first problem found. Never throws.
 */
export async function signatureProblem(bytes: Uint8Array, user: string): Promise<SignatureProblem | null> {
  let decoded: ReturnType<ReturnType<typeof getTransactionDecoder>['decode']>;
  try {
    decoded = getTransactionDecoder().decode(bytes);
  } catch {
    return 'undecodable';
  }
  const slots = Object.entries(decoded.signatures);
  if (slots.length !== 1) return 'signer_count';
  const [signer, signature] = slots[0] ?? [];
  if (signer !== user) return 'signer_not_user';
  if (signature === null || signature === undefined || signature.every((b) => b === 0)) return 'signature_missing';
  try {
    const key = await getPublicKeyFromAddress(user as Address);
    return (await verifySignature(key, signature as SignatureBytes, decoded.messageBytes)) ? null : 'signature_invalid';
  } catch {
    return 'signature_invalid';
  }
}
