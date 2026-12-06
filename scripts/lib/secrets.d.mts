export const KEY_NAMES: readonly string[];
export interface Finding {
  readonly kind: string;
  readonly name: string;
}
export function readKeys(): Record<string, string>;
export function findSecrets(text: string, keys?: Record<string, string>): Finding[];
export function redact(text: string, keys?: Record<string, string>): string;
export function assertClean(text: string, label: string, keys?: Record<string, string>): void;
