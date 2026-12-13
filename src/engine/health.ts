// Document health: four lines that say, at a glance, whether the documents of a case were read the
// way the readers need. A prospectus whose chapters were not found, statements without periods,
// scans read with little confidence and missing mandatory fields each show here before anyone
// reads a value, so a reading that failed as a whole is seen at once and not found field by field.

import type { FieldRecord, SectionMethod, SourceDocument } from './types';
import type { CasePeriods } from './resolve/reconcile';
import type { CaseStats } from './pipeline';
import { periodName } from './catalog/periods';

export type HealthLevel = 'ok' | 'check' | 'problem';

export interface HealthLine {
  id: 'chapters' | 'periods' | 'ocr' | 'coverage';
  label: string;
  text: string;
  level: HealthLevel;
}

export interface DocumentHealth {
  level: HealthLevel;
  lines: HealthLine[];
}

export interface HealthInput {
  docs: SourceDocument[];
  fields: Record<string, FieldRecord>;
  periods: CasePeriods;
  stats: Pick<CaseStats, 'mandatoryCoveragePct' | 'missingCritical' | 'missingNonCritical'>;
}

const METHOD_WORDS: Record<SectionMethod, string> = { contents: 'contents list', bookmarks: 'bookmarks', headings: 'page headings' };
/** Mean OCR confidence (0..100) below which the scans should be looked at, and below which they are a problem. */
export const OCR_CHECK_BELOW = 80;
export const OCR_PROBLEM_BELOW = 60;
/** Mandatory coverage (percent) below which the case is a problem. */
export const COVERAGE_PROBLEM_BELOW = 80;
export const COVERAGE_OK_FROM = 95;

// one field of each statement is enough to say the statement was read for a period
const STATEMENTS: [string, string[]][] = [
  ['profit and loss', ['fin.revenue', 'fin.totalIncome', 'fin.pat']],
  ['balance sheet', ['fin.totalAssets', 'fin.totalEquity', 'fin.totalEquityAndLiabilities']],
  ['cash flow', ['fin.cfo', 'fin.cfi', 'fin.cff']],
];

const worst = (levels: HealthLevel[]): HealthLevel => (levels.includes('problem') ? 'problem' : levels.includes('check') ? 'check' : 'ok');
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function chapters(docs: SourceDocument[]): HealthLine {
  const label = 'Prospectus chapters';
  const offer = docs.filter((d) => d.docType === 'RHP' || d.docType === 'DRHP');
  if (!offer.length) return { id: 'chapters', label, level: 'problem', text: 'No prospectus is among the documents. Most values come from it.' };
  const parts: string[] = [];
  const levels: HealthLevel[] = [];
  for (const d of offer) {
    const m = d.sectionMap;
    if (!m) {
      parts.push(`${d.fileName}: not recorded (the case was built by an earlier version; build it again to see how the chapters were found).`);
      levels.push('check');
      continue;
    }
    if (!m.found) {
      const under = m.notFound.filter((c) => c.searched === 'heading').length;
      const whole = m.notFound.length - under;
      parts.push(
        `${d.fileName}: no chapter map could be built (its contents list, bookmarks and page headings could not be followed). ` +
          (m.notFound.length
            ? `Each reader looked for its chapter in the body: ${under} of ${plural(m.notFound.length, 'chapter')} ${under === 1 ? 'was' : 'were'} read from the pages under a heading of that name${whole ? `, ${whole} from a search of the whole document` : ''}. Values read this way are marked low-confidence.`
            : 'No reader found its chapter.'),
      );
      levels.push('problem');
      continue;
    }
    const by = (Object.keys(METHOD_WORDS) as SectionMethod[]).filter((k) => m.byMethod[k]).map((k) => `${METHOD_WORDS[k]} ${m.byMethod[k]}`);
    let text = `${d.fileName}: ${plural(m.found, 'chapter')} found (${by.join(', ') || 'method not recorded'}); ${m.confirmed === m.found ? 'each starts' : `${m.confirmed} start`} on a page that carries ${m.confirmed === m.found ? 'its' : 'their'} title.`;
    if (m.notFound.length) {
      text += ` Not found: ${list(m.notFound.map((c) => `${c.name} (${c.searched === 'heading' ? `read from the pages under a heading on page ${c.page}` : 'the whole document was searched'})`))}.`;
      levels.push(m.notFound.some((c) => c.searched === 'document') ? 'problem' : 'check');
    } else levels.push(m.confirmed * 2 < m.found ? 'check' : 'ok');
    parts.push(text);
  }
  return { id: 'chapters', label, level: worst(levels), text: parts.join(' ') };
}

function statementPeriods(fields: Record<string, FieldRecord>, periods: CasePeriods): HealthLine {
  const label = 'Statement periods';
  const all = [...periods.annual, ...periods.stub];
  const has = (keys: string[], period: string) => keys.some((k) => {
    const f = fields[`${k}@${period}`];
    return !!f && f.value !== null && f.value !== undefined && f.status !== 'missing' && f.status !== 'not-applicable';
  });
  if (!all.length) return { id: 'periods', label, level: 'problem', text: 'No financial period was read from the statements: no revenue, profit or balance sheet figure has a period.' };
  const gaps: string[] = [];
  for (const p of all) {
    const missing = STATEMENTS.filter(([, keys]) => !has(keys, p)).map(([name]) => name);
    if (missing.length) gaps.push(`${periodName(p)}: no ${list(missing)}`);
  }
  const names = list(all.map((p) => periodName(p)));
  const few = periods.annual.length < 3;
  const text = `${plural(periods.annual.length, 'financial year')}${periods.stub.length ? ` and ${plural(periods.stub.length, 'part-year period')}` : ''} read: ${names}.${gaps.length ? ` Gaps: ${gaps.join('; ')}.` : ' Profit and loss, balance sheet and cash flow were read for each.'}${few ? ' An offer document gives three financial years as a rule: check that none was missed.' : ''}`;
  return { id: 'periods', label, level: gaps.length || few ? 'check' : 'ok', text };
}

function ocr(docs: SourceDocument[]): HealthLine {
  const label = 'Pages read by OCR';
  const scanned = docs.filter((d) => d.ocrPages?.length);
  const pages = scanned.reduce((a, d) => a + d.ocrPages.length, 0);
  if (!pages) return { id: 'ocr', label, level: 'ok', text: 'No page needed OCR: every page has a text layer.' };
  const measured = scanned.filter((d) => typeof d.ocrMeanConfidence === 'number');
  const where = `${plural(pages, 'page')} in ${plural(scanned.length, 'document')}`;
  if (!measured.length) return { id: 'ocr', label, level: 'check', text: `${where}; the confidence was not recorded (the case was built by an earlier version).` };
  const n = measured.reduce((a, d) => a + d.ocrPages.length, 0);
  const mean = measured.reduce((a, d) => a + (d.ocrMeanConfidence as number) * d.ocrPages.length, 0) / n;
  const low = [...measured].sort((a, b) => (a.ocrMeanConfidence as number) - (b.ocrMeanConfidence as number))[0];
  const lowest = low.ocrMeanConfidence as number;
  const level: HealthLevel = mean < OCR_PROBLEM_BELOW ? 'problem' : mean < OCR_CHECK_BELOW || lowest < OCR_PROBLEM_BELOW ? 'check' : 'ok';
  const cloud = scanned.reduce((a, d) => a + (d.cloudOcrPages?.length ?? 0), 0);
  return {
    id: 'ocr',
    label,
    level,
    text: `${where}, mean confidence ${mean.toFixed(0)}%.${measured.length > 1 ? ` Lowest: ${low.fileName} (${lowest.toFixed(0)}%).` : ''}${cloud ? ` ${plural(cloud, 'page')} read by the cloud OCR service.` : ''}${level !== 'ok' ? ' Check the figures taken from these pages against the page images.' : ''}`,
  };
}

function coverage(stats: HealthInput['stats']): HealthLine {
  const pct = stats.mandatoryCoveragePct;
  const level: HealthLevel = pct < COVERAGE_PROBLEM_BELOW ? 'problem' : pct < COVERAGE_OK_FROM || stats.missingCritical > 0 ? 'check' : 'ok';
  const missing = stats.missingCritical + stats.missingNonCritical;
  return {
    id: 'coverage',
    label: 'Mandatory fields',
    level,
    text: `${pct.toFixed(1)}% have a value.${missing ? ` Missing: ${stats.missingCritical} critical and ${stats.missingNonCritical} non-critical.` : ' None is missing.'}`,
  };
}

export function documentHealth(input: HealthInput): DocumentHealth {
  const lines = [chapters(input.docs), statementPeriods(input.fields, input.periods), ocr(input.docs), coverage(input.stats)];
  return { level: worst(lines.map((l) => l.level)), lines };
}

/** The same four lines as one sentence group, for reports. */
export function healthText(h: DocumentHealth): string {
  const word: Record<HealthLevel, string> = { ok: 'in order', check: 'to check', problem: 'problem' };
  return h.lines.map((l) => `${l.label} (${word[l.level]}): ${l.text}`).join(' ');
}
