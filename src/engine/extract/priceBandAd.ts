// Price band advertisement (scanned newspaper ad, read by OCR).
// OCR commonly misreads the rupee sign as X, T, Z, %, ¥ or a leading "3"/"2", and drops decimal
// points ("40,097 47"). Patterns tolerate those glyphs; every repair is recorded on the candidate
// with lower confidence so a reviewer sees it, and cross-source checks decide the status.

import type { Doubt, ParsedPage } from '../types';
import { checkWeekdayDate, fmtDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { BAND_MULTIPLES, repairBandByMultiples, repairPriceBand } from '../util/priceBand';
import { cleanProse } from '../util/text';
import { add, confidenceForPage, doubt, ExtractContext, isSelfDescription, lineBox, mergeDoubts, money, noteUnread, searchFlat, TextHit } from './common';

const R = '(?:[₹XTZ%¥]\\s?)?'; // optional (mis-read) rupee glyph
const DAY = '((?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\\s+[A-Z]+\\s+\\d{1,2},?\\s+\\d{4})';
// the same with the weekday after the date ("OCTOBER 29, 2026, THURSDAY")
const DAY_AFTER = '([A-Z]+\\s+\\d{1,2},?\\s+\\d{4},?\\s+(?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY))';

function ocrConf(h: TextHit, base = 0.85): number {
  return confidenceForPage(h.page, base);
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

/** "1,42,08,357°", "7.570.977": a share count, with OCR's dots and trailing marks tolerated. */
// a scan may also read a space after a group separator ("6,23,50, 956"), or a space for the last
// separator ("63,417 200" for "63,417,200"; not before the decimal part of an amount: "1,00,000 250.00")
const SHARES = String.raw`(\d{1,3}(?:[.,] ?\d{2,3}){0,3}(?:[.,] ?| )\d{3})(?![\d,.]\d)[°"”'’*]*`;
/**
 * "3,550.03", "42.430.26", "44 381.77", "1,22,510.69", "1,15,779:33", "1.15.779.33": an amount
 * with two decimals; Indian 2-digit lakh/crore grouping and OCR-misread separators (including ":"
 * as decimal point on grouped amounts) are tolerated without allowing 2-digit space groups to swallow
 * adjacent columns.
 */
const AMOUNT_CORE = String.raw`\d{1,3}(?:[,. ]\d{3})*[. ]\d{2}|\d{1,3}(?:,\d{2,3})*[. ]\d{2}|\d{1,3}(?:,\d{2,3})+:\d{2}|\d{1,2}(?:[,.]\d{2})+[,.]\d{3}\.\d{2}|\d{1,3}(?:,\d{2,3})*,\d{5}|\d{4,}\.\d{2}`;
const AMOUNT = String.raw`(${AMOUNT_CORE})(?![\d,]|\.\d)`;
/** As AMOUNT, or digits alone ("192000" for "1,920.00"), for rows whose share counts are read and amounts are not. */
const AMOUNT_LOOSE = String.raw`(${AMOUNT_CORE}|\d{5,})(?![\d,]|\.\d)`;

function sharesOf(raw: string): { value: number; repaired: string | null } {
  const clean = raw.replace(/[°"”'’*]+$/, '');
  const repaired = clean.includes('.') ? `group separators read as dots in "${clean}"` : / /.test(clean) ? `space read inside "${clean}"` : null;
  return { value: parseInt(clean.replace(/[.,\s]/g, ''), 10), repaired };
}

function amountOf(raw: string): { value: number; repaired: string | null } {
  // "40,09747": the decimal point was dropped and the last group has five digits
  const glued = /^(.*),(\d{3})(\d{2})$/.exec(raw.trim());
  if (glued) return { value: parseFloat(`${glued[1].replace(/,/g, '')}${glued[2]}.${glued[3]}`), repaired: `decimal point restored in "${raw.trim()}"` };
  const m = /^(.*)[.: ](\d{2})$/.exec(raw.trim())!;
  const intPart = m[1].replace(/[,. ]/g, '');
  const standard = /^\d{1,3}(?:,\d{2,3})*\.\d{2}$/.test(raw.trim()) || /^\d+\.\d{2}$/.test(raw.trim());
  const colon = /:(\d{2})$/.test(raw.trim());
  return {
    value: parseFloat(`${intPart}.${m[2]}`),
    repaired: standard ? null : colon ? `decimal separator ":" restored in "${raw.trim()}"` : `separators restored in "${raw.trim()}"`,
  };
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

  // OCR may read a space after the decimal point ("TO 2700. 00 PER EQUITY SHARE")
  const BAND_NUM = '([\\d,]+(?:\\.\\s?\\d{1,2})?)';
  let h = one(new RegExp(`PRICE BAND[:\\s]+${R}${BAND_NUM}\\s*TO\\s*${R}${BAND_NUM}\\s*PER EQUITY SHARE`, 'i'));
  let floor: number | null = null;
  let cap: number | null = null;
  const multiples = one(BAND_MULTIPLES);
  if (h) {
    const [floorRaw, capRaw] = [h.match[1], h.match[2]].map((s) => s.replace(/\s+/g, ''));
    // SEBI ICDR: the cap may not exceed 120% of the floor. A reading outside that is an OCR error.
    let band = repairPriceBand(floorRaw, capRaw);
    let signRepair: string | null = null;
    // "3181 TO 3191" for "₹181 TO ₹191": a band can be legal with the rupee sign read as a leading
    // digit. The floor and cap as multiples of the face value, printed in the same advertisement,
    // settle it: the band is repaired only if dropping that digit makes both multiples agree.
    if (band && multiples) {
      const repaired = repairBandByMultiples(floorRaw, capRaw, band, +multiples.match[1], +multiples.match[2]);
      if (repaired) {
        band = { ...repaired, notes: [] };
        signRepair = `OCR repair: the rupee sign read as a digit in "${floorRaw}" and "${capRaw}"; without it the floor and cap are ${multiples.match[1]} and ${multiples.match[2]} times the face value, as the advertisement states`;
      }
    }
    if (!band) {
      noteUnread(ctx, ['issue.priceBandLow', 'issue.priceBandHigh'], `Price band read as "${floorRaw}" to "${capRaw}", which is not a legal band (the cap must be between the floor and 120% of it); not used.`);
    } else {
      floor = band.floor;
      cap = band.cap;
      // the floor and cap as multiples of the face value must give the same face value
      const confirmed = !!multiples && Math.abs(floor / +multiples.match[1] - cap / +multiples.match[2]) < 1e-6;
      const notes = band.notes.map((n) => `OCR repair: ${n}; a band with the cap below the floor or above 120% of it is not permitted`);
      if (notes.length && confirmed) notes.push(`Consistent with the floor and cap prices of ${multiples!.match[1]} and ${multiples!.match[2]} times the face value`);
      if (signRepair) notes.push(signRepair);
      const conf = notes.length ? (confirmed ? 0.7 : 0.55) : ocrConf(h);
      const floorRepaired = !!signRepair || band.notes.some((n) => n.includes(`"${floorRaw}"`));
      const capRepaired = !!signRepair || band.notes.some((n) => n.includes(`"${capRaw}"`));
      put('issue.priceBandLow', floor, h, floorRepaired ? conf : ocrConf(h), { precision: 0.01, notes: floorRepaired ? notes : undefined });
      put('issue.priceBandHigh', cap, h, capRepaired ? conf : ocrConf(h), { precision: 0.01, notes: capRepaired ? notes : undefined });
    }
  }
  h = multiples;
  if (h && floor && cap) {
    const fvFloor = floor / +h.match[1];
    const fvCap = cap / +h.match[2];
    if (Math.abs(fvFloor - fvCap) < 1e-6) put('issue.faceValue', Number(fvFloor.toFixed(4)), h, ocrConf(h, 0.8), { method: 'derived-in-source', notes: [`Face value implied by floor price ÷ ${h.match[1]} times = cap price ÷ ${h.match[2]} times`] });
  }
  // face value stated directly: take the most common reading
  const fv = searchFlat(P, new RegExp(`FACE VALUE OF\\s*${R}(\\d{1,3})\\s*EACH`, 'i'));
  if (fv.length) {
    // face values of listed equity shares are ₹1, 2, 5 or 10; "310" / "35" is a rupee sign read as a digit
    const FACE = new Set(['1', '2', '5', '10']);
    const reading = (raw: string) => (FACE.has(raw) ? raw : /^[237]/.test(raw) && FACE.has(raw.slice(1)) ? raw.slice(1) : raw);
    const counts = new Map<string, TextHit[]>();
    for (const x of fv) counts.set(reading(x.match[1]), [...(counts.get(reading(x.match[1])) ?? []), x]);
    const [best, hits] = [...counts.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    put('issue.faceValue', +best, hits[0], ocrConf(hits[0], 0.8), { notes: [`Read ${hits.length} of ${fv.length} times as ${best}${counts.size > 1 ? `; other readings: ${[...counts.keys()].filter((k) => k !== best).join(', ')}` : ''}`] });
  }
  // "A MINIMUM OF 1600 EQUITY SHARES AND IN MULTIPLES OF 800 EQUITY SHARES THEREAFTER": an SME
  // minimum bid is two lots, so the lot is the multiple
  h = one(/MINIMUM OF (\d{1,5}) EQUITY SHARES(?:[^.]{0,40}?IN MULTIPLES OF (\d{1,5}) EQUITY SHARES)?/i);
  if (h) {
    const min = +h.match[1];
    const mult = h.match[2] ? +h.match[2] : null;
    if (mult && mult !== min && min % mult === 0) put('issue.lotSize', mult, h, ocrConf(h), { notes: [`Minimum bid ${min} shares (${min / mult} lots of ${mult})`] });
    else put('issue.lotSize', min, h, ocrConf(h));
  }
  // "... based on diluted EPS for Fiscal 2026 at the lower end of the price band (i.e. floor price) is
  // 23.42 times and at the upper end ... is 24.59 times as compared to the average industry peer
  // group P/E ratio of 20.07 times" (the two ends in either order; "is as high as 34.85 times");
  // "... based on basic and diluted EPS for FY 2026 at the floor price (₹175) is 17.16 times and at
  // the cap price (₹180) is 17.65 times" ("for the financial year ended March 31, 2026"). Never the
  // price as a multiple of the face value.
  h = one(/BASED ON (?:THE )?(?:BASIC (?:AND|&) )?DILUTED (?:EPS|EARNINGS PER SHARE)(?:,? AS RESTATED,?)? FOR (?:THE )?(?:FISCAL|FY|FINANCIAL YEAR(?: ENDED)?)(?: [A-Za-z]+ \d{1,2},?)?\s*\d{4}.{0,420}/i);
  if (h) {
    // Keep only this sentence so a following "WEIGHTED AVERAGE EPS ... IS X TIMES" sentence cannot contaminate it.
    const sent = h.match[0].split(/(?<=\bTIMES(?:\s+AT\s+THE\s+(?:CAP|FLOOR)\s+PRICE)?)\s*\.|\bWEIGHTED AVERAGE\b/i)[0];
    const end = (which: 'UPPER' | 'LOWER') =>
      new RegExp(
        `(?:${which} END OF THE PRICE BAND|${which === 'UPPER' ? 'CAP' : 'FLOOR'} PRICE)(?:\\s*\\([^)]{0,30}\\))?\\s*IS\\s*(?:AS HIGH AS\\s*)?(\\d+(?:\\.\\d{1,2})?)\\s*TIMES(?!\\s*(?:OF\\s+)?THE\\s+FACE\\s+VALUE)`,
        'i',
      ).exec(sent);
    // "... IS 12.47 TIMES AT THE FLOOR PRICE AND 13.09 TIMES AT THE CAP PRICE": each figure before
    // its end of the band, the two read as one pair, and never "X AND Y TIMES AT THE FLOOR PRICE AND
    // THE CAP PRICE, RESPECTIVELY"
    const pair = /RESPECTIVELY/i.test(sent)
      ? null
      : /(\d+(?:\.\d{1,2})?)\s*TIMES\s*AT\s*THE\s*(FLOOR|CAP)\s*PRICE\s*,?\s*AND\s*(?:AT\s*THE\s*)?(\d+(?:\.\d{1,2})?)\s*TIMES\s*AT\s*THE\s*(FLOOR|CAP)\s*PRICE/i.exec(sent);
    const before = (which: 'FLOOR' | 'CAP'): RegExpExecArray | null => {
      if (!pair || pair[2].toUpperCase() === pair[4].toUpperCase()) return null;
      const raw = pair[2].toUpperCase() === which ? pair[1] : pair[3];
      return Object.assign([raw, raw], { index: pair.index, input: pair.input }) as unknown as RegExpExecArray;
    };
    const upper = end('UPPER') ?? before('CAP');
    const lower = end('LOWER') ?? before('FLOOR');
    const avg = /AVERAGE INDUSTRY PEER GROUP P\/E RATIO OF\s*(\d+(?:\.\d{1,2})?)/i.exec(sent);
    if (upper) put('val.peAtCap', +upper[1], h, ocrConf(h), { precision: 0.01 });
    if (lower) put('val.peAtFloor', +lower[1], h, ocrConf(h), { precision: 0.01 });
    if (avg && (upper || lower)) put('val.peerPeAvg', +avg[1], h, ocrConf(h), { precision: 0.01 });
  }
  h = one(/WEIGHTED AVERAGE RETURN ON NET WORTH FOR (?:THE )?LAST THREE (?:(?:FISCAL|FINANCIAL) YEARS|FISCALS(?:\s*\d{4},?\s*\d{4},?\s*(?:AND\s*)?\d{4})?) IS ([\d.]+)\s*%/i);
  if (h) put('val.ronwWeighted', +h.match[1], h, ocrConf(h), { precision: 0.01 });

  offerTable(ctx, one, put, cap, floor);
  h = one(/employee discount of\s*([₹XTZ%¥]?\s?\d+(?:\.\d+)?)\s*per Equity Share/i);
  if (h) {
    const raw = h.match[1].replace(/^[₹XTZ%¥]\s?/, '');
    const r = repairRupeeDigit(raw, (v) => (floor ? v < floor * 0.25 : v < 200));
    if (r) put('issue.employeeDiscount', r.value, h, r.repaired ? 0.55 : ocrConf(h), { notes: r.repaired ? [`OCR repair: ${r.repaired}`] : undefined });
  }
  const dated = (key: string, label: string, re: RegExp) => {
    const d = one(re);
    if (!d) return;
    const said = d.match[1] ?? d.match[2];
    const chk = checkWeekdayDate(said.replace(/^(.*?),?\s+(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)$/i, '$2, $1'));
    if (chk.iso && chk.consistent !== false) put(key, chk.iso, d, ocrConf(d), { notes: chk.consistent ? ['Weekday matches the date'] : undefined });
    else if (chk.iso && chk.repaired) put(key, chk.iso, d, 0.5, { notes: [`OCR repair: ${chk.repaired}`] });
    else
      noteUnread(
        ctx,
        [key],
        `${label}: OCR reading "${said}" is not a real date on the printed weekday${chk.options.length ? ` (could be ${chk.options.map(fmtDate).join(' or ')})` : ''}; not used.`,
      );
  };
  const DATE_SEP = String.raw`[*#^†"”'’]*\s*[:\-–—]?\s*`;
  dated('issue.anchorBidDate', 'Anchor investor bidding date', new RegExp(`ANCHOR (?:INVESTOR )?(?:BIDDING DATE|PORTION (?:ISSUE |OFFER )?OPENS\\/CLOSES ON)${DATE_SEP}(?:${DAY}|${DAY_AFTER})`, 'i'));
  dated('issue.openDate', 'Bid/offer opening date', new RegExp(`OPENS ON${DATE_SEP}${DAY}`, 'i'));
  dated('issue.closeDate', 'Bid/offer closing date', new RegExp(`CLOSES ON${DATE_SEP}${DAY}`, 'i'));
  h = searchFlat(P, /(Our Company is an? [^.]{20,300}\.)/gi).find(isSelfDescription) ?? null;
  if (h) put('issuer.business', cleanProse(h.match[1]), h, ocrConf(h, 0.8));
  // OCR may cut the first such sentence short ("LISTED ON THE MAIN BOARD OF BE"); a later one names the exchanges
  const listed = searchFlat(P, /LISTED ON THE (MAIN BOARDS?|SME PLATFORM|EMERGE)[^.]{0,30}?OF ((?:[^.]|\.(?=\S)){0,160})/i, { maxHits: 5 });
  const exchangesIn = (t: string) => [/\bBSE\b|BOMBAY STOCK EXCHANGE/i.test(t) ? 'BSE' : null, /\bNSE\b|NATIONAL STOCK EXCHANGE/i.test(t) ? 'NSE' : null].filter((x): x is string => !!x);
  h = listed.find((x) => exchangesIn(x.match[2]).length) ?? listed[0] ?? null;
  if (h) {
    put('issue.board', /main/i.test(h.match[1]) ? 'Mainboard' : 'SME', h, ocrConf(h));
    const ex = exchangesIn(h.match[2]);
    if (ex.length) put('issue.exchanges', ex, h, ocrConf(h));
  }
  h = one(/QIB PORTION:\s*NOT MORE THAN (\d{1,2})%[^|]*?\|\s*NON-INSTITUTIONAL PORTION:\s*NOT LESS THAN (\d{1,2})%[^.]*?RETAIL PORTION:\s*NOT LESS THAN (\d{1,2})%/i);
  let portionParts: [number, number, number] | null = h ? [+h.match[1], +h.match[2], +h.match[3]] : null;
  if (!h) {
    // SME Chapter IX / line-separated wording: "QIB PORTION NOT MORE THAN 50.00% OF THE NET ISSUE"
    // with "INDIVIDUAL INVESTOR PORTION" (or "RETAIL") and "NON-INSTITUTIONAL PORTION" in either order.
    const hA = one(/QIB PORTION:?\s*NOT MORE THAN (\d{1,2}(?:\.\d{1,2})?)%\s*OF THE NET (?:ISSUE|OFFER)\s+(?:RETAIL|INDIVIDUAL(?: INVESTOR)?) PORTION:?\s*NOT LESS THAN (\d{1,2}(?:\.\d{1,2})?)%\s*OF THE NET (?:ISSUE|OFFER)\s+NON[- ]INSTITUTIONAL PORTION:?\s*NOT LESS THAN (\d{1,2}(?:\.\d{1,2})?)%/i);
    const hB = hA ? null : one(/QIB PORTION:?\s*NOT MORE THAN (\d{1,2}(?:\.\d{1,2})?)%\s*OF THE NET (?:ISSUE|OFFER)\s+NON[- ]INSTITUTIONAL PORTION:?\s*NOT LESS THAN (\d{1,2}(?:\.\d{1,2})?)%\s*OF THE NET (?:ISSUE|OFFER)\s+(?:RETAIL|INDIVIDUAL(?: INVESTOR)?) PORTION:?\s*NOT LESS THAN (\d{1,2}(?:\.\d{1,2})?)%/i);
    if (hA) {
      h = hA;
      portionParts = [+hA.match[1], +hA.match[3], +hA.match[2]];
    } else if (hB) {
      h = hB;
      portionParts = [+hB.match[1], +hB.match[2], +hB.match[3]];
    }
  }
  if (h && portionParts) {
    // The three portions of the net offer add up to 100%. A single dropped digit is restored
    // only when the other two readings fix it exactly.
    const parts = portionParts;
    const keys = ['issue.qibPortionPct', 'issue.niiPortionPct', 'issue.retailPortionPct'];
    const total = parts[0] + parts[1] + parts[2];
    let fixIdx = -1;
    let fixVal = 0;
    if (Math.abs(total - 100) > 0.01) {
      const fixes = parts
        .map((p, i) => ({ i, v: Math.round((100 - (total - p)) * 100) / 100 }))
        .filter((x) => Number.isInteger(parts[x.i]) && x.v > 0 && x.v < 100 && String(x.v).endsWith(String(parts[x.i])) && String(x.v) !== String(parts[x.i]));
      if (fixes.length === 1) {
        fixIdx = fixes[0].i;
        fixVal = fixes[0].v;
      }
    }
    const exact100 = Math.abs(total - 100) <= 0.01;
    parts.forEach((p, i) => {
      if (i === fixIdx)
        put(keys[i], fixVal, h!, 0.5, { notes: [`OCR repair: read ${p}% but the portions must total 100% (${parts.join(' + ')} = ${total}); restored ${fixVal}%`] });
      else if (exact100 || fixIdx >= 0) put(keys[i], p, h!, ocrConf(h!));
      else put(keys[i], p, h!, Math.min(0.4, ocrConf(h!)), { notes: [`Portions read as ${parts.join(' + ')} = ${total}%, not 100%`] });
    });
  }
  h = one(/INITIAL PUBLIC OFFER(?:ING)? OF UP TO ([\d,]{8,}) EQUITY SHARES/i);
  if (h) put('issue.totalOfferShares', parseNumber(h.match[1]).value, h, ocrConf(h, 0.8));
  if (!ctx.out.length) ctx.notes.push('No fields recognised on this advertisement (unsupported language or poor scan).');
}

type One = (re: RegExp) => TextHit | null;

/**
 * A part of the offer named in an advertisement's text: "FRESH ISSUE OF UP TO 2,610,000 EQUITY",
 * "FRESH ISSUE OF UP TO [●] EQUITY" (the count set by the price), or "FRESH ISSUE OF ... AGGREGATING".
 */
function partNamed(part: string): RegExp {
  return new RegExp(`${part}\\s+OF\\s+(?:UP\\s+T[O0]\\s+)?(?:\\d[\\d,]*|\\[[^\\]\\d]{0,3}\\])\\s+EQUITY|${part}\\s+OF\\s[^.]{0,60}?AGGREGATING`, 'i');
}

/**
 * Whether the advertisement names a part of the offer before the given table row (on an earlier
 * page, or above the row on its page). A match with "no", "not", "nil" or "without" in the 20
 * characters before it says there is no such part, and does not count.
 */
function namedAbove(ctx: ExtractContext, re: RegExp, before: TextHit | null): boolean {
  if (!before) return false;
  return searchFlat(ctx.parsed, re, { maxHits: 50 }).some((h) => {
    const above = h.page.pageNo < before.page.pageNo || (h.page.pageNo === before.page.pageNo && h.match.index < before.match.index);
    const lead = h.match.input.slice(Math.max(0, h.match.index - 20), h.match.index);
    return above && !/\b(?:no|not|nil|without)\b/i.test(lead);
  });
}
type Put = (key: string, value: any, h: TextHit, conf: number, extra?: Record<string, any>) => void;

const SCALE_WORD = /in\s+(lakhs?|crores?|million|billion)\b/i;

/**
 * The scale word printed in the offer table's heading: the lines from the one naming "Particulars",
 * "No. of Equity Shares" or "Amount" down to the first row of the table. Any character, or none, may
 * stand before "in" ("Amount (2 in Lakhs)", its rupee sign misread). Null when the heading names none.
 */
function headingScale(rows: (TextHit | null)[]): 'LAKH' | 'CRORE' | 'MILLION' | 'BILLION' | null {
  const read = rows.filter((h): h is TextHit => !!h && h.lines.length > 0);
  if (!read.length) return null;
  const first = read.reduce((a, b) => (b.page.pageNo < a.page.pageNo || (b.page.pageNo === a.page.pageNo && b.match.index < a.match.index) ? b : a));
  const lines = first.page.lines;
  const at = lines.indexOf(first.lines[0]);
  if (at < 0) return null;
  for (let i = at - 1; i >= Math.max(0, at - 10); i--) {
    if (!/Particulars|No\.?\s*of\s*Equity\s*Shares|Amount/i.test(lines[i].text)) continue;
    const m = SCALE_WORD.exec(lines.slice(i, at).map((l) => l.text).join(' '));
    if (!m) return null;
    const w = m[1].toLowerCase();
    return w.startsWith('lakh') ? 'LAKH' : w.startsWith('crore') ? 'CRORE' : w === 'million' ? 'MILLION' : 'BILLION';
  }
  return null;
}

/**
 * The table "Fresh Issue / Offer for Sale / Total Offer Size / Post-Offer market capitalisation",
 * each as shares and amount at the floor price and at the cap price. The offer size comes from the
 * total row (or the only part there is); share counts that depend on the price are given at the
 * cap price, with the floor figure in a note.
 */
function offerTable(ctx: ExtractContext, one: One, put: Put, cap: number | null, floor: number | null) {
  // "(₹ in Lakhs)", "(Rs. in Lakhs)": any one character may stand for the rupee sign, which OCR
  // misreads ("(2 in Lakhs)")
  const scaleHit = one(/(?:Amount|Size)\s*\(\s*(?:(?:Rs\.?|\S)\s*)?(?:in\s+)?(million|crore|lakh)/i) ?? one(/\(\s*(?:(?:Rs\.?|\S)\s*)?in\s+(million|crore|lakh)s?\s*[)}]/i);
  const scale = (scaleHit ? scaleHit.match[1].toUpperCase() : one(/in million/i) ? 'MILLION' : null) as 'MILLION' | 'CRORE' | 'LAKH' | null;
  if (!scale) return;
  const scaleDiv = scale === 'CRORE' ? 1e7 : scale === 'MILLION' ? 1e6 : 1e5;
  const verifiedAmount = (raw: string, sharesRaw: string | null, price: number | null): { value: number; repaired: string | null } | null => {
    const clean = raw.trim();
    if (/^\d{5,}$/.test(clean)) {
      // OCR dropped the separators of an amount ("123456" for "1,234.56"): taken only where its
      // digits are exactly the shares at that price times the price, in the table's scale, to the
      // paise; any other digits leave the amount unread
      const s = sharesRaw ? sharesOf(sharesRaw).value : null;
      if (!s || !price) return null;
      const exp = Math.round((s * price * 100) / scaleDiv);
      if (exp === +clean) return { value: exp / 100, repaired: `"${clean}" read as ${(exp / 100).toFixed(2)}: its digits are the ${s.toLocaleString('en-IN')} shares at ₹${price} each` };
      return null;
    }
    return amountOf(raw);
  };
  const row = (label: string, withShares = true, amount = AMOUNT) =>
    one(new RegExp(`${label}(?:\\s*\\([^)]{0,20}\\))?[\\s|:]+${withShares ? `${SHARES}\\W+` : ''}${amount}\\W+${withShares ? `${SHARES}\\W+` : ''}${amount}`, 'i'));
  const total = row('Total (?:Offer|Issue) Size') ?? row('Total (?:Offer|Issue) Size', true, AMOUNT_LOOSE);
  // the parts of the offer give their share counts; their amounts are not read, so an amount whose
  // separators did not read does not lose the row (the offer size comes from the total row)
  const part = (label: string) => row(label) ?? (total ? row(label, true, AMOUNT_LOOSE) : null);
  const fresh = part('Fresh Issue');
  const ofs = part('Offer for Sale');
  const atPrice = cap ? ` (₹${cap})` : '';
  const atFloor = floor ? ` (₹${floor})` : '';
  // the scale the amounts are converted with against the scale the table's own heading prints
  const MCAP = 'Post\\s?[- ]?\\s?(?:Offer|Issue) market cap(?:itali[sz]ation)?(?: of (?:(?:the|our) )?Company)?';
  const mcap = row(MCAP) ?? row(MCAP, false);
  const headed = headingScale([fresh, ofs, total, mcap]);
  const scaleDoubt = headed && headed !== scale ? [doubt('scale-vs-heading', `The amount was converted as ₹ ${scale.toLowerCase()}, but the table heading says ${headed.toLowerCase()}`)] : undefined;
  // a part row is the whole offer only when the advertisement names no other part: a fresh issue
  // whose row was not read is still part of the offer. It is named by a count, by a placeholder
  // ("a fresh issue of up to [●] equity shares") or by an amount, above the table ("there is no
  // fresh issue of ..." does not name one).
  const freshNamed = !!one(/FRESH\s+ISSUE\s+OF\s+UP\s+T[O0]\s+\d[\d,]*/i) || namedAbove(ctx, partNamed('FRESH\\s+ISSUE'), ofs);
  const ofsNamed = !!one(/OFFER\s+FOR\s+SALE\s+OF\s+UP\s+T[O0]\s+\d[\d,]*/i) || namedAbove(ctx, partNamed('OFFER\\s+FOR\\s+SALE'), fresh);
  const ofsWhole = !total && !!ofs && !fresh && !freshNamed;
  const freshWhole = !total && !!fresh && !ofs && !ofsNamed;
  const sizeFrom = total ?? (ofsWhole ? ofs : freshWhole ? fresh : null);
  if (!total && ofs && !fresh && freshNamed)
    noteUnread(ctx, ['issue.sizeAtFloor', 'issue.sizeAtCap', 'issue.totalOfferShares'], `Offer table: only the offer for sale row could be read, and the advertisement also names a fresh issue (page ${ofs.page.pageNo}), so that row is part of the offer, not its size.`);
  if (!total && fresh && !ofs && ofsNamed)
    noteUnread(ctx, ['issue.sizeAtFloor', 'issue.sizeAtCap'], `Offer table: only the fresh issue row could be read, and the advertisement also names an offer for sale (page ${fresh.page.pageNo}), so that row is part of the offer, not its size.`);
  // a part used as the whole offer while the table prints a total line whose figures did not read:
  // an offer for sale alone prints the same figures twice, so this is a doubt, not a refusal
  const partAsTotal =
    sizeFrom && sizeFrom !== total && sizeFrom.page.lines.some((l) => /^\s*Total\s+(?:Offer|Issue)\b/i.test(l.text))
      ? [doubt('part-as-total', `It was read from the ${sizeFrom === ofs ? 'Offer for Sale' : 'Fresh Issue'} row, because the advertisement prints a Total Offer Size row whose figures could not be read and names no ${sizeFrom === ofs ? 'fresh issue' : 'offer for sale'}`)]
      : undefined;
  if (sizeFrom) {
    const which = sizeFrom === total ? 'total offer size' : sizeFrom === ofs ? 'offer for sale (the whole offer)' : 'fresh issue (the whole offer)';
    for (const [key, raw, shRaw, px] of [
      ['issue.sizeAtFloor', sizeFrom.match[2], sizeFrom.match[1], floor],
      ['issue.sizeAtCap', sizeFrom.match[4], sizeFrom.match[3], cap],
    ] as const) {
      const a = verifiedAmount(raw, shRaw, px);
      if (!a) continue;
      const m = money(String(a.value), scale)!;
      put(key, m.value, sizeFrom, a.repaired ? 0.6 : confidenceForPage(sizeFrom.page, 0.85), {
        precision: m.precision,
        doubts: mergeDoubts(partAsTotal, scaleDoubt),
        notes: [
          a.repaired ? `OCR repair: ${a.repaired}` : `Offer size stated in ₹ ${scale.toLowerCase()}`,
          `From the ${which} row`,
          'Stated net of employee discount where applicable',
        ],
      });
    }
  } else if (fresh && ofs) {
    noteUnread(ctx, ['issue.sizeAtFloor', 'issue.sizeAtCap'], 'Offer table: fresh issue and offer for sale rows read but no total row; the offer size was not added up from them.');
  }
  const capShares = (h: TextHit | null, key: string, what: string, doubts?: Doubt[]) => {
    if (!h) return;
    const c = sharesOf(h.match[3]);
    const f = sharesOf(h.match[1]);
    const varies = c.value !== f.value;
    put(key, c.value, h, c.repaired ? 0.6 : confidenceForPage(h.page, 0.8), {
      doubts,
      // the count at the floor price, for the checks made at that price
      ...(varies && !f.repaired ? { atFloor: f.value } : {}),
      notes: [
        ...(varies ? [`${what} at the cap price${atPrice}; ${f.value.toLocaleString('en-IN')} at the floor price${atFloor}. The final number depends on the offer price.`] : []),
        ...(c.repaired ? [`OCR repair: ${c.repaired}`] : []),
      ],
    });
  };
  capShares(fresh, 'issue.freshIssueShares', 'Fresh issue shares');
  // an offer made of one part only: that part's shares are the shares offered
  capShares(total ?? (ofsWhole ? ofs : freshWhole ? fresh : null), 'issue.totalOfferShares', 'Shares offered', total ? undefined : partAsTotal);
  if (ofs) {
    // An offer for sale of a stated number of shares does not change with the price. Where the row
    // gives one count at the floor price and another at the cap price while the advertisement
    // itself names "an offer for sale of up to N equity shares", the row is stated net of another
    // portion (an employee reservation taken out of both parts in proportion): the count is the
    // one the sentence names, and the row's figures go in a note.
    const stated = one(/OFFER\s+FOR\s+SALE\s+OF\s+UP\s+T[O0]\s+(\d{1,3}(?:,\d{2,3})+)\s+EQUITY\s+SHARES/i);
    const atFloorPrice = sharesOf(ofs.match[1]).value;
    const atCapPrice = sharesOf(ofs.match[3]).value;
    const count = stated ? parseNumber(stated.match[1]).value : null;
    if (stated && count && atFloorPrice !== atCapPrice && count >= Math.max(atFloorPrice, atCapPrice)) {
      put('issue.ofsShares', count, stated, confidenceForPage(stated.page, 0.8), {
        notes: [
          `Offer for sale as named in the advertisement's opening paragraph. Its offer table gives ${atFloorPrice.toLocaleString('en-IN')} shares at the floor price${atFloor} and ${atCapPrice.toLocaleString('en-IN')} at the cap price${atPrice}: a count that changes with the price is stated net of another portion of the offer, so it is not used.`,
        ],
      });
    } else capShares(ofs, 'issue.ofsShares', 'Offer for sale shares');
  }
  // the employee reservation on a row of its own ("Employee Reservation* 3,52,941 30.00 3,33,333 30.00"):
  // its share count changes with the price, as the fresh issue's does
  capShares(row('Employee Reservation(?: Portion)?[*#^]*'), 'issue.employeeReservationShares', 'Employee reservation shares');
  // "Post-Offer market capitalisation of the Company", "Post Offer Market Capitalisation of our Company",
  // "Post-Issue Market Capitalization of the Company", or the short label "Post Offer Market Cap" (read above)
  if (mcap) {
    const withShares = mcap.match.length > 3 && mcap.match[3] !== undefined && mcap.match[4] !== undefined;
    const floorRaw = withShares ? mcap.match[2] : mcap.match[1];
    const capRaw = withShares ? mcap.match[4] : mcap.match[2];
    const parsedFloor = amountOf(floorRaw);
    const parsedCap = amountOf(capRaw);
    // SEBI ICDR caps the price band at 120% of floor: a market-cap row where one end is >2.5x the
    // other is a truncated OCR fragment (e.g. "45.67" for "123,445.67").
    const ratioBad =
      parsedFloor.value > 0 &&
      parsedCap.value > 0 &&
      Math.max(parsedFloor.value, parsedCap.value) / Math.min(parsedFloor.value, parsedCap.value) > 2.5;
    if (ratioBad) {
      noteUnread(
        ctx,
        ['val.mcapAtFloor', 'val.mcapAtCap'],
        `Market capitalisation row read as "${floorRaw}" and "${capRaw}" (${Math.max(parsedFloor.value, parsedCap.value) / Math.min(parsedFloor.value, parsedCap.value) >= 10 ? Math.round(Math.max(parsedFloor.value, parsedCap.value) / Math.min(parsedFloor.value, parsedCap.value)) : (Math.max(parsedFloor.value, parsedCap.value) / Math.min(parsedFloor.value, parsedCap.value)).toFixed(1)}x apart), likely a truncated OCR figure; not used.`,
      );
    } else {
      for (const [key, a, shRaw, px] of [
        ['val.mcapAtFloor', parsedFloor, withShares ? mcap.match[1] : null, floor],
        ['val.mcapAtCap', parsedCap, withShares ? mcap.match[3] : null, cap],
      ] as const) {
        // Causal-audit guard: when OCR punctuation was repaired (e.g. ":" decimal or dot grouping),
        // require tight agreement (0.1%) with shares x price. When un-repaired, keep valid amounts
        // whose adjacent share-count column was truncated (e.g. "34.567" for "1,34,56,789").
        if (a.repaired && shRaw && px) {
          const s = sharesOf(shRaw).value;
          const exp = (s * px) / scaleDiv;
          if (exp > 0 && Math.abs(a.value - exp) > Math.max(0.5, 0.001 * exp)) continue;
        }
        const m = money(String(a.value), scale)!;
        put(key, m.value, mcap, a.repaired ? 0.6 : confidenceForPage(mcap.page, 0.85), {
          precision: m.precision,
          doubts: scaleDoubt,
          notes: a.repaired ? [`OCR repair: ${a.repaired}${shRaw && px ? ' (verified against shares x price)' : ''}`] : undefined,
        });
      }
      if (withShares) capShares(mcap, 'cap.postIssueShares', 'Post-offer shares');
    }
  }
}

export function adPages(ctx: ExtractContext): ParsedPage[] {
  return ctx.parsed.pages;
}
