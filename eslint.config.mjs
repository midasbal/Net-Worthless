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
const internalSolana = { group: ['@core/solana/internal', '**/solana/internal'], message: 'src/core/solana/internal is for tests and the toolkit itself; use verifySale and verifyClosePlan (R0.6).' };
const GATE_ONLY = 'GateApproved values are created only by the burn-gate evaluator (src/core/gate/evaluator.ts, R3.4) and by tests.';
// The creating function only: `usableApproval`, which merely reads, is free to import (a namespace import is refused too).
const gateFactory = { group: ['@core/gate/factory', '**/gate/factory', './factory'], importNames: ['createGateApproved'], message: GATE_ONLY };
const fullZod = ['zod', 'zod/v3', 'zod/v4'].map((name) => ({ name, message: 'Code that can reach the browser imports zod/mini; the full build is for src/server only (R0.3).' }));

// Brands (R0.6 review): `ClientTerms` and `GateApproved` are what stop a server value or a guessed value from reaching a
// check. No type assertion may produce either outside its defining file, and `clientTerms(` may be called only from the
// files named in CLIENT_TERMS_ALLOWED.
const BRAND_DEFINITIONS = ['src/core/solana/terms.ts', 'src/core/gate/factory.ts', 'src/core/consent.ts'];
// src/server/relay-guard.ts (R0.8): the terms it checks are, by design, the ones the client sent; the guard is defence in depth and
// says so in its header. src/client/sale-controller.ts (R4.3): the terms are this client's own account read and its own quote.
// src/client/plan-check.ts (R1.4): the terms are the plan this client built from its own read of the chain.
const CLIENT_TERMS_ALLOWED = ['src/server/relay-guard.ts', 'src/client/plan-check.ts', 'src/client/sale-controller.ts'];
const assertionTo = (name) => [
  { selector: `TSAsExpression[typeAnnotation.typeName.name='${name}']`, message: `No type assertion to ${name}: it is created only in its defining file (R0.6).` },
  { selector: `TSTypeAssertion[typeAnnotation.typeName.name='${name}']`, message: `No type assertion to ${name}: it is created only in its defining file (R0.6).` },
];
const brandAssertions = [...assertionTo('GateApproved'), ...assertionTo('ClientTerms'), ...assertionTo('ConsentedBurn')];
const clientTermsCall = { selector: "CallExpression[callee.name='clientTerms']", message: 'clientTerms( may be called only from the files named in CLIENT_TERMS_ALLOWED (eslint.config.mjs) and from tests: the value must be the client\'s own data (R0.6).' };
const moneySelectors = [
  { selector: "CallExpression[callee.name='Number']", message: 'No Number() on a money path: use core/money (X1).' },
  { selector: "CallExpression[callee.name='parseFloat']", message: 'No parseFloat on a money path: use parseDecimal from core/money (X1).' },
  { selector: "CallExpression[callee.object.name='Number'][callee.property.name='parseFloat']", message: 'No Number.parseFloat on a money path: use parseDecimal from core/money (X1).' },
  { selector: "CallExpression[callee.property.name='toNumber']", message: 'No .toNumber() on a money path (X1).' },
  { selector: "MemberExpression[property.name='uiAmount'], MemberExpression[property.value='uiAmount'], Property[key.name='uiAmount'], Property[key.value='uiAmount']", message: 'uiAmount is a float: use the raw amount, or uiAmountString for interest-bearing and scaled mints (X1).' },
];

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
    ignores: BRAND_DEFINITIONS,
    rules: { 'no-restricted-syntax': ['error', ...moneySelectors, ...brandAssertions, clientTermsCall] },
  },
  { files: BRAND_DEFINITIONS, rules: { 'no-restricted-syntax': ['error', ...moneySelectors] } },
  { files: ['src/ui/**/*.{ts,tsx}', 'src/app/**/*.{ts,tsx}'], rules: { 'no-restricted-syntax': ['error', ...brandAssertions, clientTermsCall] } },
  // X4 (R0.9, check:render): raw HTML is never rendered; `pnpm check:render` repeats this with the other sinks and an empty allowlist.
  { files: ['src/**/*.{ts,tsx}'], rules: { 'react/no-danger': 'error' } },
  // Tests and scripts may call `clientTerms` and the gate factory (they are the stand-ins for the flows that do not exist
  // yet), but may not assert a type into either brand.
  { files: ['test/**/*.{ts,tsx,mts}', 'scripts/**/*.{mjs,ts}'], rules: { 'no-restricted-syntax': ['error', ...brandAssertions] } },
  // Files that may call `clientTerms(`: CLIENT_TERMS_ALLOWED above.
  ...(CLIENT_TERMS_ALLOWED.length > 0 ? [{ files: CLIENT_TERMS_ALLOWED, rules: { 'no-restricted-syntax': ['error', ...moneySelectors, ...brandAssertions] } }] : []),
  // big.js stays behind core/money; client-reachable code imports zod/mini only (the full build is for src/server);
  // Solana libraries stay inside src/core/solana; its internal module and the GateApproved factory have named users only.
  {
    files: ['**/*.{ts,tsx,mts,mjs}'],
    ignores: ['src/core/money.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs], patterns: [solanaLibraries, internalSolana, gateFactory] }] },
  },
  {
    files: ['src/core/**/*.ts', 'src/client/**/*.ts', 'src/ui/**/*.{ts,tsx}', 'src/app/**/*.{ts,tsx}'],
    ignores: ['src/core/money.ts', 'src/core/solana/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs, ...fullZod], patterns: [solanaLibraries, internalSolana, gateFactory] }] },
  },
  // The one place that imports Solana libraries (R0.6). Everything else goes through `@core/solana`.
  {
    files: ['src/core/solana/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs, ...fullZod], patterns: [gateFactory] }] },
  },
  // Tests may use the internal toolkit module and the factory, but never a Solana library without a visible exception.
  {
    files: ['test/**/*.{ts,tsx,mts}'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs], patterns: [solanaLibraries] }] },
  },
  // The burn-gate evaluator (R3.4) is the one src file that may create GateApproved values.
  {
    files: ['src/core/gate/evaluator.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [bigJs, ...fullZod], patterns: [solanaLibraries, internalSolana] }] },
  },
]);
