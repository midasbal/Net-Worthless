export function spend(upstream: string, n?: number): number;
export function callCounts(): Record<string, number>;
export function pickHeaders(headers: Iterable<[string, string]>): Record<string, string>;
export function responseBlock(status: number, headers: Record<string, string>, text: string): { status: number; headers: Record<string, string>; body?: unknown; bodyText?: string };
export function capture(
  upstream: string,
  name: string,
  args: { origin: string; method: string; path: string; query?: Record<string, string>; requestBody?: unknown; script: string; note?: string; kind?: string; capturedAt?: string; response: unknown },
): { dest: string; bytes: number };
