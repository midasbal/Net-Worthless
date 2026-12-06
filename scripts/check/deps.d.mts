import type { CheckResult } from './lib/report.mjs';
export const RECORDED: { packageManager: string; nodeRange: string; npmrc: string[] };
export const LICENSE_ALLOWLIST: string[];
export const LICENSE_EXCEPTIONS: { names: RegExp; licence: string; reason: string }[];
export function lockImporter(text: string): Record<string, Record<string, { specifier?: string; version?: string }>>;
export function licenceAllowed(expression: string, allowed: readonly string[]): boolean;
export function check(root: string, options?: Record<string, never>): Promise<CheckResult>;
