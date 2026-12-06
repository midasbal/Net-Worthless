export interface TreeFile {
  rel: string;
  abs: string;
  ignored: boolean;
}
export function parseIgnoreLine(raw: string, base?: string): { negate: boolean; dirOnly: boolean; re: RegExp; base: string } | null;
export function isIgnored(rel: string, isDir: boolean, rules: { negate: boolean; dirOnly: boolean; re: RegExp; base: string }[]): boolean;
export function walk(root: string, options?: { scanIgnored?: string[] }): TreeFile[];
export function readText(file: { rel: string; abs: string }, options?: { any?: boolean; maxBytes?: number }): string | null;
export function extensionOf(rel: string): string;
export function lineOf(text: string, offset: number): number;
