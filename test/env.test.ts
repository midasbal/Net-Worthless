import { describe, expect, it } from 'vitest';

import { EnvError, parseServerEnv } from '@server/env';

// Injected test values only; none of these is a real key.
const valid = { COINGECKO_API_KEY: 'test-cg-key', HELIUS_API_KEY: 'test-helius-key', JUPITER_API_KEY: 'test-jup-key' };

function failure(source: Record<string, string | undefined>): EnvError {
  try {
    parseServerEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error;
    throw error;
  }
  throw new Error('expected parseServerEnv to throw');
}

describe('server environment', () => {
  it('accepts the three keys and defaults the override to off', () => {
    expect(parseServerEnv(valid)).toEqual({
      coingeckoApiKey: 'test-cg-key',
      heliusApiKey: 'test-helius-key',
      jupiterApiKey: 'test-jup-key',
      coingeckoForceUnavailable: false,
    });
  });

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
    ['', false],
  ])('reads the override %j as %s', (raw, expected) => {
    expect(parseServerEnv({ ...valid, COINGECKO_FORCE_UNAVAILABLE: raw }).coingeckoForceUnavailable).toBe(expected);
  });

  it('names every missing or empty key and never prints a value', () => {
    const error = failure({ COINGECKO_API_KEY: '', JUPITER_API_KEY: 'secret-value-should-not-appear ' });
    expect([...error.variables].sort()).toEqual(['COINGECKO_API_KEY', 'HELIUS_API_KEY', 'JUPITER_API_KEY']);
    expect(error.message).toContain('COINGECKO_API_KEY is empty');
    expect(error.message).toContain('HELIUS_API_KEY is not set');
    expect(error.message).toContain('JUPITER_API_KEY must not contain whitespace');
    expect(error.message).not.toContain('secret-value');
  });

  it('rejects an override that is neither true nor false, naming it without its value', () => {
    const error = failure({ ...valid, COINGECKO_FORCE_UNAVAILABLE: 'yes-please' });
    expect(error.variables).toEqual(['COINGECKO_FORCE_UNAVAILABLE']);
    expect(error.message).not.toContain('yes-please');
  });
});
