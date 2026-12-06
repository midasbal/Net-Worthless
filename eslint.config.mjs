import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';
import boundaries from 'eslint-plugin-boundaries';

// Layer rule (roadmap R0.1): core imports nothing from the other layers; client never imports server;
// server never imports client or ui. `server-only` (imported in every src/server file) is the second, build-time guard.
const layers = {
  core: ['server', 'client', 'ui', 'app'],
  client: ['server', 'app'],
  ui: ['server', 'app'],
  server: ['client', 'ui', 'app'],
};

const bigJs = { name: 'big.js', message: 'big.js is imported only by src/core/money.ts; use its functions (R0.4).' };
const solanaLibraries = { group: ['@solana/*', '@solana-program/*'], message: 'Solana libraries are imported only inside src/core/solana; use its functions (R0.6).' };
const fullZod = ['zod', 'zod/v3', 'zod/v4'].map((name) => ({ name, message: 'Code that can reach the browser imports zod/mini; the full build is for src/server only (R0.3).' }));

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'coverage/**', 'next-env.d.ts', '.raw-capture/**']),
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'import/resolver': { typescript: { project: './tsconfig.json' } },
      'boundaries/elements': [
        { type: 'core', pattern: 'src/core' },
        { type: 'server', pattern: 'src/server' },
        { type: 'client', pattern: 'src/client' },
        { type: 'ui', pattern: 'src/ui' },
        { type: 'app', pattern: 'src/app' },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: Object.entries(layers).map(([from, forbidden]) => ({
            from: { element: { type: from } },
            disallow: { to: { element: { types: forbidden } } },
            message: `The ${from} layer must not import from: ${forbidden.join(', ')}.`,
          })),
        },
      ],
    },
  },
  // Exact money (roadmap R0.4, rule X1). Money paths are every file in src/core, src/server and src/client:
  // no Number(), parseFloat, .toNumber() or `uiAmount` (a float; `uiAmountString` is fine). src/ui and src/app only
  // format values that core/money produced, and scripts and tests are not product code, so they are outside the rule.
  // The allowlist is empty: nothing in the money paths needs these, and a new entry must name its reason here.
  {
    files: ['src/core/**/*.ts', 'src/server/**/*.ts', 'src/client/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.name='Number']", message: 'No Number() on a money path: use core/money (X1).' },
        { selector: "CallExpression[callee.name='parseFloat']", message: 'No parseFloat on a money path: use parseDecimal from core/money (X1).' },
        { selector: "CallExpression[callee.object.name='Number'][callee.property.name='parseFloat']", message: 'No Number.parseFloat on a money path: use parseDecimal from core/money (X1).' },
        { selector: "CallExpression[callee.property.name='toNumber']", message: 'No .toNumber() on a money path (X1).' },
        { selector: "MemberExpression[property.name='uiAmount'], MemberExpression[property.value='uiAmount'], Property[key.name='uiAmount'], Property[key.value='uiAmount']", message: 'uiAmount is a float: use the raw amount, or uiAmountString for interest-bearing and scaled mints (X1).' },
      ],
    },
  },
  // big.js stays behind core/money; client-reachable code imports zod/mini only (the full build is for src/server).
  {
    files: ['**/*.{ts,tsx,mts,mjs}'],
    ignores: ['src/core/money.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs], patterns: [solanaLibraries] }] },
  },
  {
    files: ['src/core/**/*.ts', 'src/client/**/*.ts', 'src/ui/**/*.{ts,tsx}', 'src/app/**/*.{ts,tsx}'],
    ignores: ['src/core/money.ts', 'src/core/solana/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs, ...fullZod], patterns: [solanaLibraries] }] },
  },
  // The one place that imports Solana libraries (R0.6). Everything else, tests included, goes through `@core/solana`.
  {
    files: ['src/core/solana/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs, ...fullZod] }] },
  },
]);
