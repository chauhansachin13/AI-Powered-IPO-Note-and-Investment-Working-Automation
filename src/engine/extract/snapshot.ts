// Approved public-data snapshots: exchange pages and public portals captured as JSON with the
// retrieval time and the time the data refers to. Each snapshot field becomes a candidate with
// method "snapshot"; snapshots rank below offer documents, filings and the Investment Policy.

import type { FieldValue, Unit } from '../types';
import { FIELD_MAP } from '../catalog/fields';
import { decimalsOf } from './common';
import { add, ExtractContext } from './common';
import { shiftDecimal } from '../util/numbers';
import { parseDate } from '../util/dates';

export interface SnapshotField {
  key: string;
  value: string | number | null;
  unit: string;
  changeable?: boolean;
  excerpt?: string;
  asOf?: string;
}

export interface Snapshot {
  kind: 'public-snapshot';
  snapshotId: string;
  title: string;
  source: string;
  sourceType: 'exchange' | 'public_portal' | string;
  url: string;
  retrievedAt: string;
  retrievalMethod?: string;
  dataAsOf: string;
  dataAsOfNote?: string;
  approval?: { status: 'pending' | 'approved' | 'rejected'; by?: string; at?: string };
  fields: SnapshotField[];
  rawText?: string;
}

/** Snapshot keys that differ from catalogue keys. Keys equal to a catalogue key map to themselves. */
export const SNAPSHOT_KEY_MAP: Record<string, string> = {
  'issue.symbolNse': 'mkt.symbol',
  'issue.anchorShares': 'anchor.shares',
  'issue.qibNetShares': 'issue.qibSharesExAnchor',
  'issue.riiShares': 'issue.retailShares',
  'market.subscriptionQib': 'mkt.subscriptionQib',
  'market.subscriptionNii': 'mkt.subscriptionNii',
  'market.subscriptionRii': 'mkt.subscriptionRetail',
  'market.subscriptionEmployee': 'mkt.subscriptionEmployee',
  'market.subscriptionOverall': 'mkt.subscriptionOverall',
  'issue.isin': 'mkt.isin',
  'issue.listingDate': 'mkt.listingDate',
  'market.cmp': 'mkt.cmp',
  'market.totalMarketCapCr': 'mkt.marketCap',
  'market.freeFloatMarketCapCr': 'mkt.freeFloatMarketCap',
  'market.week52High': 'mkt.week52High',
  'market.week52Low': 'mkt.week52Low',
  'issuer.basicIndustry': 'issuer.industry',
  'issue.issueSizeCr': 'issue.sizeAtCap',
  'issue.finalIssuePrice': 'issue.finalPrice',
  'capital.preIssueShares': 'cap.preIssueShares',
  'capital.postIssueShares': 'cap.postIssueShares',
  'capital.promoterPrePct': 'cap.promoterPrePct',
  'capital.promoterPostPct': 'cap.promoterPostPct',
  'anchor.amountCr': 'anchor.amount',
  'anchor.mfSharePct': 'anchor.mfPct',
  'anchor.lockin30End': 'anchor.lockIn50End',
  'anchor.lockin90End': 'anchor.lockInRestEnd',
  'market.listingPriceNse': 'mkt.listingPriceNse',
  'market.gmp': 'mkt.gmp',
  'fin.netWorth': 'fin.totalEquity',
  'val.marketCapAtUpperBandCr': 'val.mcapAtCap',
  'val.peUpperBand': 'val.peAtCap',
};

const UNIT_MAP: Record<string, Unit> = {
  'INR crore': 'INR',
  'INR million': 'INR',
  INR: 'INR',
  'INR/share': 'INR_PER_SHARE',
  shares: 'SHARES',
  '%': 'PCT',
  x: 'TIMES',
  date: 'DATE',
  text: 'TEXT',
  count: 'COUNT',
  days: 'DAYS',
};

const PERIOD_SUFFIX = /^(.*)\.(FY\d{4}|\d{1,2}M\d{4}-\d{2})$/;

function convert(f: SnapshotField, target: Unit): { value: FieldValue; precision: number | null; note?: string } | null {
  const raw = f.value;
  if (raw === null || raw === undefined || raw === '') return null;
  const from = UNIT_MAP[f.unit];
  if (target === 'LIST') {
    const parts = String(raw).split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
    return { value: parts, precision: null };
  }
  if (target === 'TEXT') return { value: String(raw).trim(), precision: null };
  if (target === 'DATE') {
    const iso = parseDate(String(raw));
    return iso ? { value: iso, precision: null } : null;
  }
  if (from === undefined) return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const dec = decimalsOf(String(raw));
  if (target === 'INR') {
    const exp = f.unit === 'INR crore' ? 7 : f.unit === 'INR million' ? 6 : 0;
    return {
      value: shiftDecimal(num, exp),
      precision: Math.pow(10, exp - dec),
      note: exp ? `Converted from ${f.unit} (${raw})` : undefined,
    };
  }
  if (from !== target) return null;
  return { value: num, precision: Math.pow(10, -dec) };
}

export function extractSnapshot(ctx: ExtractContext): void {
  const snap = ctx.parsed.structured as Snapshot | undefined;
  if (!snap || !Array.isArray(snap.fields)) {
    ctx.notes.push('Snapshot has no field list.');
    return;
  }
  const exchange = snap.sourceType === 'exchange';
  const baseConf = exchange ? 0.97 : 0.9;
  const unmapped: string[] = [];
  const skipped: string[] = [];
  for (const f of snap.fields) {
    let key = f.key;
    let period: string | null = null;
    const pm = PERIOD_SUFFIX.exec(key);
    if (pm) {
      key = pm[1];
      period = pm[2];
    }
    key = SNAPSHOT_KEY_MAP[key] ?? key;
    const def = FIELD_MAP[key];
    if (!def) {
      unmapped.push(f.key);
      continue;
    }
    if (def.periodic && !period) {
      skipped.push(`${f.key} (no period)`);
      continue;
    }
    const conv = convert(f, def.unit);
    if (!conv) {
      skipped.push(`${f.key} (unit ${f.unit} not convertible to ${def.unit})`);
      continue;
    }
    const notes: string[] = [];
    if (conv.note) notes.push(conv.note);
    if (key === 'issuer.industry') notes.push('Exchange industry classification; compared with the bank classification after normalising spelling');
    if (f.changeable) notes.push('Changeable market data');
    add(ctx, key, conv.value, {
      period,
      raw: `${f.key} = ${f.value}${f.unit && f.unit !== 'text' ? ` ${f.unit}` : ''}`,
      page: null,
      excerpt: f.excerpt ? f.excerpt : `${snap.title}: ${f.key} = ${f.value}`,
      locator: snap.url,
      confidence: baseConf,
      method: 'snapshot',
      notes,
      observedAt: f.asOf ?? snap.dataAsOf,
      precision: conv.precision,
    });
  }
  if (unmapped.length) ctx.notes.push(`Snapshot values kept for reference only (no catalogue field): ${unmapped.join(', ')}`);
  if (skipped.length) ctx.notes.push(`Snapshot values not used: ${skipped.join('; ')}`);
}
