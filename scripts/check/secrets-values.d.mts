export const KEY_NAMES: string[];
export function readKeys(envText: string): Record<string, string>;
export function countValues(options: { root: string; envFile: string; stdinText?: string }): ({ name: string; count: number; skipped?: undefined } | { name: string; skipped: true; count?: undefined })[];
export function valuesCli(argv?: string[]): Promise<number>;
