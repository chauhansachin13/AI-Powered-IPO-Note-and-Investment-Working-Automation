// A second way to the facts of the issue and to the per-share figures, for the ones the readers of the
// cover, "The Offer" and "Basis for Offer Price" left blank because the page is laid out another way.
//
// It follows three ideas of published work on reading documents of an unknown layout:
//   - look for every value of the field's type, then choose by the words beside and above it
//     (Majumder et al., "Representation Learning for Information Extraction from Form-like Documents",
//     ACL 2020), with fixed rules here in place of a trained model;
//   - what is printed in several places is more likely right (Downey, Etzioni and Soderland, "A
//     Probabilistic Model of Redundancy in Information Extraction", IJCAI 2005);
//   - figures bound by arithmetic confirm each other (Hemmer et al., "Neurosymbolic Information
//     Extraction from Transactional Documents", 2025): a count worked out from two others is used only
//     where the document prints that very count.
// It fills blanks only. Where two values are printed equally often, none is used.

import type { Candidate, Cell, Line, ParsedPage } from '../types';
import { daysBetween, findDates, isoDate, weekdayOf, WEEKDAYS } from '../util/dates';
import { detectScale, parseNumber, SCALE_EXP, shiftDecimal } from '../util/numbers';
import { add, intOf, lineBox, type ExtractContext } from './common';
import { ROW_LOCATOR, yearsOver } from './rowFinder';

interface Found<T> {
  value: T;
  page: ParsedPage;
  lines: Line[];
  raw: string;
  /** decimals printed */
  decimals?: number;
}

/** the dates of a text, those in figures too ("23/09/2026", "23.09.2026": day first, as Indian documents print them) */
function datesIn(text: string): { iso: string; index: number; raw: string }[] {
  const out = findDates(text);
  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})[./-](\d{1,2})[./-](20\d\d)(?![\d./-]*\d)/g)) {
    const iso = isoDate(+m[3], +m[2], +m[1]);
    if (iso) out.push({ iso, index: m.index, raw: m[0] });
  }
  // a date whose printed weekday is another day's was misprinted or misread: it is not used
  const fits = (d: { iso: string; index: number; raw: string }) => {
    const day = /(?:^|[\s,(])((?:MON|TUES|WEDNES|THURS|FRI|SATUR|SUN)DAY)\b/i.exec(d.raw) ?? /\b((?:MON|TUES|WEDNES|THURS|FRI|SATUR|SUN)DAY)\W*$/i.exec(text.slice(0, d.index));
    return !day || WEEKDAYS[weekdayOf(d.iso)] === day[1].toUpperCase();
  };
  return out.filter(fits).sort((a, b) => a.index - b.index);
}

const overlaps = (a: { x0: number; x1: number }, b: { x0: number; x1: number }) => a.x0 < b.x1 && a.x1 > b.x0;
const has = (ctx: ExtractContext, key: string, period?: string) => ctx.out.some((c) => c.fieldKey === key && (period === undefined || c.period === period));
const valueOf = (ctx: ExtractContext, key: string): number | null => {
  const all = new Set(ctx.out.filter((c) => c.fieldKey === key && typeof c.value === 'number').map((c) => c.value as number));
  return all.size === 1 ? [...all][0] : null;
};

/** The value most places print; null where a second one is printed (nearly) as often. */
function mostPrinted<T extends string | number>(found: Found<T>[]): { best: Found<T>; times: number } | null {
  const by = new Map<T, Found<T>[]>();
  for (const f of found) by.set(f.value, [...(by.get(f.value) ?? []), f]);
  const order = [...by.values()].sort((a, b) => b.length - a.length);
  if (!order.length || (order[1] && order[1].length === order[0].length)) return null;
  return { best: order[0][0], times: order[0].length };
}

function put<T extends string | number>(ctx: ExtractContext, key: string, m: { best: Found<T>; times: number }, locator: string, period?: string, note?: string) {
  const { best, times } = m;
  add(ctx, key, best.value, {
    period,
    raw: best.raw,
    page: best.page,
    excerpt: best.lines.map((l) => l.text).join(' ').slice(0, 300),
    bbox: lineBox(best.lines),
    locator,
    confidence: times >= 2 || note ? 0.88 : 0.75,
    method: 'table',
    precision: best.decimals === undefined ? undefined : 10 ** -best.decimals,
    notes: [note ?? (times >= 2 ? `Printed in ${times} places` : 'Found in one place by the words beside it')],
  });
}

// ---- the dates of the programme ----

type DateRole = 'anchor' | 'open' | 'close';
const ROLE: [DateRole, RegExp][] = [
  ['anchor', /\banchor\b.*\b(?:bid|bidding|period|portion|date|open\w*|investors?)\b/i],
  ['close', /\b(?:bid|issue|offer|closing)\b.*\bclos(?:e|es|ed|ing)\b|\bclos(?:es|ing)\s+(?:on|date)\b/i],
  ['open', /\b(?:bid|issue|offer|opening)\b.*\bopen(?:s|ed|ing)?\b|\bopen(?:s|ing)\s+(?:on|date)\b/i],
];
/** the one role the words name; the last one named where a line names several ("... opens on X closes on") */
function roleOf(words: string): DateRole | null {
  const w = words.replace(/\bi\.\s?e\./gi, 'that is').replace(/\s+/g, ' ');
  // "one Working Day prior to the Bid/Offer Opening Date i.e., ...": the day before, not the day named
  if (/\b(?:prior to|before|after|from)\s+(?:the\s+)?(?:bid|issue|offer)\b[^.]*$/i.test(w)) return null;
  if (ROLE[0][1].test(w)) return 'anchor';
  const c = w.search(/\bclos(?:e|es|ed|ing)\b/i);
  const o = w.search(/\bopen(?:s|ed|ing)?\b/i);
  if (c < 0 && o < 0) return null;
  const role: DateRole = c > o ? 'close' : 'open';
  return ROLE.find(([r]) => r === role)![1].test(w) ? role : null;
}

function programmeDates(ctx: ExtractContext) {
  const keys: Record<DateRole, string> = { anchor: 'issue.anchorBidDate', open: 'issue.openDate', close: 'issue.closeDate' };
  const found: Record<DateRole, Found<string>[]> = { anchor: [], open: [], close: [] };
  // put together from a broken cell: looked at only where no whole date is found
  const pieced: Record<DateRole, Found<string>[]> = { anchor: [], open: [], close: [] };
  for (const page of ctx.parsed.pages) {
    page.lines.forEach((line, i) => {
      for (const cell of line.cells) {
        // "Thursday, December" / "3, 2026": a date over two or three lines of a narrow cell
        const broken = /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(cell.text) && !datesIn(cell.text).length;
        // the heading of the next cell may have run into it: "Thursday, December BID/ISSUE"
        const head = cell.text.replace(/^(.*\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b)(?!\s*\d).*$/i, '$1');
        const text = broken ? [{ text: head }, ...page.lines.slice(i + 1, i + 3).flatMap((l) => {
          const below = l.cells.filter((c) => overlaps(c, cell));
          return below.filter((c, _, all) => c === (all.find((x) => /^(?:\d{1,2}\b|[a-z]{3,9}\s+\d{1,2}\b)/i.test(x.text.trim())) ?? all[0]));
        })].map((c) => c.text).join(' ') : cell.text.replace(/,(?=20\d\d\b)/g, ', ');
        for (const d of datesIn(text).slice(0, broken ? 1 : undefined)) {
          const before = text.slice(0, d.index);
          if (/\bdated\W*$/i.test(before)) continue;
          const left = line.cells.filter((c) => c.x1 <= cell.x0 + 1).map((c) => c.text).join(' ');
          // the words just before it, then those left of it, then the heading over it
          const prev = [...before.matchAll(/(?:19|20)\d\d/g)].pop();
          let role = roleOf(prev ? before.slice(prev.index + 4) : before) ?? roleOf(`${line.cells.filter((c) => c.x1 <= cell.x0 + 1).pop()?.text ?? ''} ${before}`) ?? (datesIn(left).length ? null : roleOf(`${left} ${before}`));
          for (let h = i - 1; !role && h >= 0 && h >= i - 3; h--) {
            if (datesIn(page.lines[h].text).length) break;
            const over = page.lines.slice(h, i).flatMap((l) => l.cells.filter((c) => overlaps(c, cell))).map((c) => c.text).join(' ');
            role = roleOf(over);
            // "BID/OFFER CLOSES ON: MONDAY," over "MARCH 8, 2027": the day of the week must be the date's
            const day = /\b((?:mon|tues|wednes|thurs|fri|satur|sun)day)\W*$/i.exec(over)?.[1].toLowerCase();
            if (role && day && day !== new Date(`${d.iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }).toLowerCase()) {
              role = null;
              break;
            }
          }
          // or under it: "THURSDAY, DECEMBER 24, 2026" right above "BID/ OFFER CLOSES ON"
          const under = page.lines[i + 1];
          if (!role && cell.text.length < 60 && under && !datesIn(under.text).length) role = roleOf(under.text.length < 60 ? under.text : '');
          if (role) (broken ? pieced : found)[role].push({ value: d.iso, page, lines: [line], raw: d.raw });
        }
      }
    });
  }
  // the anchor date a later page prints and the cover contradicts: both are shown, for a person to settle
  const later = ctx.out.filter((c) => c.fieldKey === keys.anchor);
  const opens = ctx.out.find((c) => c.fieldKey === keys.open)?.value;
  const dayBefore = (v: string) => typeof opens === 'string' && daysBetween(v, opens) >= 1 && daysBetween(v, opens) <= 4;
  const onCover = mostPrinted([...found.anchor, ...pieced.anchor].filter((f) => f.page.pageNo <= 5 && dayBefore(f.value)));
  if (later.length && onCover && later.every((c) => (c.citation.page ?? 0) > 5 && c.value !== onCover.best.value))
    put(ctx, keys.anchor, onCover, 'Cover page: bid/offer programme', undefined, 'The cover and a later page print two dates: to be confirmed');
  const known = (r: DateRole): string | null => {
    const v = new Set(ctx.out.filter((c) => c.fieldKey === keys[r]).map((c) => String(c.value)));
    return v.size === 1 ? [...v][0] : null;
  };
  for (const role of ['open', 'close', 'anchor'] as DateRole[]) {
    if (has(ctx, keys[role])) continue;
    // the order of the programme: anchor before opening, closing within weeks after it
    const open = known('open');
    const close = known('close');
    const dated = ctx.out.find((c) => c.fieldKey === 'issue.rhpDate')?.value;
    const fits = (v: string) => {
      // in the weeks after the document, not the date of a rule or of an earlier issue
      if (typeof dated === 'string' && (daysBetween(dated, v) < 0 || daysBetween(dated, v) > 60)) return false;
      if (role === 'anchor') return !!open && daysBetween(v, open) >= 1 && daysBetween(v, open) <= 5;
      const other = role === 'open' ? close : open;
      if (!other) return true;
      const gap = role === 'open' ? daysBetween(v, other) : daysBetween(other, v);
      return gap >= 1 && gap <= 20;
    };
    const m = [found, pieced].map((x) => x[role].filter((f) => fits(f.value))).filter((x) => x.length).map(mostPrinted)[0];
    if (m) put(ctx, keys[role], m, 'Date found by the words beside it');
  }
}

/** The date of the document itself, on its first page, whatever the document calls itself. */
function documentDate(ctx: ExtractContext) {
  if (has(ctx, 'issue.rhpDate')) return;
  const page = ctx.parsed.pages.find((p) => p.pageNo === 1);
  for (const line of page?.lines.slice(0, 25) ?? [])
    for (const c of line.cells) {
      // "Dated: December 3, 2025", or the date alone under the name of the document
      const all = datesIn(c.text);
      const alone = all.length === 1 && c.text.trim().replace(/[.,]$/, '') === all[0].raw && page!.lines.slice(0, 6).some((l, i) => page!.lines[i + 1] === line && /\bprospectus\b/i.test(l.text));
      const d = /^\s*Dated?\b/i.test(c.text) || alone ? all[0] : undefined;
      if (d && page) return put(ctx, 'issue.rhpDate', { best: { value: d.iso, page, lines: [line], raw: d.raw }, times: 1 }, 'Cover page');
    }
}

// ---- the share counts ----

const COUNT = String.raw`(\d{1,3}(?:,\d{2,3})+|\d{6,})`;
const UPTO = String.raw`(?:up\s*-?\s*to\s+)?`;
const SHARES = String.raw`\s*[*#^†]*\s*(?:(?:fully\s+paid[- ]up\s+)?equity\s+)?shares\b`;
const SAYS: Record<string, RegExp[]> = {
  'issue.freshIssueShares': [new RegExp(String.raw`\bfresh issue\b(?:\s+(?:of|portion|size|comprising|aggregating))*\s*(?:\(\d\)|[*#^:()-])*\s*(?:of\s+)?${UPTO}${COUNT}${SHARES}`, 'gi')],
  'issue.ofsShares': [new RegExp(String.raw`\b(?:offer for sale|OFS)\b(?:\s+(?:of|portion|size|comprising|aggregating))*\s*(?:\(\d\)|[*#^:()-])*\s*(?:of\s+)?${UPTO}${COUNT}${SHARES}`, 'gi')],
  'issue.totalOfferShares': [new RegExp(String.raw`\b(?:initial public (?:offer(?:ing)?|issue)|public (?:offer(?:ing)?|issue))\s+of\s+${UPTO}${COUNT}${SHARES}`, 'gi')],
  'cap.preIssueShares': [new RegExp(String.raw`\bshares?\s+(?:issued\s+(?:and|,)\s+)?outstanding\s+(?:prior to|before)\s+the\s+(?:proposed\s+)?(?:offer|issue)\b[^\d]{0,30}${COUNT}${SHARES}`, 'gi')],
  'cap.postIssueShares': [new RegExp(String.raw`\bshares?\s+(?:issued\s+(?:and|,)\s+)?outstanding\s+after\s+the\s+(?:proposed\s+)?(?:offer|issue)\b[^\d]{0,30}${COUNT}${SHARES}`, 'gi')],
};

const OF_THE_ISSUE = /^(?:THE (?:OFFER|ISSUE)|DEFINITIONS|SUMMARY|SECTION I|GENERAL INFORMATION|CAPITAL STRUCTURE|TERMS OF)|\b(?:OFFER|ISSUE) (?:STRUCTURE|PROCEDURE)|OFFER DOCUMENT/i;
const COUNT_CELL = new RegExp(String.raw`^${UPTO}${COUNT}${SHARES}`, 'i');

/** Every place a count is printed, with Indian or western grouping. */
function printings(ctx: ExtractContext, n: number): Found<number>[] {
  const out: Found<number>[] = [];
  for (const page of ctx.parsed.pages)
    for (const line of page.lines) {
      if (!line.text.includes(String(n).slice(-3))) continue;
      for (const m of line.text.matchAll(/(?<![\d,.])\d{1,3}(?:,\d{2,3})+(?![\d,]*\d)(?!\.\d)/g)) if (intOf(m[0]) === n) out.push({ value: n, page, lines: [line], raw: m[0] });
    }
  return out;
}

function shareCounts(ctx: ExtractContext) {
  const FRESH = 'issue.freshIssueShares';
  const OFS = 'issue.ofsShares';
  const TOTAL = 'issue.totalOfferShares';
  const PRE = 'cap.preIssueShares';
  const POST = 'cap.postIssueShares';
  // a cover whose whole offer is what the share capital grows by is a fresh issue and nothing else
  const [pre, post, total] = [valueOf(ctx, PRE), valueOf(ctx, POST), valueOf(ctx, TOTAL)];
  if (pre && post && total && post - pre === total && !has(ctx, FRESH) && !ctx.out.some((c) => c.fieldKey === OFS && c.value !== 0)) {
    const p = printings(ctx, total);
    const note = 'The shares after the issue are those before it and the whole offer: all of it is new shares';
    if (p.length) {
      put(ctx, FRESH, { best: p[0], times: p.length }, 'Share count confirmed by arithmetic', undefined, note);
      ctx.out = ctx.out.filter((c) => c.fieldKey !== 'issue.type');
      add(ctx, 'issue.type', 'Fresh issue', { raw: p[0].raw, page: p[0].page, excerpt: p[0].lines[0].text, bbox: lineBox(p[0].lines), locator: 'Share count confirmed by arithmetic', confidence: 0.88, method: 'table', notes: [note] });
      if (!has(ctx, OFS)) add(ctx, OFS, 0, { raw: p[0].raw, page: p[0].page, excerpt: p[0].lines[0].text, bbox: lineBox(p[0].lines), locator: 'Share count confirmed by arithmetic', confidence: 0.88, method: 'derived-in-source', notes: [note] });
    }
  }
  // rows of "The Offer" whose words run on above and below the count beside them
  for (const [key, when] of [[PRE, /\boutstanding\b.{0,30}\b(?:prior to|before|pre)\b/i], [POST, /\boutstanding\b.{0,30}\b(?:after|post)\b/i]] as const) {
    if (has(ctx, key)) continue;
    const found: Found<number>[] = [];
    for (const page of ctx.parsed.pages)
      page.lines.forEach((line, i) => {
        for (const c of line.cells) {
          const m = COUNT_CELL.exec(c.text);
          if (!m || c.x0 < page.width * 0.25) continue;
          const words = page.lines.slice(Math.max(0, i - 1), i + 2).flatMap((l) => l.cells.filter((x) => x.x1 < c.x0 + 2)).map((x) => x.text).join(' ');
          const n = intOf(m[1]);
          // the words on the count's own line name the other count: the ones that fit stand on its neighbour's
          const own = line.cells.filter((x) => x.x1 < c.x0 + 2).map((x) => x.text).join(' ');
          if (/\b(?:prior to|before)\b/i.test(own) ? key === POST : /\bafter\b/i.test(own) && key === PRE) continue;
          if (n && when.test(words)) found.push({ value: n, page, lines: [line], raw: m[1] });
        }
      });
    const m = mostPrinted(found);
    if (m) put(ctx, key, m, 'Share count found by the words beside it');
  }
  for (const [key, res] of Object.entries(SAYS)) {
    if (has(ctx, key)) continue;
    const found: Found<number>[] = [];
    for (const page of ctx.parsed.pages) {
      // elsewhere a "fresh issue of ..." may be one of an earlier year
      if (page.section && !OF_THE_ISSUE.test(page.section)) continue;
      const flat = page.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ');
      for (const re of res)
        for (const m of flat.matchAll(re)) {
          const n = intOf(m[1]);
          const line = page.lines.find((l) => l.text.includes(m[1]));
          if (n && n >= 10000 && line) found.push({ value: n, page, lines: [line], raw: m[1] });
        }
    }
    const m = mostPrinted(found);
    if (m && m.times >= 2) put(ctx, key, m, 'Share count found by the words beside it');
  }
  // the third of three counts bound by a sum, where the document prints it
  const sums: [string, string, string, 1 | -1][] = [
    [TOTAL, FRESH, OFS, 1],
    [OFS, TOTAL, FRESH, -1],
    [FRESH, TOTAL, OFS, -1],
    [POST, PRE, FRESH, 1],
    [FRESH, POST, PRE, -1],
    [PRE, POST, FRESH, -1],
  ];
  for (const [want, a, b, sign] of sums) {
    if (has(ctx, want)) continue;
    const [x, y] = [valueOf(ctx, a), valueOf(ctx, b)];
    if (x === null || y === null || x + sign * y <= 0) continue;
    const p = printings(ctx, x + sign * y);
    if (p.length) put(ctx, want, { best: p[0], times: p.length }, 'Share count confirmed by arithmetic', undefined, `Printed in ${p.length} place${p.length > 1 ? 's' : ''}, and what the other share counts of the issue add up to`);
  }
  // an issue of new shares only, whose new shares are the whole offer, sells no old ones
  const kind = ctx.out.filter((c) => c.fieldKey === 'issue.type');
  const of = ctx.out.find((c) => c.fieldKey === FRESH);
  if (of && kind.length && kind.every((c) => c.value === 'Fresh issue') && !has(ctx, OFS) && valueOf(ctx, FRESH) !== null && valueOf(ctx, FRESH) === valueOf(ctx, TOTAL))
    ctx.out.push({ ...of, fieldKey: OFS, value: 0, confidence: 0.88, method: 'derived-in-source', notes: ['The new shares are the whole offer, and the document calls it a fresh issue'] });
}

// ---- the firms, by the kind of their SEBI registration ----

const FIRM_END = /\b(?:limited|ltd\.?|llp)\W*$/i;
/** The names of the firms whose SEBI registration number starts with the letters given (INM a merchant banker, INR a registrar). */
function firmsByRegistration(ctx: ExtractContext, letters: 'INM' | 'INR'): Found<string>[] {
  const out: Found<string>[] = [];
  const re = new RegExp(String.raw`\b${letters}\s?\d{6,9}\b`);
  for (const page of ctx.parsed.pages) {
    if (page.pageNo > 140) break;
    page.lines.forEach((line, i) => {
      for (const c of line.cells) {
        if (!re.test(c.text)) continue;
        // up the same column to the line that ends as a company's name does
        for (let h = i - 1; h >= 0 && h >= i - 16; h--) {
          const over = page.lines[h].cells.filter((x) => Math.abs(x.x0 - c.x0) < 30 || (overlaps(x, c) && x.x0 <= c.x0 + 5));
          if (over.some((x) => re.test(x.text))) break;
          const n = over.find((x) => FIRM_END.test(x.text.trim()) && x.text.length < 90 && !/[:@]|\d{3}|formerly|erstwhile/i.test(x.text));
          if (!n) continue;
          let text = n.text.trim();
          // a name over two lines: the end alone is no name
          if (/^(?:(?:private|pvt\.?|india|services|\(india\))\s+)*(?:limited|ltd\.?)$/i.test(text)) {
            const up = page.lines[h - 1]?.cells.find((x) => overlaps(x, n));
            if (!up || /[:@\d]/.test(up.text)) break;
            text = `${up.text.trim()} ${text}`;
          }
          out.push({ value: text.replace(/^(?:M\/s\.?|name:?)\s+/i, '').replace(/\s+/g, ' ').replace(/[*#^†,;]+$/, ''), page, lines: [page.lines[h]], raw: text });
          break;
        }
      }
    });
  }
  return out;
}
/** one letter apart or two: the same firm, misspelt once */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 8) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 2;
}
const firmKey = (n: string) => n.toLowerCase().replace(/\b(?:private|pvt|limited|ltd|llp)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
const inCase = (n: string) => (/[a-z]/.test(n) ? n : n.toLowerCase().replace(/(^|[\s(&.-])([a-z])/g, (_, a, b) => a + b.toUpperCase()));

/** A list of managers with a piece of one of its own names in it ("Limited)", "Alpha Private Limited" beside "Alpha Banker Services Private Limited"): the piece is taken out. */
function wholeNames(ctx: ExtractContext) {
  const words = (n: string) => n.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  for (const c of ctx.out) {
    if (c.fieldKey !== 'issue.brlms' || !Array.isArray(c.value) || c.value.length < 2) continue;
    const all = c.value as string[];
    const whole = all.filter((n, i) => firmKey(n).length >= 2 && !all.some((o, j) => j !== i && words(o).length > words(n).length && words(n)[0] === words(o)[0] && words(n).every((w) => words(o).includes(w))));
    if (whole.length && whole.length < all.length) c.value = whole;
  }
}

function firms(ctx: ExtractContext) {
  // a registrar read from the next block of the cover is no lead manager
  const registrar = ctx.out.find((c) => c.fieldKey === 'issue.registrar')?.value;
  for (const c of ctx.out)
    if (c.fieldKey === 'issue.brlms' && Array.isArray(c.value) && c.value.length > 1 && typeof registrar === 'string') {
      const left = (c.value as string[]).filter((n) => firmKey(String(n)) !== firmKey(registrar));
      if (left.length) c.value = left;
    }
  for (const [key, letters] of [['issue.brlms', 'INM'], ['issue.registrar', 'INR']] as const) {
    if (has(ctx, key)) continue;
    const by = new Map<string, Found<string>[]>();
    for (const f of firmsByRegistration(ctx, letters)) {
      const k = [...by.keys()].find((x) => x === firmKey(f.value) || nearly(x, firmKey(f.value))) ?? firmKey(f.value);
      by.set(k, [...(by.get(k) ?? []), f]);
    }
    const list = [...by.values()].sort((a, b) => b.length - a.length);
    if (!list.length) continue;
    const names = list.map((g) => inCase((g.find((f) => /[a-z]/.test(f.value)) ?? g[0]).value));
    const f = list[0][0];
    if (letters === 'INR' && list[1]?.length === list[0].length) continue;
    add(ctx, key, letters === 'INM' ? names : names[0], { raw: f.raw, page: f.page, excerpt: f.lines[0].text, bbox: lineBox(f.lines), locator: 'Firm found by its SEBI registration number', confidence: 0.85, method: 'table', notes: [`Named above a SEBI registration number that starts with ${letters}, which is given to ${letters === 'INM' ? 'merchant bankers' : 'registrars to an issue'}`] });
  }
}

// ---- the peer group's price to earnings ----

const FIGURE = /^\(?-?\d[\d,]*(?:\.\d+)?\)?(?:\s?(?:x|times|%))?[*#^†]*$/i;
const figureOf = (c: Cell): { n: number; raw: string; decimals: number } | null => {
  const raw = c.text.trim().replace(/^(?:₹|Rs\.?)\s*/i, '');
  if (!FIGURE.test(raw) || /^20[0-4]\d$/.test(raw)) return null;
  const n = parseNumber(raw.replace(/\s?(?:x|times)\b|[*#^†]+$/gi, '')).value;
  return n === null ? null : { n, raw, decimals: /\.(\d+)/.exec(raw)?.[1].length ?? 0 };
};

function peerRange(ctx: ExtractContext) {
  const keys = { high: 'val.peerPeHigh', low: 'val.peerPeLow', avg: 'val.peerPeAvg' } as const;
  const names: [keyof typeof keys, RegExp][] = [
    ['high', /^\W*(?:industry\s+|peer(?:\s+group)?\s+)?(?:highest|high)\b/i],
    ['low', /^\W*(?:industry\s+|peer(?:\s+group)?\s+)?(?:lowest|low)\b/i],
    ['avg', /^\W*(?:industry\s+|peer(?:\s+group)?\s+)?(?:average|composite|mean|industry composite)\b/i],
  ];
  if (has(ctx, keys.high) && has(ctx, keys.low)) return;
  for (const page of ctx.parsed.pages) {
    if (/INDUSTRY OVERVIEW|DEFINITIONS/i.test(page.section ?? '')) continue;
    for (let i = 0; i < page.lines.length; i++) {
      const row = (j: number, re: RegExp) => {
        const l = page.lines[j];
        const t = l?.text.replace(/^\s*(?:[a-z]\)|\(?[ivx]+\)|\d\.)\s*/i, '') ?? '';
        const f = l && re.test(t) ? l.cells.map(figureOf).filter((x) => x !== null) : [];
        return f.length === 1 && f[0]!.n > 0 ? { ...f[0]!, line: l } : null;
      };
      const high = row(i, names[0][1]);
      if (!high) continue;
      const near = [1, 2, 3, 4].map((d) => i + d);
      const low = near.map((j) => row(j, names[1][1])).find((x) => x);
      const avg = near.map((j) => row(j, names[2][1])).find((x) => x);
      const above = page.lines.slice(Math.max(0, i - 25), i).map((l) => l.text).join(' ') + (i < 8 ? ` ${ctx.parsed.pages.find((p) => p.pageNo === page.pageNo - 1)?.lines.slice(-15).map((l) => l.text).join(' ') ?? ''}` : '');
      if (!low || low.n > high.n || (avg && (avg.n > high.n || avg.n < low.n)) || !/\bP\s*\/?\s*E\b|price\s*(?:\/|to|-)?\s*earning/i.test(above)) continue;
      for (const [k, x] of [['high', high], ['low', low], ['avg', avg]] as const)
        if (x && !has(ctx, keys[k])) put(ctx, keys[k], { best: { value: x.n, page, lines: [x.line], raw: x.raw, decimals: x.decimals }, times: 1 }, 'Industry price to earnings, found by its rows');
      return;
    }
  }
}

// ---- figures per share and the return on net worth, in tables of one year to a row ----

const YEAR_LABEL = /^(?:(?:for|as|at|on|of|the|and|fy|f\.y\.|fiscal|financial|year|years|ended|ending|period|march|31|31st|,|\.|\s|-)*)(20\d\d)(?:\s*[-–/]\s*(20\d\d|\d\d))?\W*$/i;
function yearOfLabel(text: string): number | null {
  const t = text.replace(/\([^)]*\)/g, ' ').replace(/^\W*(?:\d{1,2}|[a-z])[.)]\s+(?=\D)/i, '').trim();
  if (/\b(?:april|may|june|july|august|september|october|november|december|january|february|months?)\b/i.test(t)) return null;
  const m = YEAR_LABEL.exec(t);
  return m ? Number(m[1]) + (m[2] ? 1 : 0) : null;
}
const BLOCKS: { key: string; is: RegExp; not?: RegExp }[] = [
  { key: 'val.navPerShare', is: /\bnet assets? value\b|\bNAV\b/i },
  { key: 'val.ronw', is: /\breturn on net\s?worth\b|\bRoNW\b/i },
  { key: 'fin.epsBasic', is: /\bearnings?\s+per\s+(?:equity\s+)?share\b|\bEPS\b/i, not: /\bP\s*\/\s*E\b|price\s*(?:\/|to)/i },
];

const OF_FIGURE = /\b(?:net assets? value|NAV|return on net\s?worth|RoNW|(?:basic|diluted|restated|and|&|\/|\s)*(?:earnings?|EPS))\b(?:\s*\([^)]*\))?(?:\s*per\s+(?:equity\s+)?shares?)?|\bper\s+(?:equity\s+)?shares?\b/gi;

function yearRows(ctx: ExtractContext) {
  const years = new Set(ctx.out.flatMap((c) => (c.fieldKey.startsWith('fin.') && /^FY\d{4}$/.test(c.period ?? '') ? [Number(c.period!.slice(2))] : [])));
  const found = new Map<string, Found<number>[]>();
  for (const page of ctx.parsed.pages) {
    if (!/\bnet\s?worth\b|\bNAV\b|net asset value|\bEPS\b|earnings? per/i.test(page.text) || /INDUSTRY OVERVIEW|DEFINITIONS/i.test(page.section ?? '')) continue;
    let block: (typeof BLOCKS)[number] | null = null;
    let own = false;
    let from = 0;
    page.lines.forEach((line, i) => {
      const t = line.text;
      // "NAV as on March 31, 2025": the name of the figure may stand in the label of the year
      const y = yearOfLabel((line.cells[0]?.text ?? '').replace(OF_FIGURE, ' '));
      const figures = line.cells.slice(1).map(figureOf);
      if (y !== null && block && i - from < 16 && years.has(y) && figures.length && figures.every((f) => f !== null)) {
        // the first figure: the one after it is a diluted one, or the weight
        const f = figures[0]!;
        const k = `${block.key}@FY${y}${own ? '/own' : ''}`;
        found.set(k, [...(found.get(k) ?? []), { value: f.n, page, lines: [line], raw: f.raw, decimals: f.decimals }]);
        return;
      }
      if (/\bstandalone\b/i.test(t) && !/\bconsolidated\b/i.test(t)) own = true;
      else if (/\bconsolidated\b/i.test(t)) own = false;
      if (t.length < 130) {
        const b = BLOCKS.find((x) => x.is.test(t) && !x.not?.test(t));
        if (b && !figures.some((f) => f)) {
          if (b !== block) own = /\bstandalone\b/i.test(t);
          block = b;
          from = i;
        } else if (/\bP\s*\/\s*E\b|price\s*(?:\/|to)\s*earning|comparison|key performance/i.test(t)) block = null;
      }
    });
  }
  for (const [k, list] of found) {
    if (k.endsWith('/own') && found.has(k.slice(0, -4))) continue;
    const [key, period] = k.replace('/own', '').split('@');
    const m = mostPrinted(list);
    // a figure found once by the name of its row, elsewhere in the document, gives way to this one or is confirmed by it
    const weak = (c: Candidate) => c.fieldKey === key && c.period === period && c.confidence <= 0.6 && c.citation.locator === ROW_LOCATOR;
    if (m && ctx.out.some(weak)) ctx.out = ctx.out.filter((c) => !weak(c));
    if (has(ctx, key, period)) continue;
    if (m) put(ctx, key, m, 'Row of the year, under the heading of the figure', period);
  }
}

// ---- earnings per share before and after a bonus issue ----

/**
 * The statements may print the earnings per share of earlier years on the shares of that time, and "Basis for
 * Issue Price" on the shares after a later bonus or split. The price is compared with the second. They are used
 * where its three figures, weighted 3, 2 and 1, make the weighted average it prints, and the table gives the
 * statements' own figure for the latest year, or every year's is smaller (a bonus after the last balance sheet).
 * The net asset value per share, where it is larger by that same number of times, follows.
 */
function perShareAfterBonus(ctx: ExtractContext) {
  const num = (s: string) => parseNumber(s).value;
  for (const page of ctx.parsed.pages) {
    if (!/weighted average/i.test(page.text) || !/\bEPS\b|earnings? per/i.test(page.text)) continue;
    let rows: { year: number; line: Line; raw: string[]; figures: number[]; weight: number }[] = [];
    let heading = false;
    for (const line of page.lines) {
      const t = line.text.trim();
      if (/return on net\s?worth|\bRoNW\b|net asset value/i.test(t)) heading = false;
      else if (/\bEPS\b|earnings? per (?:equity )?share/i.test(t)) heading = true;
      if (!heading) {
        rows = [];
        continue;
      }
      // "March 31, 2025 5.53 3 5.53 3": the weight may follow the basic and the diluted figure
      const m = /^(.*?)((?:\s+\(?-?[\d,]+\.\d+\)?){1,2})\s+([123])$/.exec(t.replace(/(\.\d+\)?)\s+([123])\s+(\(?-?[\d,]+\.\d+\)?\s+\2)$/, '$1 $3'));
      const year = m && yearOfLabel(m[1]);
      if (m && year) {
        const raw = m[2].trim().split(/\s+/);
        const figures = raw.map(num).filter((n) => n !== null);
        if (figures.length === raw.length) rows.push({ year, line, raw, figures, weight: Number(m[3]) });
        continue;
      }
      const avg = /^weighted average\b\D*?(\(?-?[\d,]+\.\d+\)?)/i.exec(t);
      if (!avg) continue;
      const three = rows.sort((a, b) => b.year - a.year);
      rows = [];
      if (three.length !== 3 || three.some((r, i) => r.weight !== 3 - i || r.year !== three[0].year - i)) continue;
      const worked = three.reduce((s, r) => s + r.figures[0] * r.weight, 0) / 6;
      if (Math.abs(worked - (num(avg[1]) ?? NaN)) > 0.011) continue;
      for (const [key, at] of [['fin.epsBasic', 0], ['fin.epsDiluted', 1]] as const) {
        const read = (y: number) => ctx.out.filter((c) => c.fieldKey === key && c.period === `FY${y}` && typeof c.value === 'number');
        const value = (r: (typeof three)[number]) => r.figures[at] ?? r.figures[0];
        // a bonus or a split makes the earlier figure smaller, by the same sign
        const before = (c: Candidate, r: (typeof three)[number]) => (c.value as number) / value(r) > 1.05;
        const latest = read(three[0].year);
        const sameLatest = latest.length > 0 && latest.every((c) => c.value === value(three[0]));
        if (!sameLatest && !three.every((r) => value(r) > 0 && read(r.year).some((c) => before(c, r)))) continue;
        if (!sameLatest && key === 'fin.epsBasic') {
          const times = (latest.find((c) => before(c, three[0]))!.value as number) / value(three[0]);
          for (const r of three) {
            const nav = ctx.out.filter((c) => c.fieldKey === 'val.navPerShare' && c.period === `FY${r.year}` && typeof c.value === 'number');
            const gone = nav.filter((c) => nav.some((o) => Math.abs((c.value as number) / (o.value as number) / times - 1) < 0.01));
            ctx.out = ctx.out.filter((c) => !gone.includes(c));
          }
        }
        for (const r of sameLatest ? three.slice(1) : three) {
          const all = read(r.year);
          const old = all.filter((c) => before(c, r));
          if (!old.length || all.some((c) => !before(c, r) && c.value !== value(r))) continue;
          ctx.out = ctx.out.filter((c) => !all.includes(c));
          put(ctx, key, { best: { value: value(r), page, lines: [r.line], raw: r.raw[at] ?? r.raw[0], decimals: 2 }, times: 1 }, 'Earnings per share, basis for the issue price', `FY${r.year}`, `On the shares after a later bonus issue or split, as the price is compared with; the statements print ${old[0].value} on the shares of that time.`);
        }
      }
      return;
    }
  }
}

/** A figure per share of a row marked "(Pre Bonus)" gives way to another one the document prints for the same year. */
function notBeforeBonus(ctx: ExtractContext) {
  const KEYS = new Set(['val.navPerShare', 'fin.epsBasic', 'fin.epsDiluted']);
  const old = (c: Candidate) => KEYS.has(c.fieldKey) && /\bpre[\s-]*(?:bonus|split)\b/i.test(c.citation.excerpt ?? '');
  ctx.out = ctx.out.filter((c) => !old(c) || !ctx.out.some((o) => o.fieldKey === c.fieldKey && o.period === c.period && o.value !== c.value && !old(o)));
}

// ---- what kind of issue ----

/**
 * The kind of issue by what the whole document speaks of: the "Net Proceeds" of new shares, the "Selling
 * Shareholders" of old ones. A document of a kind names them on page after page, one of another kind
 * hardly at all (checked on 68 prospectuses); in between, nothing is said.
 */
function kindOfIssue(ctx: ExtractContext) {
  const count = (re: RegExp) => ctx.parsed.pages.reduce((n, p) => n + (p.text.match(re)?.length ?? 0), 0);
  const say = (n: number, low: number, high: number) => (n >= high ? true : n <= low ? false : null);
  const fresh = say(count(/\bnet\s+proceeds\b/gi), 5, 15);
  const sale = say(count(/\bselling\s+shareholders?\b/gi), 12, 40);
  if (fresh === null || sale === null || (!fresh && !sale)) return;
  const kind = fresh && sale ? 'Fresh issue and offer for sale' : fresh ? 'Fresh issue' : 'Offer for sale';
  if (ctx.out.some((c) => c.fieldKey === 'issue.type' && c.value === kind)) return;
  const of = (re: RegExp) => ctx.parsed.pages.find((p) => p.pageNo > 1 && re.test(p.text));
  const word = fresh ? /\bnet\s+proceeds\b/i : /\bselling\s+shareholders?\b/i;
  const page = of(word);
  const line = page?.lines.find((l) => word.test(l.text));
  if (!page || !line) return;
  ctx.out = ctx.out.filter((c) => c.fieldKey !== 'issue.type');
  add(ctx, 'issue.type', kind, { raw: line.text.slice(0, 80), page, excerpt: line.text, bbox: lineBox([line]), locator: 'Kind of issue, from the whole document', confidence: 0.85, method: 'pattern', notes: [`The document ${fresh ? 'speaks throughout of the net proceeds of new shares' : 'names no net proceeds of new shares'} and ${sale ? 'of selling shareholders' : 'names no selling shareholders'}`] });
}

// ---- the total of the balance sheet, where its line has no name of its own ----

/** The same total closing both sides of one balance sheet, in two years at least: total assets. */
function balanceTotal(ctx: ExtractContext) {
  if (ctx.out.some((c) => c.fieldKey === 'fin.totalAssets' && /^FY/.test(c.period ?? ''))) return;
  const P = ctx.parsed.pages;
  for (const [pi, page] of P.entries()) {
    if (!/\bequity\s+(?:and|&)\s+liabilities\b/i.test(page.text) || !/\bcurrent\s+assets\b/i.test(`${page.text} ${P[pi + 1]?.text ?? ''}`) || /SUBSIDIAR|GROUP COMPAN/i.test(page.section ?? '')) continue;
    const lines = [...page.lines, ...(P[pi + 1]?.lines.slice(0, 40) ?? [])];
    const rows = lines.map((line, at) => {
      const cells = line.cells.filter((c) => figureOf(c) && /[.,]/.test(c.text));
      const label = line.cells.filter((c) => !cells.includes(c)).map((c) => c.text).join(' ');
      return { line, at, cells, v: cells.map((c) => figureOf(c)!.n), bare: /^\W*(?:t\s*o\s*t\s*a\s*l)?\W*$/i.test(label) };
    });
    const totals = rows.filter((r) => r.bare && r.v.length >= 2);
    for (const a of totals) {
      const b = totals.find((x) => x.at > a.at && x.v.length === a.v.length && x.v.filter((n, j) => n === a.v[j] && n > 0).length >= 2 && x.v.every((n, j) => Math.abs(n - a.v[j]) <= 1));
      // between them the heading of the other side, and no line of the sheet larger than the total
      if (!b || !lines.slice(a.at + 1, b.at).some((l) => /\b(?:assets|liabilities)\W*$/i.test(l.text))) continue;
      const years = yearsOver(lines, a.at, a.cells, 80);
      const scale = detectScale(page.text);
      if (!years || !scale) continue;
      const biggest = (j: number) => Math.max(...rows.filter((r) => r.at < b.at && r.v.length === a.v.length).map((r) => r.v[j]));
      const where = b.at < page.lines.length ? page : P[pi + 1];
      years.forEach((y, j) => {
        if (y === null || a.v[j] !== b.v[j] || biggest(j) > a.v[j]) return;
        const f = figureOf(b.cells[j])!;
        add(ctx, 'fin.totalAssets', shiftDecimal(f.n, SCALE_EXP[scale]), { period: `FY${y}`, raw: f.raw, page: where, excerpt: b.line.text, bbox: lineBox([b.line]), locator: 'The total closing both sides of the balance sheet', confidence: 0.9, method: 'table', precision: shiftDecimal(1, SCALE_EXP[scale] - f.decimals), notes: ['The line has no name of its own; the same total closes the equity and liabilities and the assets'] });
      });
      if (has(ctx, 'fin.totalAssets')) return;
    }
  }
}

/** A part of the assets larger than all of them was read in a wrong unit or from another table: it is not used. */
function partsWithinTotal(ctx: ExtractContext) {
  const totals = new Map<string, number>();
  for (const c of ctx.out) if (c.fieldKey === 'fin.totalAssets' && c.period && typeof c.value === 'number') totals.set(c.period, Math.max(totals.get(c.period) ?? 0, c.value));
  const PARTS = new Set(['fin.currentAssets', 'fin.nonCurrentAssets', 'fin.inventories', 'fin.tradeReceivables', 'fin.cash', 'fin.ppe', 'fin.otherBankBalances']);
  ctx.out = ctx.out.filter((c) => !(PARTS.has(c.fieldKey) && c.period && typeof c.value === 'number' && totals.has(c.period) && c.value > totals.get(c.period)! * 1.02));
}

/** Fills what the readers of the offer document left blank. Run after them all. */
export function fillGaps(ctx: ExtractContext): void {
  balanceTotal(ctx);
  partsWithinTotal(ctx);
  kindOfIssue(ctx);
  documentDate(ctx);
  programmeDates(ctx);
  shareCounts(ctx);
  firms(ctx);
  peerRange(ctx);
  yearRows(ctx);
  perShareAfterBonus(ctx);
  notBeforeBonus(ctx);
  wholeNames(ctx);
}
