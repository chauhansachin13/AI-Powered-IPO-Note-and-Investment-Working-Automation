// Default case parameters. A case overrides these in its manifest or through parameter-changed
// events; nothing here is specific to one issuer.

import type { CaseParameters } from './types';

export const DEFAULT_PARAMS: CaseParameters = {
  appraisalDate: '2026-10-14',
  proposedAmountInr: 200000000,
  bidCategory: 'QIB',
  bidPrice: null,
  board: 'MAINBOARD',
  freshnessHoursDefault: 24,
  exposureStaleDays: 45,
  conflictTolerancePct: 0,
  lowConfidenceThreshold: 0.75,
  narrativeProvider: 'extractive',
  acquisitionPrice: null,
  allottedShares: null,
};
