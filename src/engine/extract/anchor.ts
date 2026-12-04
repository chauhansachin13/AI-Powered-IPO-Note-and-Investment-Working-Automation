// Anchor allocation filing (intimation letter to the stock exchanges).
// Investor names wrap above and below the row's figures (cells are vertically centred), so
// rows are rebuilt from geometry: a row's name lines are symmetric around its value line.

import type { Line, ParsedPage, TableValue } from '../types';
import { parseDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { add, ExtractContext, firstFlat, intOf, lineBox, money } from './common';

const VALUE_LINE = /^(?:(\d{1,3})\.\s+)?(.*?)\s*(\d{1,3}(?:,\d{2,3})+|\d{1,3})\s+(\d{1,3}\.\d{2})%\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/;
const TOTAL_LINE = /^TOTAL\s+([\d,]+)\s+(\d{1,3}\.\d{2})%\s+([\d,]+\.\d{2})$/i;

export interface AnchorRow {
  table: number;
  sno: number | null;
  name: string;
  shares: number;
  pct: number;
  price: number;
  amount: number;
  page: ParsedPage;
  lines: Line[];
}

export interface AnchorTotal {
  table: number;
  shares: number;
  pct: number;
  amount: number;
  page: ParsedPage;
  line: Line;
}

function mode(xs: number[]): number | null {
  const m = new Map<number, number>();
  for (const x of xs) m.set(Math.round(x), (m.get(Math.round(x)) ?? 0) + 1);
  let best: number | null = null;
  let n = 0;
  for (const [k, v] of m) if (v > n) {
    best = k;
    n = v;
  }
  return best;
}

export function parseAnchorRows(pages: ParsedPage[]): { rows: AnchorRow[]; totals: AnchorTotal[] } {
  const rows: AnchorRow[] = [];
  const totals: AnchorTotal[] = [];
  let table = 0;
  for (const page of pages) {
    const L = page.lines;
    const vIdx = L.map((l, i) => (VALUE_LINE.test(l.text.trim()) ? i : -1)).filter((i) => i >= 0);
    const tIdx = L.map((l, i) => (TOTAL_LINE.test(l.text.trim()) ? i : -1)).filter((i) => i >= 0);
    if (!vIdx.length) {
      for (const ti of tIdx) {
        const m = TOTAL_LINE.exec(L[ti].text.trim())!;
        totals.push({ table, shares: intOf(m[1])!, pct: +m[2], amount: parseNumber(m[3]).value!, page, line: L[ti] });
        table++;
      }
      continue;
    }
    const firstV = vIdx[0];
    const lastV = vIdx[vIdx.length - 1];
    // name column: most common left edge of non-value lines inside the table zone
    // lines directly above or below a value line are name fragments; their left edge is the name column
    const adjacent = vIdx.flatMap((v) => [v - 1, v + 1]).filter((i) => i >= 0 && i < L.length && !vIdx.includes(i) && !tIdx.includes(i));
    const nameX = mode(adjacent.map((i) => L[i].x0));
    const isName = (i: number) =>
      !vIdx.includes(i) && !tIdx.includes(i) && nameX !== null && Math.abs(L[i].x0 - nameX) <= 4 && !/^(Out of the total|All capitalized|Set forth|Name of|No\. of)/i.test(L[i].text);
    // lines above the first value row that belong to it: contiguous name lines directly above
    let above: number[] = [];
    for (let i = firstV - 1; i >= 0 && isName(i) && L[i].y - L[firstV].y < 50; i--) above.unshift(i);
    // walk rows, splitting the name lines between consecutive value lines by symmetry
    const rowLines: number[][] = [];
    for (let r = 0; r < vIdx.length; r++) {
      const v = vIdx[r];
      const next = r + 1 < vIdx.length ? vIdx[r + 1] : null;
      // stop at a TOTAL line between rows
      const totalBetween = tIdx.find((t) => t > v && (next === null || t < next));
      const end = totalBetween ?? next ?? L.length;
      const between: number[] = [];
      for (let i = v + 1; i < end; i++) if (isName(i)) between.push(i);
      const wantBelow = above.length;
      let below: number[];
      let nextAbove: number[];
      if (next === null || totalBetween !== undefined) {
        below = between.slice(0, wantBelow);
        nextAbove = [];
      } else if (between.length >= wantBelow) {
        below = between.slice(0, wantBelow);
        nextAbove = between.slice(wantBelow);
      } else {
        // inconsistent wrapping: assign by vertical distance
        below = between.filter((i) => L[v].y - L[i].y < L[i].y - L[next].y);
        nextAbove = between.filter((i) => !below.includes(i));
      }
      rowLines.push([...above, v, ...below]);
      above = nextAbove;
      if (totalBetween !== undefined) {
        // rows after a TOTAL belong to the next table; their above-lines start after the total
        above = [];
        if (next !== null) for (let i = next - 1; i > totalBetween && isName(i); i--) above.unshift(i);
      }
    }
    vIdx.forEach((v, r) => {
      const m = VALUE_LINE.exec(L[v].text.trim())!;
      const parts = rowLines[r].map((i) => (i === v ? m[2] : L[i].text.trim())).filter(Boolean);
      // a fragment ending in a word-hyphen ("LONG-") continues the same word on the next line
      const name = parts
        .reduce((acc, p) => (acc && /[A-Za-z0-9]-$/.test(acc) ? acc + p : acc ? `${acc} ${p}` : p), '')
        .replace(/\s+-\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
      // advance the table counter for any TOTAL lines above this row
      for (const t of tIdx) if (t < v && !totals.some((x) => x.line === L[t])) {
        const tm = TOTAL_LINE.exec(L[t].text.trim())!;
        totals.push({ table, shares: intOf(tm[1])!, pct: +tm[2], amount: parseNumber(tm[3]).value!, page, line: L[t] });
        table++;
      }
      rows.push({
        table,
        sno: m[1] ? +m[1] : null,
        name,
        shares: intOf(m[3])!,
        pct: +m[4],
        price: parseNumber(m[5]).value!,
        amount: parseNumber(m[6]).value!,
        page,
        lines: rowLines[r].map((i) => L[i]),
      });
    });
    for (const t of tIdx) if (t > lastV && !totals.some((x) => x.line === L[t])) {
      const tm = TOTAL_LINE.exec(L[t].text.trim())!;
      totals.push({ table, shares: intOf(tm[1])!, pct: +tm[2], amount: parseNumber(tm[3]).value!, page, line: L[t] });
      table++;
    }
  }
  return { rows, totals };
}

const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function extractAnchor(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const pages = P.pages;
  let h = firstFlat(P, /Board of Directors[^.]{0,80}?meeting held on ([A-Za-z]+ \d{1,2}, \d{4})/i);
  const dateHit = h ?? firstFlat(P, /^Date:\s*([A-Za-z]+ \d{1,2}, \d{4})/im);
  if (dateHit) add(ctx, 'anchor.date', parseDate(dateHit.match[1]), { raw: dateHit.match[0], page: dateHit.page, excerpt: dateHit.excerpt, bbox: lineBox(dateHit.lines), confidence: 0.96, method: 'pattern' });
  h = firstFlat(P, /allocation of ([\d,]+) Equity Shares in aggregate,? to Anchor Investors at the Anchor Investor Allocation Price of ₹\s?([\d,]+(?:\.\d+)?)/i);
  if (h) {
    add(ctx, 'anchor.shares', intOf(h.match[1]), { raw: h.match[1], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: 0.97, method: 'pattern' });
    add(ctx, 'anchor.price', parseNumber(h.match[2]).value, { raw: h.match[2], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: 0.97, method: 'pattern', precision: 0.01 });
  }
  const { rows, totals } = parseAnchorRows(pages);
  const main = rows.filter((r) => r.table === 0);
  const mf = rows.filter((r) => r.table === 1);
  const ins = rows.filter((r) => r.table === 2);
  const t0 = totals.find((t) => t.table === 0);
  if (t0) {
    add(ctx, 'anchor.amount', t0.amount, { raw: t0.line.text, page: t0.page, excerpt: `Anchor allocation — ${t0.line.text}`, bbox: lineBox([t0.line]), confidence: 0.97, method: 'table', precision: 0.01 });
    add(ctx, 'anchor.shares', t0.shares, { raw: t0.line.text, page: t0.page, excerpt: `Anchor allocation — ${t0.line.text}`, bbox: lineBox([t0.line]), confidence: 0.96, method: 'table' });
  }
  if (main.length) {
    const sumShares = main.reduce((s, r) => s + r.shares, 0);
    const sumAmount = main.reduce((s, r) => s + r.amount, 0);
    const checks: string[] = [];
    if (t0) {
      checks.push(sumShares === t0.shares ? `Row shares add up to the total (${t0.shares.toLocaleString('en-IN')})` : `Row shares (${sumShares}) do not add up to the stated total (${t0.shares})`);
      checks.push(Math.abs(sumAmount - t0.amount) < 1 ? 'Row amounts add up to the stated total amount' : `Row amounts (${sumAmount}) differ from the stated total (${t0.amount})`);
    }
    const badAmounts = main.filter((r) => Math.abs(r.shares * r.price - r.amount) > 0.5);
    if (badAmounts.length) checks.push(`${badAmounts.length} rows where shares x price differs from the amount`);
    const mfKeys = new Set(mf.map((r) => `${r.shares}|${key(r.name).slice(0, 12)}`));
    const insKeys = new Set(ins.map((r) => `${r.shares}|${key(r.name).slice(0, 12)}`));
    const category = (r: AnchorRow) => {
      const k = `${r.shares}|${key(r.name).slice(0, 12)}`;
      if (mfKeys.has(k)) return 'Domestic mutual fund';
      if (insKeys.has(k)) return 'Life insurer / pension fund';
      return 'Other (FPI / other QIB)';
    };
    const table: TableValue = {
      columns: ['S. No.', 'Anchor investor', 'Category', 'Shares allocated', '% of anchor portion', 'Price (₹)', 'Amount (₹)'],
      rows: main.map((r) => [r.sno, r.name, category(r), r.shares, r.pct, r.price, r.amount]),
    };
    const ok = t0 ? sumShares === t0.shares : false;
    add(ctx, 'anchor.allocations', table, {
      raw: `${main.length} anchor investors`,
      page: main[0].page,
      excerpt: `${main.length} allocations, ${main[0].name} ${main[0].shares.toLocaleString('en-IN')} ... ${main[main.length - 1].name} ${main[main.length - 1].shares.toLocaleString('en-IN')}`,
      bbox: lineBox(main.filter((r) => r.page === main[0].page).flatMap((r) => r.lines)),
      locator: 'Allocation table (pages ' + Array.from(new Set(main.map((r) => r.page.pageNo))).join(', ') + ')',
      confidence: ok ? 0.96 : 0.75,
      method: 'table',
      notes: checks,
    });
    add(ctx, 'anchor.investorCount', main.length, {
      raw: `${main.length} rows`,
      page: main[main.length - 1].page,
      excerpt: `Allocation table lists ${main.length} anchor investors (S. No. 1 to ${main[main.length - 1].sno ?? main.length})`,
      confidence: ok ? 0.95 : 0.7,
      method: 'derived-in-source',
    });
  }
  h = firstFlat(P, /([\d,]+) Equity Shares \(i\.e\.\s*([\d.]+)% of the total allocation to Anchor Investors\) were allocated to (\d+) domestic Mutual Funds/i);
  if (h) {
    const base = { page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), method: 'pattern' as const };
    add(ctx, 'anchor.mfShares', intOf(h.match[1]), { ...base, raw: h.match[1], confidence: 0.97 });
    add(ctx, 'anchor.mfPct', +h.match[2], { ...base, raw: h.match[2], confidence: 0.97, precision: 0.01 });
    add(ctx, 'anchor.mfCount', +h.match[3], { ...base, raw: h.match[3], confidence: 0.95 });
  }
  h = firstFlat(P, /([\d,]+) Equity Shares \(i\.e\.\s*([\d.]+)% of the total allocation to Anchor Investors\) were allocated to (\d+) Life Insurance/i);
  if (h) {
    const base = { page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), method: 'pattern' as const };
    add(ctx, 'anchor.insuranceShares', intOf(h.match[1]), { ...base, raw: h.match[1], confidence: 0.97 });
    add(ctx, 'anchor.insurancePct', +h.match[2], { ...base, raw: h.match[2], confidence: 0.97, precision: 0.01 });
  }
  // the mutual fund sub-table total corroborates the sentence
  const t1 = totals.find((t) => t.table === 1);
  if (t1) add(ctx, 'anchor.mfShares', t1.shares, { raw: t1.line.text, page: t1.page, excerpt: `Mutual fund schemes — ${t1.line.text}`, bbox: lineBox([t1.line]), confidence: 0.95, method: 'table' });
  if (t1) add(ctx, 'anchor.mfPct', t1.pct, { raw: t1.line.text, page: t1.page, excerpt: `Mutual fund schemes — ${t1.line.text}`, bbox: lineBox([t1.line]), confidence: 0.95, method: 'table', precision: 0.01 });
  // issuer details repeated on the letter
  h = firstFlat(P, /\bCIN:\s*([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})/);
  if (h) add(ctx, 'issuer.cin', h.match[1], { raw: h.match[1], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: 0.95, method: 'pattern' });
  const red = firstFlat(P, /Red Herring Prospectus dated ([A-Za-z]+ \d{1,2}, \d{4})/i);
  if (red) add(ctx, 'issue.rhpDate', parseDate(red.match[1]), { raw: red.match[1], page: red.page, excerpt: red.excerpt, bbox: lineBox(red.lines), confidence: 0.93, method: 'pattern' });
  const amt = t0 ? money(String(t0.amount), 'INR') : null;
  void amt;
}
