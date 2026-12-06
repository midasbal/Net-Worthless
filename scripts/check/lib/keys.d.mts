export function decodeBase58(text: string): Uint8Array | null;
export function publicKeyOf(seed: Uint8Array): Uint8Array;
export function isKeypair(bytes: Uint8Array): boolean;
