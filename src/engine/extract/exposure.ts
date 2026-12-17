// Exposure summary workbook (Treasury Mid Office): bank net worth, capital market exposure,
// IPO investments in the year, and the IPO book by industry, business group and issuer.
// Values carry a cell reference ("'CME Summary'!B7") as their citation.

import type { TableValue } from '../types';
import { parseDate } from '../util/dates';
import { detectScale, MoneyScale, SCALE_EXP, shiftDecimal } from '../util/numbers';
import { add, ExtractContext } from './common';
import { extractExposureSlides, withoutSerials } from './exposureSlides';
import type { WbCell, WbRow, WbSheet, WorkbookData } from '../ingest/workbook';

const LABELS: [RegExp, string][] = [
  [/^net worth/i, 'exp.netWorth'],
  [/^(?:tier\s*(?:i|1)\s+capital|(?:total\s+)?capital\s+funds?|eligible\s+capital\s+base)\b/i, 'exp.capitalBase'],
  [/^(?:total\s+)?exposure\s+to\s+the\s+issuer(?:'s)?\s+group\b/i, 'exp.borrowerGroupTotal'],
  [/^(?:total\s+)?exposure\s+to\s+the\s+issuer\b/i, 'exp.borrowerTotal'],
  [/^direct capital market exposure/i, 'exp.directCme'],
  [/^aggregate capital market exposure/i, 'exp.aggregateCme'],
  [/^ipo investments made in (?:fy|the financial year)|year to date/i, 'exp.ipoYtd'],
  [/^ipo investments outstanding|ipo book outstanding/i, 'exp.ipoOutstanding'],
];

function loc(sheet: WbSheet, cell: WbCell): string {
  return `'${sheet.name}'!${cell.addr}`;
}

function num(cell: WbCell | undefined): number | null {
  if (!cell) return null;
  if (typeof cell.v === 'number') return cell.v;
  const n = Number(String(cell.v).replace(/[,₹\s]|Rs\.?/g, ''));
  return Number.isFinite(n) ? n : null;
}

function decimalsFor(cell: WbCell): number {
  const f = cell.numFmt ?? '';
  const m = /0\.(0+)/.exec(f);
  if (m) return m[1].length;
  const s = String(cell.v);
  return s.includes('.') ? s.split('.')[1].length : 0;
}

function scaleOf(text: string): MoneyScale | null {
  return detectScale(text) ?? (/crore/i.test(text) ? 'CRORE' : /lakh/i.test(text) ? 'LAKH' : /million/i.test(text) ? 'MILLION' : null);
}

function readTable(sheet: WbSheet, headerIdx: number, firstCol: RegExp): { header: WbRow; rows: WbRow[] } | null {
  const header = sheet.rows[headerIdx];
  if (!header || !firstCol.test(header.cells[0]?.text ?? '')) return null;
  const rows: WbRow[] = [];
  for (let i = headerIdx + 1; i < sheet.rows.length; i++) {
    const r = sheet.rows[i];
    if (r.r !== (rows.length ? rows[rows.length - 1].r : header.r) + 1) break; // blank line ends the table
    if (r.cells.length < 2) break;
    rows.push(r);
  }
  return { header, rows };
}

export function extractExposure(ctx: ExtractContext): void {
  const wb = ctx.parsed.structured as WorkbookData | undefined;
  if (!wb || wb.kind !== 'workbook') {
    ctx.notes.push('Exposure summary is not a readable workbook.');
    return;
  }
  if (wb.slides) {
    extractExposureSlides(ctx, wb, LABELS);
    for (const s of wb.sheets) readBooks(ctx, withoutSerials(s));
    return;
  }
  let asOfDone = false;
  for (const sheet of wb.sheets) {
    // as-on date
    for (const row of sheet.rows) {
      if (asOfDone) break;
      const lab = row.cells[0]?.text ?? '';
      if (/^as on|^as at|^position as on/i.test(lab) && row.cells[1]) {
        const iso = parseDate(row.cells[1].text) ?? (/^\d{4}-\d{2}-\d{2}$/.test(row.cells[1].text) ? row.cells[1].text : null);
        if (iso) {
          add(ctx, 'exp.asOf', iso, { raw: `${lab} ${row.cells[1].text}`, page: null, excerpt: `${sheet.name}: ${lab} ${row.cells[1].text}`, locator: loc(sheet, row.cells[1]), confidence: 0.99, method: 'spreadsheet' });
          ctx.doc.versionDate = iso;
          asOfDone = true;
        }
      }
    }
    // labelled amounts under a header that declares the scale
    let scale: MoneyScale | null = null;
    let amountCol = 2;
    for (let i = 0; i < sheet.rows.length; i++) {
      const row = sheet.rows[i];
      const hdr = row.cells.find((c) => /amount|outstanding|value/i.test(c.text) && scaleOf(c.text));
      if (hdr) {
        scale = scaleOf(hdr.text);
        amountCol = hdr.c;
        continue;
      }
      const lab = row.cells[0]?.text ?? '';
      const hit = LABELS.find(([re]) => re.test(lab));
      if (!hit || !scale) continue;
      const cell = row.cells.find((c) => c.c === amountCol);
      const v = num(cell);
      if (v === null || !cell) continue;
      const basis = row.cells.find((c) => c.c > amountCol)?.text;
      add(ctx, hit[1], shiftDecimal(v, SCALE_EXP[scale]), {
        raw: `${lab}: ${cell.text}`,
        page: null,
        excerpt: `${lab} | ${cell.text} (Rs. ${scale.toLowerCase()})${basis ? ` | ${basis}` : ''}`,
        locator: loc(sheet, cell),
        confidence: 0.99,
        method: 'spreadsheet',
        precision: shiftDecimal(Math.pow(10, -decimalsFor(cell)), SCALE_EXP[scale]),
        notes: basis ? [`Basis: ${basis}`] : undefined,
      });
    }
    readBooks(ctx, sheet);
  }
  const all = wb.sheets.flatMap((s) => s.rows.flatMap((r) => r.cells.map((c) => c.text))).join(' ');
  if (/synthetic sample/i.test(all)) ctx.notes.push('Workbook is marked as a synthetic sample.');
}

/** The books by industry, business group and issuer. */
function readBooks(ctx: ExtractContext, sheet: WbSheet): void {
  for (let i = 0; i < sheet.rows.length; i++) {
    for (const [re, key, label] of [
      [/^industry$/i, 'exp.industryBook', 'Industry'],
      [/^business group$|^group$/i, 'exp.groupBook', 'Business group'],
      [/^issuer$|^company$/i, 'exp.issuerBook', 'Issuer'],
    ] as const) {
      const t = readTable(sheet, i, re);
      if (!t || !t.rows.length) continue;
      const amtCell = t.header.cells.find((c) => scaleOf(c.text));
      const sc = amtCell ? scaleOf(amtCell.text)! : 'CRORE';
      const sharesCell = t.header.cells.find((c) => /shares/i.test(c.text));
      const countCell = t.header.cells.find((c) => /holdings|count/i.test(c.text));
      const table: TableValue = {
        columns: [label, 'Outstanding (INR)', key === 'exp.issuerBook' ? 'Shares held' : 'Holdings', 'Cell'],
        rows: t.rows.map((r) => {
          const amt = amtCell ? num(r.cells.find((c) => c.c === amtCell.c)) : null;
          const other = sharesCell ? num(r.cells.find((c) => c.c === sharesCell.c)) : countCell ? num(r.cells.find((c) => c.c === countCell.c)) : null;
          const ac = amtCell ? r.cells.find((c) => c.c === amtCell.c) : undefined;
          return [r.cells[0].text, amt === null ? null : shiftDecimal(amt, SCALE_EXP[sc]), other, ac ? loc(sheet, ac) : loc(sheet, r.cells[0])];
        }),
      };
      add(ctx, key, table, {
        raw: `${t.rows.length} rows`,
        page: null,
        excerpt: `${sheet.name}: ${t.header.cells.map((c) => c.text).join(' | ')} (${t.rows.length} rows)`,
        locator: `'${sheet.name}'!A${t.header.r}:${String.fromCharCode(64 + Math.max(...t.header.cells.map((c) => c.c)))}${t.rows[t.rows.length - 1].r}`,
        confidence: 0.99,
        method: 'spreadsheet',
      });
    }
  }
}

/** Find a row of a book table by name, with spelling normalised (defense/defence, &/and). */
export function bookLookup(table: TableValue | null | undefined, name: string | null | undefined): { row: (string | number | null)[]; index: number } | null {
  if (!table || !name) return null;
  const n = normName(name);
  const idx = table.rows.findIndex((r) => normName(String(r[0] ?? '')) === n);
  return idx >= 0 ? { row: table.rows[idx], index: idx } : null;
}

export function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/defense/g, 'defence')
    .replace(/&/g, ' and ')
    .replace(/\b(limited|ltd|private|pvt)\b\.?/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
