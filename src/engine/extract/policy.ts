// Investment Policy (scanned, redacted): OCR text is split into numbered clauses, and each policy
// parameter is located by what the clause says rather than by its number, so a renumbered policy
// still works. The clause number found is kept as the reference shown next to every check.

import type { TableValue } from '../types';
import { parseDate } from '../util/dates';
import { parseNumber, shiftDecimal } from '../util/numbers';
import { add, confidenceForPage, ExtractContext, firstFlat, lineBox, searchFlat, TextHit } from './common';

export interface PolicyClause {
  clause: string;
  heading: string | null;
  text: string;
  hit: TextHit;
}

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** OCR variants of the minus in ratings ("BBB–", "BBB—", "BBB _") become "-". */
export function normRating(s: string): string {
  return s.toUpperCase().replace(/\s+/g, '').replace(/[–—−_~]/g, '-').trim();
}

export function readClauses(ctx: ExtractContext): PolicyClause[] {
  const hits = searchFlat(
    ctx.parsed,
    /(?<![:\w.])(?<![:;]\s)\b(\d{1,2}\.\d{1,2})\s+(?=[A-Z"“'])(.+?)(?=\s\d{1,2}\.\d{1,2}\s+[A-Z"“']|\s\d{1,2}\.\s+[A-Z]{3,}|\sANNEX\b|\sInvestment Policy v|$)/,
  );
  const out: PolicyClause[] = [];
  for (const h of hits) {
    const text = h.match[2].trim();
    if (text.length < 25) continue;
    const hd = /^([A-Z][A-Za-z\- ]{2,50}?):\s/.exec(text);
    out.push({ clause: h.match[1], heading: hd ? hd[1].trim() : null, text: `${h.match[1]} ${text}`, hit: h });
  }
  return out;
}

interface Param {
  key: string;
  label: string;
  where: RegExp; // identifies the clause
  read: (text: string) => { value: number | string; precision?: number; note?: string } | null;
}

const crore = (m: RegExpExecArray | null, i = 1) => {
  if (!m) return null;
  const p = parseNumber(m[i]);
  if (p.value === null) return null;
  return { value: shiftDecimal(p.value, 7), precision: shiftDecimal(Math.pow(10, -p.decimals), 7), note: `Stated as Rs. ${m[i]} crore` };
};

const pct = (m: RegExpExecArray | null, i = 1) => (m ? { value: Number(m[i]), precision: m[i].includes('.') ? Math.pow(10, -m[i].split('.')[1].length) : 1 } : null);

export const POLICY_PARAMS: Param[] = [
  {
    key: 'pol.minRating',
    label: 'Minimum long-term rating',
    where: /credit rating/i,
    read: (t) => {
      const m = /rating of\s+([A-D]{1,3}\s?[+\-–—−_]?)\s*(?:or|and)\s+above/i.exec(t);
      return m ? { value: normRating(m[1]) } : null;
    },
  },
  {
    key: 'pol.minOutlook',
    label: 'Minimum outlook',
    where: /credit rating/i,
    read: (t) => {
      const m = /with an?\s+(Positive|Stable|Developing|Negative)\s+(?:or better\s+)?outlook/i.exec(t);
      return m ? { value: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), note: /or better/i.test(t) ? 'or better' : undefined } : null;
    },
  },
  { key: 'pol.minMcap', label: 'Minimum post-issue market capitalisation', where: /market capitali[sz]ation/i, read: (t) => crore(/at least Rs\.?\s*([\d,]+(?:\.\d+)?)\s*crore/i.exec(t)) },
  {
    key: 'pol.profitYears',
    label: 'Profit track record',
    where: /profit/i,
    read: (t) => {
      const m = /each of the (\w+)\s+(?:financial|fiscal)\s+years/i.exec(t);
      if (!m) return null;
      const n = WORD_NUM[m[1].toLowerCase()] ?? Number(m[1]);
      return Number.isFinite(n) ? { value: n } : null;
    },
  },
  { key: 'pol.minFreeFloat', label: 'Minimum free float', where: /free float/i, read: (t) => pct(/at least (\d+(?:\.\d+)?)\s*%/i.exec(t)) },
  { key: 'pol.maxBankHolding', label: 'Maximum holding', where: /holding/i, read: (t) => pct(/less than (\d+(?:\.\d+)?)\s*%/i.exec(t)) },
  { key: 'pol.maxIndustryGroup', label: 'Industry / group limit', where: /industry and group|industry or group|concentration/i, read: (t) => crore(/not exceed Rs\.?\s*([\d,]+(?:\.\d+)?)\s*crore/i.exec(t)) },
  { key: 'pol.maxIssuer', label: 'Single issuer limit', where: /single (?:issuer|IPO)/i, read: (t) => crore(/not exceed Rs\.?\s*([\d,]+(?:\.\d+)?)\s*crore/i.exec(t)) },
  { key: 'pol.annualLimit', label: 'Annual IPO limit', where: /annual limit|financial year shall not exceed/i, read: (t) => crore(/not exceed Rs\.?\s*([\d,]+(?:\.\d+)?)\s*crore/i.exec(t)) },
  { key: 'pol.cmeDirectPct', label: 'Direct CME limit', where: /capital market exposure:/i, read: (t) => pct(/direct capital market exposure shall not exceed (\d+(?:\.\d+)?)\s*%/i.exec(t)) },
  { key: 'pol.cmeAggregatePct', label: 'Aggregate CME limit', where: /capital market exposure:/i, read: (t) => pct(/aggregate capital market exposure shall not exceed (\d+(?:\.\d+)?)\s*%/i.exec(t)) },
  { key: 'pol.ipoSubLimit', label: 'IPO book limit', where: /IPO book|outstanding book/i, read: (t) => crore(/not exceed Rs\.?\s*([\d,]+(?:\.\d+)?)\s*crore/i.exec(t)) },
  {
    key: 'pol.exposureMaxAgeDays',
    label: 'Maximum age of exposure data',
    where: /exposure summary/i,
    read: (t) => {
      const m = /not be older than (\d{1,3}) days/i.exec(t);
      return m ? { value: +m[1] } : null;
    },
  },
  { key: 'pol.stopLossPct', label: 'Stop-loss', where: /stop-?\s?loss/i, read: (t) => pct(/(\d+(?:\.\d+)?)\s*%\s*below the acquisition price/i.exec(t)) },
];

export function extractPolicy(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const conf = (h: TextHit) => confidenceForPage(h.page, 0.95);
  let h = firstFlat(P, /Policy version[:;.\s]+v?(\d+(?:\.\d+)*)/i);
  if (h) {
    add(ctx, 'pol.version', h.match[1], { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf(h), method: 'ocr' });
    ctx.doc.versionLabel = `v${h.match[1]}`;
  }
  h = firstFlat(P, /Effective date[:\s]+(\d{1,2}[\s\-/.]+[A-Za-z]{3,9}[\s\-/.,]+\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[/.]\d{1,2}[/.]\d{4})/i);
  const eff = h ? parseDate(h.match[1].replace(/[.]/g, '-')) : null;
  if (h && eff) {
    add(ctx, 'pol.effectiveDate', eff, { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf(h), method: 'ocr' });
    ctx.doc.versionDate = eff;
  }

  const clauses = readClauses(ctx);
  const table: TableValue = { columns: ['Clause', 'Heading', 'Text', 'Page'], rows: clauses.map((c) => [c.clause, c.heading, c.text, c.hit.page.pageNo]) };
  if (clauses.length) {
    add(ctx, 'pol.clauses', table, {
      raw: `${clauses.length} clauses`,
      page: clauses[0].hit.page,
      excerpt: `${clauses.length} numbered clauses read by OCR`,
      confidence: Math.min(...clauses.map((c) => conf(c.hit))),
      method: 'ocr',
    });
  }
  const missing: string[] = [];
  for (const p of POLICY_PARAMS) {
    let found = false;
    for (const c of clauses) {
      if (!p.where.test(c.text)) continue;
      const r = p.read(c.text);
      if (!r) continue;
      const notes = [`Clause ${c.clause}${c.heading ? ` (${c.heading})` : ''}`];
      if (r.note) notes.push(r.note);
      add(ctx, p.key, r.value, {
        raw: c.text,
        page: c.hit.page,
        excerpt: c.text,
        bbox: lineBox(c.hit.lines),
        locator: `Clause ${c.clause}`,
        confidence: conf(c.hit),
        method: 'ocr',
        notes,
        precision: r.precision ?? null,
      });
      found = true;
      break;
    }
    if (!found) missing.push(p.label);
  }
  if (missing.length) ctx.notes.push(`Policy parameters not found in the document: ${missing.join(', ')}. The rules that need them go to manual review.`);
  if (/synthetic sample/i.test(P.pages.map((p) => p.text).join(' '))) ctx.notes.push('Document is marked as a synthetic sample.');
}

/** Clause lookup used by the policy engine to show the clause text next to each check. */
export function clauseRows(table: TableValue | null | undefined): Map<string, { text: string; page: number | null; heading: string | null }> {
  const m = new Map<string, { text: string; page: number | null; heading: string | null }>();
  if (!table) return m;
  for (const r of table.rows) m.set(String(r[0]), { text: String(r[2] ?? ''), page: typeof r[3] === 'number' ? r[3] : null, heading: (r[1] as string) ?? null });
  return m;
}
