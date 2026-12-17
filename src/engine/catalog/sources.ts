// Source hierarchy and document type detection.
// Hierarchy (problem statement, Task 3): RHP -> official exchange / issuer / lead-manager filings
// -> anchor allocation filing -> investment policy -> approved public snapshots -> previous notes.

import type { Confidentiality, DocType } from '../types';

export const HIERARCHY: Record<DocType, number> = {
  RHP: 1,
  DRHP: 1,
  ABRIDGED_PROSPECTUS: 1,
  EXCHANGE_ISSUE_INFO: 2,
  PRICE_BAND_AD: 2,
  RATING_RATIONALE: 2,
  ANCHOR_ALLOCATION: 3,
  INVESTMENT_POLICY: 4,
  EXPOSURE_SUMMARY: 4,
  PUBLIC_SNAPSHOT: 5,
  PREVIOUS_NOTE: 6,
  OUTPUT_TEMPLATE: 7,
  OTHER: 8,
};

export const HIERARCHY_LABELS: Record<number, string> = {
  1: 'Offer document (RHP)',
  2: 'Official exchange / issuer / lead-manager filing',
  3: 'Anchor allocation filing',
  4: 'Bank internal (policy / exposure)',
  5: 'Approved public-data snapshot',
  6: 'Previous note',
  7: 'Template',
  8: 'Other',
};

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  RHP: 'Red herring prospectus',
  DRHP: 'Draft red herring prospectus',
  ABRIDGED_PROSPECTUS: 'Abridged prospectus',
  EXCHANGE_ISSUE_INFO: 'Exchange issue information',
  PRICE_BAND_AD: 'Price band advertisement',
  RATING_RATIONALE: 'Rating rationale',
  ANCHOR_ALLOCATION: 'Anchor allocation filing',
  INVESTMENT_POLICY: 'Investment policy extract',
  EXPOSURE_SUMMARY: 'Capital market exposure summary',
  PUBLIC_SNAPSHOT: 'Public-data snapshot',
  PREVIOUS_NOTE: 'Previous IPO note',
  OUTPUT_TEMPLATE: 'Output template',
  OTHER: 'Other',
};

export const DEFAULT_CONFIDENTIALITY: Record<DocType, Confidentiality> = {
  RHP: 'PUBLIC',
  DRHP: 'PUBLIC',
  ABRIDGED_PROSPECTUS: 'PUBLIC',
  EXCHANGE_ISSUE_INFO: 'PUBLIC',
  PRICE_BAND_AD: 'PUBLIC',
  RATING_RATIONALE: 'PUBLIC',
  ANCHOR_ALLOCATION: 'PUBLIC',
  INVESTMENT_POLICY: 'CONFIDENTIAL',
  EXPOSURE_SUMMARY: 'RESTRICTED',
  PUBLIC_SNAPSHOT: 'PUBLIC',
  PREVIOUS_NOTE: 'INTERNAL',
  OUTPUT_TEMPLATE: 'INTERNAL',
  OTHER: 'INTERNAL',
};

/** Guess the document type from its file name and (optionally) the first page text. */
export function detectDocType(fileName: string, firstText = ''): DocType {
  const n = fileName.toLowerCase();
  const t = firstText.toLowerCase();
  if (n.endsWith('.json')) return 'PUBLIC_SNAPSHOT';
  if (/(cme|exposure|capital[ _-]*market)/.test(n) && /\.(xlsx|csv|pptx)$/.test(n)) return 'EXPOSURE_SUMMARY';
  if (/template/.test(n)) return 'OUTPUT_TEMPLATE';
  if (/policy/.test(n) || /investment policy/.test(t)) return 'INVESTMENT_POLICY';
  if (/anchor/.test(n) && !/parameter/.test(n)) return 'ANCHOR_ALLOCATION';
  if (/price\s*band|_ad_|\bad\b/.test(n)) return 'PRICE_BAND_AD';
  if (/(pre|post)anchor|parameter|issue[_ -]?info/.test(n) || /security parameters/.test(t)) return 'EXCHANGE_ISSUE_INFO';
  if (/abridged/.test(n) || /abridged prospectus/.test(t.slice(0, 400))) return 'ABRIDGED_PROSPECTUS';
  if (/drhp/.test(n) || /draft red herring/.test(t.slice(0, 600))) return 'DRHP';
  if (/rhp|red.?herring|prospectus/.test(n) || /red herring prospectus/.test(t.slice(0, 600))) return 'RHP';
  if (/rating|rationale/.test(n)) return 'RATING_RATIONALE';
  if (/note|ic[_ -]?memo/.test(n)) return 'PREVIOUS_NOTE';
  return 'OTHER';
}
