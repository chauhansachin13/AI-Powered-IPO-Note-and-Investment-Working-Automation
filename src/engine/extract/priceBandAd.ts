// Price band advertisement (scanned newspaper ad, read by OCR).
// OCR commonly misreads the rupee sign as X, T, Z, %, ¥ or a leading "3"/"2", and drops decimal
// points ("40,097 47"). Patterns tolerate those glyphs; every repair is recorded on the candidate
// with lower confidence so a reviewer sees it, and cross-source checks decide the status.

import type { ParsedPage } from '../types';
import { checkWeekdayDate, fmtDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { cleanProse } from '../util/text';
import { add, confidenceForPage, ExtractContext, lineBox, money, searchFlat, TextHit } from './common';

const R = '(?:[₹XTZ%¥]\\s?)?'; // optional (mis-read) rupee glyph
const NUM = '([\\d,]+(?:\\.\\d{1,2})?)';
const DAY = '((?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\\s+[A-Z]+\\s+\\d{1,2},?\\s+\\d{4})';

function ocrConf(h: TextHit, base = 0.85): number {
  return confidenceForPage(h.page, base);
}

/** "40,097 47" -> 40097.47 when a decimal point was lost between groups. */
function repairDecimal(raw: string): { value: number | null; repaired: string | null } {
  const t = raw.trim().replace(/["”'’]+$/, '');
  const m = /^(\d{1,3}(?:,\d{2,3})+|\d+)[ .](\d{2})$/.exec(t);
  if (m && !t.includes('.')) return { value: parseNumber(`${m[1]}.${m[2]}`).value, repaired: `decimal point restored in "${t}"` };
  // "40,09747": the last comma group has five digits, the decimal point was dropped
  const g = /^(\d{1,3}(?:,\d{2,3})*),(\d{3})(\d{2})$/.exec(t);
  if (g) return { value: parseNumber(`${g[1]},${g[2]}.${g[3]}`).value, repaired: `decimal point restored in "${t}"` };
  return { value: parseNumber(t).value, repaired: null };
}

/** A rupee sign read as a leading "3" or "2" turns ₹65 into 365. */
function repairRupeeDigit(raw: string, plausible: (v: number) => boolean): { value: number; repaired: string | null } | null {
  const v = parseNumber(raw).value;
  if (v === null) return null;
  if (plausible(v)) return { value: v, repaired: null };
  if (/^[23]\d/.test(raw)) {
    const v2 = parseNumber(raw.slice(1)).value;
    if (v2 !== null && plausible(v2)) return { value: v2, repaired: `leading "${raw[0]}" read in place of the rupee sign ("${raw}" -> "${raw.slice(1)}")` };
  }
  return { value: v, repaired: null };
}

export function extractPriceBandAd(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const one = (re: RegExp): TextHit | null => searchFlat(P, re, { maxHits: 1 })[0] ?? null;
  const put = (key: string, value: any, h: TextHit, conf: number, extra: Record<string, any> = {}) => {
    if (value === null || value === undefined) return;
    add(ctx, key, value, {
      raw: h.match[0],
      page: h.page,
      excerpt: h.excerpt,
      bbox: lineBox(h.lines),
      confidence: conf,
      method: 'ocr',
      ...extra,
    });
  };

  let h = one(new RegExp(`PRICE BAND[:\\s]+${R}${NUM}\\s*TO\\s*${R}${NUM}\\s*PER EQUITY SHARE`, 'i'));
  let floor: number | null = null;
  let cap: number | null = null;
  if (h) {
    floor = parseNumber(h.match[1]).value;
    put('issue.priceBandLow', floor, h, ocrConf(h), { precision: 0.01 });
    // SEBI ICDR: the cap may not exceed 120% of the floor (and is at least 105% of it).
    const capRaw = h.match[2];
    const r = repairRupeeDigit(capRaw, (v) => (floor ? v >= floor && v <= floor * 1.2 + 1e-9 : true));
    if (r) {
      cap = r.value;
      put('issue.priceBandHigh', cap, h, r.repaired ? 0.55 : ocrConf(h), {
        precision: 0.01,
        notes: r.repaired ? [`OCR repair: ${r.repaired}; a cap above 120% of the floor is not permitted`] : undefined,
      });
    }
  }
  h = one(/FLOOR PRICE IS ([\d.]+) TIMES OF THE FACE VALUE[^.]*?CAP PRICE IS ([\d.]+) TIMES/i);
  if (h && floor && cap) {
    const fvFloor = floor / +h.match[1];
    const fvCap = cap / +h.match[2];
    if (Math.abs(fvFloor - fvCap) < 1e-6) put('issue.faceValue', Number(fvFloor.toFixed(4)), h, ocrConf(h, 0.8), { method: 'derived-in-source', notes: [`Face value implied by floor price ÷ ${h.match[1]} times = cap price ÷ ${h.match[2]} times`] });
  }
  // face value stated directly: take the most common reading
  const fv = searchFlat(P, new RegExp(`FACE VALUE OF\\s*${R}(\\d{1,2})\\s*EACH`, 'i'));
  if (fv.length) {
    const counts = new Map<string, TextHit[]>();
    for (const x of fv) counts.set(x.match[1], [...(counts.get(x.match[1]) ?? []), x]);
    const [best, hits] = [...counts.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    put('issue.faceValue', +best, hits[0], ocrConf(hits[0], 0.8), { notes: [`Read ${hits.length} of ${fv.length} times as ${best}${counts.size > 1 ? `; other readings: ${[...counts.keys()].filter((k) => k !== best).join(', ')}` : ''}`] });
  }
  h = one(/MINIMUM OF (\d{1,5}) EQUITY SHARES/i);
  if (h) put('issue.lotSize', +h.match[1], h, ocrConf(h));
  h = one(/BASED ON DILUTED EPS FOR (?:FISCAL|FY|FINANCIAL YEAR)\s*(\d{4})[^.]*?UPPER END OF THE PRICE BAND IS ([\d.]+)\s*TIMES AND AT THE LOWER END OF THE PRICE BAND IS ([\d.]+)\s*TIMES(?:[^.]*?AVERAGE INDUSTRY PEER GROUP P\/E RATIO OF ([\d.]+))?/i);
  if (h) {
    put('val.peAtCap', +h.match[2], h, ocrConf(h), { precision: 0.01 });
    put('val.peAtFloor', +h.match[3], h, ocrConf(h), { precision: 0.01 });
    if (h.match[4]) put('val.peerPeAvg', +h.match[4], h, ocrConf(h), { precision: 0.01 });
  }
  h = one(/WEIGHTED AVERAGE RETURN ON NET WORTH FOR (?:THE )?LAST THREE (?:FISCAL|FINANCIAL) YEARS IS ([\d.]+)\s*%/i);
  if (h) put('val.ronwWeighted', +h.match[1], h, ocrConf(h), { precision: 0.01 });

  const inMillion = searchFlat(P, /in million/i).length > 0;
  h = one(/Offer for Sale[\s|]+([\d,]{8,})[\s|]+([\d,]+(?:[. ]\d{2}|\d{2}))\W+([\d,]{8,})[\s|]+([\d,]+(?:[. ]\d{2}|\d{2}))/i);
  if (h && inMillion) {
    for (const [key, raw] of [['issue.sizeAtFloor', h.match[2]], ['issue.sizeAtCap', h.match[4]]] as const) {
      const r = repairDecimal(raw);
      if (r.value === null) continue;
      const m = money(String(r.value), 'MILLION')!;
      put(key, m.value, h, r.repaired ? 0.6 : ocrConf(h), { precision: 10000, notes: [r.repaired ? `OCR repair: ${r.repaired}` : 'Offer size stated in ₹ million', 'Stated net of employee discount where applicable'] });
    }
  }
  h = one(/Post-Offer market capitali[sz]ation of the Company[\s|]+([\d,]{8,})\W+([\d,]+(?:[. ]\d{2}|\d{2}))\W+([\d,]{8,})\W+([\d,]+(?:[. ]\d{2}|\d{2}))/i);
  if (h && inMillion) {
    for (const [key, raw] of [['val.mcapAtFloor', h.match[2]], ['val.mcapAtCap', h.match[4]]] as const) {
      const r = repairDecimal(raw);
      if (r.value === null) continue;
      const m = money(String(r.value), 'MILLION')!;
      put(key, m.value, h, r.repaired ? 0.6 : ocrConf(h), { precision: 10000, notes: r.repaired ? [`OCR repair: ${r.repaired}`] : undefined });
    }
    put('cap.postIssueShares', parseNumber(h.match[3]).value, h, ocrConf(h, 0.8));
  }
  h = one(/employee discount of\s*([₹XTZ%¥]?\s?\d+(?:\.\d+)?)\s*per Equity Share/i);
  if (h) {
    const raw = h.match[1].replace(/^[₹XTZ%¥]\s?/, '');
    const r = repairRupeeDigit(raw, (v) => (floor ? v < floor * 0.25 : v < 200));
    if (r) put('issue.employeeDiscount', r.value, h, r.repaired ? 0.55 : ocrConf(h), { notes: r.repaired ? [`OCR repair: ${r.repaired}`] : undefined });
  }
  const dated = (key: string, label: string, re: RegExp) => {
    const d = one(re);
    if (!d) return;
    const chk = checkWeekdayDate(d.match[1]);
    if (chk.iso && chk.consistent !== false) put(key, chk.iso, d, ocrConf(d), { notes: chk.consistent ? ['Weekday matches the date'] : undefined });
    else if (chk.iso && chk.repaired) put(key, chk.iso, d, 0.5, { notes: [`OCR repair: ${chk.repaired}`] });
    else
      ctx.notes.push(
        `${label}: OCR reading "${d.match[1]}" is not a real date on the printed weekday${chk.options.length ? ` (could be ${chk.options.map(fmtDate).join(' or ')})` : ''}; not used.`,
      );
  };
  dated('issue.anchorBidDate', 'Anchor investor bidding date', new RegExp(`ANCHOR INVESTOR BIDDING DATE\\s*:?\\s*${DAY}`, 'i'));
  dated('issue.openDate', 'Bid/offer opening date', new RegExp(`OPENS ON\\s*:?\\s*${DAY}`, 'i'));
  dated('issue.closeDate', 'Bid/offer closing date', new RegExp(`CLOSES ON\\s*:?\\s*${DAY}`, 'i'));
  h = one(/(Our Company is an? [^.]{20,300}\.)/i);
  if (h) put('issuer.business', cleanProse(h.match[1]), h, ocrConf(h, 0.8));
  h = one(/LISTED ON THE (MAIN BOARD|SME PLATFORM|EMERGE)[^.]{0,30}?OF (BSE AND NSE|NSE AND BSE|BSE|NSE)/i);
  if (h) {
    put('issue.board', /main/i.test(h.match[1]) ? 'Mainboard' : 'SME', h, ocrConf(h));
    put('issue.exchanges', h.match[2].toUpperCase().split(/\s+AND\s+/).sort(), h, ocrConf(h));
  }
  h = one(/QIB PORTION:\s*NOT MORE THAN (\d{1,2})%[^|]*?\|\s*NON-INSTITUTIONAL PORTION:\s*NOT LESS THAN (\d{1,2})%[^.]*?RETAIL PORTION:\s*NOT LESS THAN (\d{1,2})%/i);
  if (h) {
    // The three portions of the net offer add up to 100%. A single dropped digit is restored
    // only when the other two readings fix it exactly.
    const parts = [+h.match[1], +h.match[2], +h.match[3]];
    const keys = ['issue.qibPortionPct', 'issue.niiPortionPct', 'issue.retailPortionPct'];
    const total = parts[0] + parts[1] + parts[2];
    let fixIdx = -1;
    let fixVal = 0;
    if (total !== 100) {
      const fixes = parts
        .map((p, i) => ({ i, v: 100 - (total - p) }))
        .filter((x) => x.v > 0 && x.v < 100 && String(x.v).endsWith(String(parts[x.i])) && String(x.v) !== String(parts[x.i]));
      if (fixes.length === 1) {
        fixIdx = fixes[0].i;
        fixVal = fixes[0].v;
      }
    }
    parts.forEach((p, i) => {
      if (i === fixIdx)
        put(keys[i], fixVal, h!, 0.5, { notes: [`OCR repair: read ${p}% but the portions must total 100% (${parts.join(' + ')} = ${total}); restored ${fixVal}%`] });
      else if (total === 100 || fixIdx >= 0) put(keys[i], p, h!, ocrConf(h!));
      else put(keys[i], p, h!, Math.min(0.4, ocrConf(h!)), { notes: [`Portions read as ${parts.join(' + ')} = ${total}%, not 100%`] });
    });
  }
  h = one(/INITIAL PUBLIC OFFER(?:ING)? OF UP TO ([\d,]{8,}) EQUITY SHARES/i);
  if (h) put('issue.totalOfferShares', parseNumber(h.match[1]).value, h, ocrConf(h, 0.8));
  if (!ctx.out.length) ctx.notes.push('No fields recognised on this advertisement (unsupported language or poor scan).');
}

export function adPages(ctx: ExtractContext): ParsedPage[] {
  return ctx.parsed.pages;
}
