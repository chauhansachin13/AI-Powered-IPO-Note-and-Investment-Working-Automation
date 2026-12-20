// The exposure summary as a PowerPoint deck. Two layouts are read: one item per row ("Net worth |
// 9,450"), and items across the top (a "Direct" and an "Aggregate" column, one row per kind of
// exposure). Only what the slide states is taken: a blank cell is no value, a figure without a unit
// is not used, parts are not added up, and the date of the net worth is not the date of the exposures.

import type { WbCell, WbRow, WbSheet, WorkbookData } from '../ingest/workbook';
import { parseDate } from '../util/dates';
import { SCALE_EXP, shiftDecimal, type MoneyScale } from '../util/numbers';
import { add, noteUnread, type ExtractContext } from './common';

const SERIAL = /^(?:s(?:r|l)?\.?\s*(?:no\.?)?|no\.?|#)$/i;
const LIMIT = /\b(?:limit|ceiling|permitted|prescribed|cap|maximum|headroom|available|unutili[sz]ed|balance|margin)\b|%/i;
const VALUE = /\b(?:amount|outstanding|value|actual|utili[sz](?:ed|ation)|used|current|position|exposure|total)\b/i;
const UNIT: [RegExp, MoneyScale][] = [[/\bcr(?:ores?|s?\b\.?)/i, 'CRORE'], [/\bla(?:kh|c)s?\b/i, 'LAKH'], [/\b(?:million|mn)\b/i, 'MILLION']];
const FIGURE = /(\d[\d,]*(?:\.\d+)?)\s*(?:\/-\s*)?(crores?|crs?\b\.?|lakhs?|lacs?|million|mn\b)?/i;
const MONTH = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s.,'’‘`-]+(\d{4})\b/i;

/** the unit a text declares for other figures ("Rs. in crore"), not the one of a figure of its own */
function declaredUnit(text: string): MoneyScale | null {
  const t = text.replace(/\d[\d,.]*\s*(?:\/-\s*)?(?:crores?|crs?\b\.?|lakhs?|lacs?|million|mn)\b/gi, ' ');
  return UNIT.find(([re]) => re.test(t))?.[1] ?? null;
}

/** "Rs. 905 crore", "905.00" under a declared unit, "Nil"; null for a blank, a share or a text */
function money(text: string, unit: MoneyScale | null): { value: number; scale: MoneyScale; precision: number } | null | 'no unit' {
  const t = text.trim();
  if (/^nil$/i.test(t)) return { value: 0, scale: unit ?? 'CRORE', precision: 0 };
  const m = FIGURE.exec(t);
  if (!m || /%/.test(t)) return null;
  if (t.replace(m[0], '').replace(/Rs\.?|₹|INR|Rupees|[\s().:]/gi, '')) return null;
  const scale = (m[2] && UNIT.find(([re]) => re.test(m[2]))?.[1]) || unit;
  if (!scale) return 'no unit';
  const n = m[1].replace(/,/g, '');
  return { value: shiftDecimal(Number(n), SCALE_EXP[scale]), scale, precision: shiftDecimal(Math.pow(10, -(n.split('.')[1]?.length ?? 0)), SCALE_EXP[scale]) };
}

/** Blocks of a slide: rows with no empty row between them. */
function blocksOf(sheet: WbSheet): WbRow[][] {
  const out: WbRow[][] = [];
  for (const row of sheet.rows) {
    const last = out[out.length - 1];
    if (last && row.r === last[last.length - 1].r + 1) last.push(row);
    else out.push([row]);
  }
  return out;
}

/** The slide without the serial number columns of its tables, so a row starts with its label. */
export function withoutSerials(sheet: WbSheet): WbSheet {
  const rows = blocksOf(sheet).flatMap((b) => {
    const first = b[0].cells[0];
    return b[0].cells.length > 1 && first.c === 1 && SERIAL.test(first.text) ? b.map((r) => ({ ...r, cells: r.cells.filter((c) => c.c !== 1) })).filter((r) => r.cells.length) : b;
  });
  return { ...sheet, rows };
}

export function extractExposureSlides(ctx: ExtractContext, wb: WorkbookData, labels: [RegExp, string][]): void {
  const put = (key: string, sheet: WbSheet, c: WbCell, label: string, text: string, unit: MoneyScale | null) => {
    const m = money(text, unit);
    if (m === null) return;
    if (m === 'no unit') return noteUnread(ctx, [key], `${sheet.name} gives "${label}" as ${text} without a unit (crore or lakh): not used. Enter the amount with its source`);
    add(ctx, key, m.value, { raw: `${label}: ${text}`, page: null, excerpt: `${sheet.name}: ${label} | ${text} (Rs. ${m.scale.toLowerCase()})`, locator: `'${sheet.name}'!${c.addr}`, confidence: 0.95, method: 'spreadsheet', precision: m.precision });
  };
  const dates = new Map<string, { sheet: WbSheet; c: WbCell; month: boolean }>();
  for (const raw of wb.sheets) {
    const sheet = withoutSerials(raw);
    const blocks = blocksOf(sheet);
    const isTable = (b: WbRow[]) => b.length > 1 && b.some((r) => r.cells.length > 1);
    const prose = blocks.filter((b) => !isTable(b)).flat().flatMap((r) => r.cells);
    const unit = prose.map((c) => declaredUnit(c.text)).find(Boolean) ?? null;
    for (const c of prose) {
      // "Net worth as on 31 March 2026: Rs. 7,300 crore": a date beside a figure is that figure's own,
      // not the date of the exposures on the slide
      const figs = [...c.text.matchAll(/(?:(?:Rs\.?|₹|INR)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:crores?|crs?\b\.?|lakhs?|lacs?|million|mn\b)/gi)].map((m) => m[0]);
      if (/net\s*-?\s*worth/i.test(c.text)) {
        if (figs.length === 1) put('exp.netWorth', sheet, c, c.text.slice(0, c.text.indexOf(figs[0])).replace(/[\s:–-]+$/, '').replace(/^[\s–-]+/, ''), figs[0], null);
        continue;
      }
      if (figs.length) {
        if (/\bexposures?\b|\bCME\b/i.test(c.text)) noteUnread(ctx, ['exp.directCme', 'exp.aggregateCme'], `${sheet.name} states an exposure in a line of text ("${c.text.slice(0, 120)}"): not used, as a person has to say which exposure it is and of what date`);
        continue;
      }
      const iso = /\bas\s+(?:on|at|of)\b|\bposition\b|\bexposures?\b/i.test(c.text) ? parseDate(c.text) : null;
      const mm = iso ? null : MONTH.exec(c.text);
      if (iso && !dates.has(iso)) dates.set(iso, { sheet, c, month: false });
      else if (mm) {
        const k = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(mm[1].toLowerCase()) / 3;
        const end = new Date(Date.UTC(+mm[2], k + 1, 0)).toISOString().slice(0, 10);
        if (!dates.has(end)) dates.set(end, { sheet, c, month: true });
      }
    }
    for (const b of blocks.filter(isTable)) {
      const head = b[0];
      const tableUnit = head.cells.map((c) => declaredUnit(c.text)).find(Boolean) ?? unit;
      const body = b.slice(1);
      const labelCol = Math.min(...head.cells.map((c) => c.c));
      const labelOf = (r: WbRow) => r.cells.find((c) => c.c === labelCol)?.text ?? '';
      const direct = head.cells.filter((c) => c.c !== labelCol && /\bdirect\b/i.test(c.text) && !LIMIT.test(c.text));
      const total = head.cells.filter((c) => c.c !== labelCol && /\b(?:aggregate|overall)\b/i.test(c.text) && !LIMIT.test(c.text));
      if (direct.length === 1 && total.length === 1) {
        const open = body.filter((r) => !LIMIT.test(labelOf(r)));
        const sum = open.filter((r) => /\btotal\b/i.test(labelOf(r)));
        const row = sum.length === 1 ? sum[0] : !sum.length && open.length === 1 ? open[0] : null;
        for (const [key, col] of [['exp.directCme', direct[0]], ['exp.aggregateCme', total[0]]] as const) {
          const c = row?.cells.find((x) => x.c === col.c);
          if (c) put(key, sheet, c, `${labelOf(row!)}, ${col.text}`, c.text, declaredUnit(col.text) ?? tableUnit);
          else noteUnread(ctx, [key], row ? `${sheet.name}: the cell of "${labelOf(row)}" under "${col.text}" is blank. Enter the amount with its source` : `${sheet.name} gives parts of the exposure under "${col.text}" and no total: not added up. Enter the total with its source`);
        }
        continue;
      }
      const others = head.cells.filter((c) => c.c !== labelCol);
      const named = others.filter((c) => !LIMIT.test(c.text) && (VALUE.test(c.text) || declaredUnit(c.text)));
      const col = named.length === 1 ? named[0] : !named.length && others.length === 1 && !LIMIT.test(others[0].text) ? others[0] : null;
      for (const r of body) {
        const key = labels.find(([re]) => re.test(labelOf(r)))?.[1] ?? (/^net\s*worth/i.test(labelOf(r)) ? 'exp.netWorth' : null);
        if (!key) continue;
        const c = col && r.cells.find((x) => x.c === col.c);
        if (c) put(key, sheet, c, labelOf(r), c.text, declaredUnit(col.text) ?? tableUnit);
        else noteUnread(ctx, [key], `${sheet.name}: "${labelOf(r)}" ${col ? 'has a blank cell' : 'has more than one figure, and the slide does not say which is the current one'}. Enter the amount with its source`);
      }
    }
  }
  // a full date wins over a month; two different dates are both kept, and a person picks
  const full = [...dates].filter(([, d]) => !d.month);
  for (const [iso, d] of full.length ? full : [...dates])
    add(ctx, 'exp.asOf', iso, { raw: d.c.text, page: null, excerpt: `${d.sheet.name}: ${d.c.text}`, locator: `'${d.sheet.name}'!${d.c.addr}`, confidence: d.month ? 0.7 : 0.95, method: 'spreadsheet', notes: d.month ? ['Only the month is stated: its last day is assumed. A person confirms the date'] : undefined });
  const used = full.length ? full : [...dates];
  if (used.length === 1) ctx.doc.versionDate = used[0][0];
  const pictures = (wb as { pictures?: number }).pictures ?? 0;
  if (pictures) ctx.notes.push(`The deck has ${pictures} picture${pictures > 1 ? 's' : ''}; figures inside a picture are not read.`);
}
