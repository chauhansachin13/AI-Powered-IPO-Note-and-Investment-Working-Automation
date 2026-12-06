// Default case parameters. A case overrides these in its manifest or through parameter-changed
// events; nothing here is specific to one issuer.

import type { CaseParameters } from './types';
import { fmtDate } from './util/dates';
import { fmtCrore, fmtIndian, fmtRupees } from './util/numbers';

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

// ---------------------------------------------------------------------------
// Parameters as a person types them: checks before a change is recorded, and readable names for
// the screens that show a change (the dialog itself, the audit trail).
// ---------------------------------------------------------------------------

export interface ParameterEntry {
  appraisalDate: string;
  /** proposed investment in ₹ crore, as typed; blank means not decided */
  amountCrore: string;
  /** ₹ per share, as typed; blank means the default */
  bidPrice?: string;
  acquisitionPrice?: string;
}

/** Price band of the issue when the sources state it, in ₹ per share. */
export interface PriceBand {
  low: number | null;
  high: number | null;
}

function realDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (y < 2000 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** What stops the typed parameters from being recorded; an empty list means nothing does. */
export function checkParameters(e: ParameterEntry, band?: PriceBand): string[] {
  const out: string[] = [];
  if (!realDate(e.appraisalDate)) out.push('Enter the appraisal date.');
  const num = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : Number(s));
  const amount = num(e.amountCrore);
  if (amount !== null && !(Number.isFinite(amount) && amount > 0)) out.push('The proposed investment must be more than zero. Leave it blank if it is not decided yet.');
  const bid = num(e.bidPrice);
  if (bid !== null) {
    if (!(Number.isFinite(bid) && bid > 0)) out.push('The bid price must be more than zero. Leave it blank to bid at the cap of the price band.');
    else if (band && band.low !== null && band.high !== null && (bid < band.low || bid > band.high)) out.push(`The bid price must be within the price band (${fmtRupees(band.low)} to ${fmtRupees(band.high)}).`);
  }
  const acq = num(e.acquisitionPrice);
  if (acq !== null && !(Number.isFinite(acq) && acq > 0)) out.push('The acquisition price must be more than zero. Leave it blank to use the issue price.');
  return out;
}

export const PARAM_LABELS: Record<string, string> = {
  appraisalDate: 'Appraisal date',
  proposedAmountInr: 'Proposed investment',
  bidCategory: 'Bid category',
  bidPrice: 'Bid price',
  acquisitionPrice: 'Acquisition price',
  allottedShares: 'Shares allotted',
  board: 'Board',
  freshnessHoursDefault: 'Market data freshness (hours)',
  exposureStaleDays: 'Exposure data age limit (days)',
  conflictTolerancePct: 'Conflict tolerance (%)',
  lowConfidenceThreshold: 'Low-confidence threshold',
  narrativeProvider: 'Narrative drafting',
};

/** One parameter value in the words used on screen. */
export function formatParam(key: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return key === 'bidPrice' ? 'cap of the price band' : 'not set';
  switch (key) {
    case 'appraisalDate':
      return fmtDate(String(v));
    case 'proposedAmountInr':
      return fmtCrore(Number(v));
    case 'bidPrice':
    case 'acquisitionPrice':
      return fmtRupees(Number(v));
    case 'allottedShares':
      return fmtIndian(Number(v), 0);
    case 'board':
      return v === 'SME' ? 'SME' : v === 'MAINBOARD' ? 'Mainboard' : String(v);
    default:
      return String(v);
  }
}

/** "Proposed investment ₹15.00 cr; Board SME" for the parameter values of a change. Null when the value is not a set of parameters. */
export function describeParameters(values: unknown): string | null {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
  const entries = Object.entries(values as Record<string, unknown>);
  if (!entries.length || !entries.every(([k]) => k in PARAM_LABELS)) return null;
  return entries.map(([k, v]) => `${PARAM_LABELS[k]} ${formatParam(k, v)}`).join('; ');
}
