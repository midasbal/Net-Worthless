import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { findSecrets, readKeys } from '../scripts/lib/secrets.mjs';
import { KINDS, listFixtureFiles, parseFixture, UPSTREAMS } from './support/fixtures';

const files = listFixtureFiles();

describe('fixture linter', () => {
  it('every fixture has provenance and a kind, and the hostile prefix matches the kind', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const { upstream, name, path } of files) {
      const fixture = parseFixture(JSON.parse(readFileSync(path, 'utf8')), `${upstream}/${name}`);
      expect(fixture.provenance.upstream, `${upstream}/${name}`).toBe(upstream);
      expect(KINDS).toContain(fixture.provenance.kind);
      expect(name.startsWith('hostile-'), `${upstream}/${name}`).toBe(fixture.provenance.kind === 'synthetic-hostile');
    }
  });

  it('every upstream has at least one recorded and one hostile fixture', () => {
    for (const upstream of UPSTREAMS) {
      const kinds = new Set(files.filter((f) => f.upstream === upstream).map((f) => parseFixture(JSON.parse(readFileSync(f.path, 'utf8')), f.name).provenance.kind));
      expect(kinds, upstream).toContain('recorded');
      expect(kinds, upstream).toContain('synthetic-hostile');
    }
  });

  it('no fixture contains a key value or a key-bearing pattern (key values are compared only when the variables are present)', () => {
    const keys = readKeys();
    const offenders = files.filter(({ path }) => findSecrets(readFileSync(path, 'utf8'), keys).length > 0).map((f) => `${f.upstream}/${f.name}`);
    expect(offenders).toEqual([]);
  });

  it('the scanner itself flags each seeded pattern and key value (a broken scanner must not pass silently)', () => {
    expect(findSecrets('https://host/?api-key=abc', {})).toHaveLength(1);
    expect(findSecrets('{"x-api-key": "abc"}', {}).length).toBeGreaterThan(0);
    expect(findSecrets('x-cg-pro-api-key: abc', {}).length).toBeGreaterThan(0);
    expect(findSecrets('before SECRETVALUE1 after', { COINGECKO_API_KEY: 'SECRETVALUE1' })).toEqual([{ kind: 'key value', name: 'COINGECKO_API_KEY' }]);
    expect(findSecrets('{"note":"the header x-api-key is documented here"}', {})).toEqual([]);
  });
});
