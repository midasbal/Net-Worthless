import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UPSTREAMS = ['helius', 'jupiter', 'coingecko', 'solana-rpc'] as const;
export const KINDS = ['recorded', 'synthetic-hostile', 'test-input'] as const;

export type Upstream = (typeof UPSTREAMS)[number];
export type FixtureKind = (typeof KINDS)[number];

export interface Provenance {
  upstream: Upstream;
  kind: FixtureKind;
  /** Scheme and host only, never a key. */
  origin: string;
  method: string;
  /** Path without secrets; wallet addresses and mints are public data. */
  path: string;
  /** Query parameters minus any key. */
  query: Readonly<Record<string, string>>;
  capturedAt: string;
  script: string;
  requestBody?: unknown;
  note?: string;
}

export interface FixtureResponse<TBody> {
  status: number;
  headers: Readonly<Record<string, string>>;
  /** Parsed JSON body. */
  body?: TBody;
  /** Raw text when the body is not valid JSON (malformed-body fixtures). */
  bodyText?: string;
}

export interface Fixture<TBody = unknown> {
  provenance: Provenance;
  response: FixtureResponse<TBody>;
}

export const FIXTURE_ROOT = fileURLToPath(new URL('../fixtures/', import.meta.url));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks the provenance header and the response block; throws with the file label on the first problem. */
export function parseFixture<TBody = unknown>(raw: unknown, label: string): Fixture<TBody> {
  if (!isRecord(raw) || !isRecord(raw['provenance']) || !isRecord(raw['response'])) throw new Error(`${label}: needs "provenance" and "response" objects`);
  const p = raw['provenance'];
  for (const field of ['upstream', 'kind', 'origin', 'method', 'path', 'capturedAt', 'script'] as const) {
    if (typeof p[field] !== 'string' || p[field] === '') throw new Error(`${label}: provenance.${field} is missing`);
  }
  if (!(UPSTREAMS as readonly unknown[]).includes(p['upstream'])) throw new Error(`${label}: unknown upstream`);
  if (!(KINDS as readonly unknown[]).includes(p['kind'])) throw new Error(`${label}: unknown kind`);
  if (!isRecord(p['query'])) throw new Error(`${label}: provenance.query must be an object`);
  if (Number.isNaN(Date.parse(String(p['capturedAt'])))) throw new Error(`${label}: provenance.capturedAt is not a date`);
  const r = raw['response'];
  if (typeof r['status'] !== 'number') throw new Error(`${label}: response.status must be a number`);
  if (!isRecord(r['headers'])) throw new Error(`${label}: response.headers must be an object`);
  if (!('body' in r) && typeof r['bodyText'] !== 'string') throw new Error(`${label}: response needs "body" or "bodyText"`);
  return raw as unknown as Fixture<TBody>;
}

export function loadFixture<TBody = unknown>(upstream: Upstream, name: string): Fixture<TBody> {
  const label = `${upstream}/${name}`;
  return parseFixture<TBody>(JSON.parse(readFileSync(join(FIXTURE_ROOT, upstream, `${name}.json`), 'utf8')), label);
}

export function listFixtureFiles(): { upstream: Upstream; name: string; path: string }[] {
  return UPSTREAMS.flatMap((upstream) =>
    readdirSync(join(FIXTURE_ROOT, upstream))
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => ({ upstream, name: file.slice(0, -'.json'.length), path: join(FIXTURE_ROOT, upstream, file) })),
  );
}
