// The docs pages with their figures filled in: the recorded ones the landing page shows, and the counts taken at build.
import 'server-only';

import { docPages } from '@core/copy/docs';

import { HELD, ORCA, RUNS } from '../landing/figures';

export const DOCS = docPages(
  { held: HELD, orcaListed: ORCA.value, orcaPool: ORCA.poolMoney, closeAccounts: RUNS.close.accounts, closeSol: RUNS.close.sol },
  {
    testFiles: Number(process.env.DOCS_TEST_FILES),
    liveFiles: Number(process.env.DOCS_LIVE_FILES),
    recordings: Number(process.env.DOCS_RECORDINGS),
    guards: Number(process.env.DOCS_GUARDS),
    budgetKb: Number(process.env.DOCS_BUDGET_KB),
  },
);
