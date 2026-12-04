// Display formatting shared by the UI, the IC note and the exports.

import type { FieldValue, TableValue, Unit } from '../types';
import { fmtCrore, fmtIndian, fmtPct, fmtRupees, fmtShares, fmtTimes } from './numbers';
import { fmtDate } from './dates';

export function formatValue(v: FieldValue | undefined, unit: Unit, opts: { decimals?: number } = {}): string {
  if (v === null || v === undefined) return 'n/a';
  if (Array.isArray(v)) return v.join('; ');
  if (typeof v === 'object') return `Table (${(v as TableValue).rows.length} rows)`;
  if (typeof v === 'string') return unit === 'DATE' ? fmtDate(v) : v;
  switch (unit) {
    case 'INR':
      return fmtCrore(v, opts.decimals ?? 2);
    case 'INR_PER_SHARE':
      return fmtRupees(v, opts.decimals ?? 2);
    case 'PCT':
      // small percentages (holding in the issuer) keep four decimals so they are not rounded away
      return fmtPct(v, opts.decimals ?? (v !== 0 && Math.abs(v) < 1 ? 4 : 2));
    case 'TIMES':
      return fmtTimes(v, opts.decimals ?? 2);
    case 'SHARES':
      return fmtShares(v);
    case 'DAYS':
      return `${fmtIndian(v, opts.decimals ?? 0)} days`;
    case 'COUNT':
      return fmtIndian(v, 0);
    default:
      return fmtIndian(v, opts.decimals ?? 2);
  }
}

/** Full-precision rendering for audit views (no rounding). */
export function formatExact(v: number | null | undefined, unit: Unit): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
  const s = v.toPrecision(15).replace(/\.?0+$/, '').replace(/\.?0+e/, 'e');
  return unit === 'INR' ? `₹${s}` : s;
}
