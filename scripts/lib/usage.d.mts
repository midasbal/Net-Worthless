export const WARN_AT_PERCENT: readonly number[];
export interface KeyUsage {
  readonly plan: string;
  readonly perMinute: number;
  readonly credit: number;
  readonly used: number;
  readonly remaining: number;
  readonly keyUsed: number | null;
}
export function parseKeyUsage(body: unknown): KeyUsage | null;
export function permille(usage: Pick<KeyUsage, 'used' | 'credit'>): number;
export function levelOf(usage: Pick<KeyUsage, 'used' | 'credit'>): number | null;
export function report(usage: KeyUsage): { readonly lines: string[]; readonly code: 0 | 1 | 2 };
