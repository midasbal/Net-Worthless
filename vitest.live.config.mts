import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const require = createRequire(import.meta.url);

// Live suite (test:live): single, cheap runs against real upstreams, run by the builder, never by CI.
export default defineConfig({
  resolve: {
    alias: {
      '@core': dir('./src/core'),
      '@server': dir('./src/server'),
      '@client': dir('./src/client'),
      '@ui': dir('./src/ui'),
      'server-only': join(dirname(require.resolve('server-only')), 'empty.js'),
    },
  },
  test: {
    environment: 'node',
    include: ['test/live/**/*.live.test.ts'],
    testTimeout: 30_000,
  },
});
