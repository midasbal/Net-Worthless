import { describe, expect, it } from 'vitest';

describe('server modules under test', () => {
  it('a module that imports "server-only" can be imported by the offline suite', async () => {
    await expect(import('@server/index')).resolves.toBeDefined();
  });
});
