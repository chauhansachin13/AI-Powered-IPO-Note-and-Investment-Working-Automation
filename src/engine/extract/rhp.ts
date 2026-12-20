// Red herring prospectus extractor. Works on the parsed text layer; every candidate carries the
// physical page, printed page, section and the excerpt it was read from. Figures the RHP leaves
// blank ([●]) are never filled in here: they come from later filings (price band ad, anchor letter).

import type { Candidate, Line, ParsedDocument, ParsedPage, TableValue } from '../types';
import { checkWeekdayDate, parseDate } from '../util/dates';
import { cleanProse, splitSentences, titleCase } from '../util/text';
import { MoneyScale, parseNumber, scalesNamed } from '../util/numbers';
import { periodFromHeader } from '../catalog/periods';
import {
  add,
  confidenceForPage,
  ExtractContext,
  first,
  firstFlat,
  isSelfDescription,
  intOf,
  isWholeGroupedNumber,
  lineBox,
  money,
  noteAbsent,
  noteUnread,
  pagesIn,
  pagesOfOptionalChapter,
  search,
  searchFlat,
  TextHit,
} from './common';
import { BlockPart, PeerTable, readPeerTable } from './peers';
import { readProceedsTable } from './proceeds';
import { extractManagement } from './management';
import { nameKey, readCostTables, readCoverSellers, sameCost } from './sellers';
import { extractAccountingRatios, extractCapitalisation, extractKpiTable, extractPlainEbitda, extractStatementRows, readStatementTables } from './statements';
import { readSummaryTables } from './summaryTables';
import { industryWords } from '../resolve/industry';
import { litigationSummary } from './litigation';
import { signals } from './signals';
import { fillGaps } from './gapFinder';
import { fillFromRows } from './rowFinder';
import { isContingentHeading, readContingentTable } from './contingent';

/** A chapter to read, by the wordings of its title, with its usual name for the reader's report when it is not found. */
const sec = (re: RegExp, name: string) => ({ section: re, sectionName: name });
// The chapters the readers go to. Issuers word the titles differently (offer or issue, singular or
// plural, "Our Business" or "Business Overview"), so each pattern takes the wordings in use.
export const CH = {
  definitions: sec(/DEFINITIONS(?: AND ABBREVIATIONS?)?/i, 'Definitions and Abbreviations'),
  riskFactors: sec(/RISK FACTORS?\b/i, 'Risk Factors'),
  theOffer: sec(/^THE (?:OFFER|ISSUE)$/i, 'The Offer'),
  summaryFinancial: sec(/SUMMARY (?:OF )?(?:THE |OUR )?(?:RESTATED )?(?:CONSOLIDATED |STANDALONE )?FINANCIAL (?:INFORMATION|STATEMENTS?)/i, 'Summary of Financial Information'),
  contingent: sec(/CONTINGENT LIABILIT(?:Y|IES)/i, 'Summary of Contingent Liabilities'),
  capitalStructure: sec(/CAPITAL STRUCTURE/i, 'Capital Structure'),
  // not in every prospectus: read where the chapter map has it, and never searched for (pagesOfOptionalChapter)
  offerSummary: sec(/SUMMARY OF THE (?:OFFER|ISSUE) DOCUMENT|(?:OFFER|ISSUE) DOCUMENT SUMMARY/i, 'Summary of the Offer Document'),
  capitalOrSummary: sec(/CAPITAL STRUCTURE|SUMMARY OF THE (?:OFFER|ISSUE) DOCUMENT|(?:OFFER|ISSUE) DOCUMENT SUMMARY/i, 'Capital Structure or Summary of the Offer Document'),
  objects: sec(/OBJECTS? OF THE (?:OFFER|ISSUE)/i, 'Objects of the Offer'),
  basisForPrice: sec(/BASIS (?:FOR|OF) (?:THE )?(?:OFFER|ISSUE) PRICE/i, 'Basis for Offer Price'),
  business: sec(/^(?:OUR BUSINESS|BUSINESS OVERVIEW)$/i, 'Our Business'),
  // not the summary chapter, where its title names the restated statements ("Summary of Restated
  // Financial Information"), and not the title of one statement ("Restated Statement of Cash Flows":
  // the chapter is the "statements", or the "financial statement" or "information")
  restated: sec(/^(?!SUMMARY\b).*?(?:RESTATED (?:CONSOLIDATED |STANDALONE )?(?:SUMMARY )?(?:FINANCIAL (?:STATEMENTS?|INFORMATION)|STATEMENTS\b|INFORMATION)|FINANCIAL (?:INFORMATION|STATEMENTS?) AS RESTATED)/i, 'Restated Financial Information'),
  otherFinancial: sec(/^OTHER FINANCIAL INFORMATION/i, 'Other Financial Information'),
  capitalisation: sec(/^(?:CAPITALI[SZ]ATION STATEMENT|STATEMENT OF CAPITALI[SZ]ATION)/i, 'Capitalisation Statement'),
  terms: sec(/TERMS (?:OF|FOR) THE (?:OFFER|ISSUE)|(?:OFFER|ISSUE) STRUCTURE/i, 'Terms of the Offer'),
  industry: sec(/^(?:OUR )?INDUSTRY(?: OVERVIEW)?$|^OVERVIEW OF (?:THE )?INDUSTRY$/i, 'Industry Overview'),
};
const COVER = { from: 1, to: 5 };

function hitBox(h: TextHit) {
  return lineBox(h.lines);
}

function addHit(ctx: ExtractContext, key: string, value: any, h: TextHit, conf = 0.97, extra: Partial<Parameters<typeof add>[3]> = {}) {
  return add(ctx, key, value, {
    raw: h.match[0],
    page: h.page,
    excerpt: h.excerpt,
    bbox: hitBox(h),
    confidence: confidenceForPage(h.page, conf),
    method: 'pattern',
    ...extra,
  });
}

/** Pick the document-wide money scale from "Certain conventions" ("in ₹ million"). */
export function documentScale(ctx: ExtractContext): MoneyScale {
  const h = firstFlat(ctx.parsed, /(?:all figures|financial information)[^.]{0,200}?(?:in|are presented in)\s+(?:₹|rupees|INR)?\s*(million|crore|lakh)/i, { from: 1, to: 40 });
  if (h) return h.match[1].toLowerCase() === 'crore' ? 'CRORE' : h.match[1].toLowerCase() === 'lakh' ? 'LAKH' : 'MILLION';
  // else the unit the headings of its tables name most: "(₹ in lakhs)"
  const named = new Map<MoneyScale, number>();
  for (const p of ctx.parsed.pages) for (const l of p.lines) if (l.text.length < 90) for (const s of scalesNamed(l.text)) named.set(s, (named.get(s) ?? 0) + 1);
  const [first, second] = [...named.entries()].sort((a, b) => b[1] - a[1]);
  return first && first[1] >= 5 && first[1] >= 4 * (second?.[1] ?? 0) ? first[0] : 'MILLION';
}

// ---------------------------------------------------------------------------
// Cover pages
// ---------------------------------------------------------------------------

/**
 * "A, B AND C" -> names. A list of companies is split only after "Limited" / "Ltd", so a name
 * that itself contains "and" ("X Securities and Investments Private Limited") stays whole.
 */
export function promoterNames(text: string): string[] {
  const s = text.replace(/\s+/g, ' ').trim();
  const companies = (s.match(/\b(?:LIMITED|LTD\.?)(?=,|\s|$)/gi) ?? []).length;
  const parts =
    companies >= 2 && /\b(?:LIMITED|LTD\.?)$/i.test(s)
      ? (s.match(/.+?\b(?:LIMITED|LTD\.?)(?=,|\s|$)/gi) ?? [s]).map((x) => x.replace(/^[\s,]*(?:AND\s+)?/i, ''))
      : s.split(/,\s*|\s+AND\s+/i);
  return parts.map((x) => titleCase(x.trim())).filter((x) => x.length > 2);
}

/**
 * A name the cover prints in capitals, as the document writes it elsewhere ("VMS TMT Limited", not
 * "Vms Tmt Limited"): the spelling used most in the first chapters that is not all capitals.
 */
export function asPrinted(P: ParsedDocument, name: string): string | null {
  const words = name.replace(/\s+/g, ' ').trim().split(' ');
  if (words.length < 2) return null;
  const re = new RegExp(`(?<![A-Za-z0-9])${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')}(?![A-Za-z0-9])`, 'gi');
  const seen = new Map<string, number>();
  for (const page of P.pages.slice(0, 60))
    for (const m of page.text.matchAll(re)) {
      const t = m[0].replace(/\s+/g, ' ');
      if (t !== t.toUpperCase() && t.split(' ').every((w) => /^[^a-z]/.test(w) || /^(?:and|of|the|for|in)$/.test(w))) seen.set(t, (seen.get(t) ?? 0) + 1);
    }
  return [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * The share count under a cover-table heading ("FRESH ISSUE" over "SIZE", then "3115200 Equity" /
 * "Shares aggregating to"), read from the cells right under the heading, whose lines do not stand
 * level with those of the columns beside it.
 */
function countUnderHeading(ctx: ExtractContext, heading: RegExp): TextHit | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    for (let i = 0; i < page.lines.length; i++) {
      const c = page.lines[i].cells.find((x) => heading.test(x.text.trim()) && (x.text === x.text.toUpperCase() || /\bsize$/i.test(x.text.trim())));
      if (!c) continue;
      const under = page.lines.slice(i + 1, i + 14).filter((l) => page.lines[i].y - l.y < 70);
      const used = under.filter((l) => l.cells.some((x) => x.x0 < c.x1 && x.x1 > c.x0));
      const text = used.map((l) => l.cells.filter((x) => x.x0 < c.x1 && x.x1 > c.x0).map((x) => x.text).join(' ')).join(' ').replace(/\s+/g, ' ');
      const m = /^(?:(?:ISSUE |OFFER )?SIZE )?(?:\((?:₹|RS\.?) IN (?:LAKHS?|CRORES?|MILLIONS?)\) )?(?:UP ?TO )?([\d,]{6,})[*#^†]* EQUITY SHARES/i.exec(text);
      if (m) return { page, match: m, lines: used, excerpt: text.slice(0, 160) };
    }
  }
  return null;
}

interface ColumnNames {
  names: string[];
  page: ParsedPage;
  lines: Line[];
}

/**
 * Names in the first column of a cover table (lead managers, registrar): the cells that end left of
 * the "Contact person" column, in reading order, split after each "Limited" / "Ltd". A name that
 * wraps onto two lines ("Northlight Capital Investment" / "Advisors Limited") is joined back, and a
 * "(Formerly ...)" note is dropped.
 */
/**
 * The text under a cover-table heading cell ("OFFER FOR SALE" over "Nil"): the first line below it,
 * within a few lines, with text in the heading's columns, passing over unit lines ("SIZE",
 * "(IN ₹ LAKHS)"). Null when there is no such heading.
 */
/** A unit line under a cover-table heading: "(₹ In Lakh)", "Size (₹ in Lakhs)", "(in ₹ million)", "SIZE". */
const UNIT_LINE = /^(?:SIZE\s*)?(?:\(\s*(?:IN\s+)?(?:₹|RS\.?|INR)?\s*(?:IN\s+)?(?:LAKHS?|CRORES?|MILLIONS?)?\s*\))?$/i;

function coverCellUnder(ctx: ExtractContext, heading: RegExp, down = 5): { text: string; page: ParsedPage; line: Line } | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      const c = L[i].cells.find((x) => heading.test(x.text.trim()));
      if (!c) continue;
      for (let j = i + 1; j < Math.min(L.length, i + down); j++) {
        const t = L[j].cells
          .filter((x) => x.x0 < c.x1 - 2 && x.x1 > c.x0 + 2)
          .map((x) => x.text)
          .join(' ')
          .trim();
        if (!t || UNIT_LINE.test(t) || /^(?:\(?\s*IN ₹[^)]*\)?|SIZE(?:\s*\(IN ₹[^)]*\))?|\(?IN (?:₹ )?(?:LAKHS?|CRORES?|MILLION)\)?)$/i.test(t)) continue;
        return { text: t, page, line: L[j] };
      }
      return null;
    }
  }
  return null;
}

const NIL_CELL = /^(?:Nil|None|NA|N\.A\.|Not\s+applicable|-|–|—)$/i;
const FRESH_HEADING_WORDS = /^(?:FRESH|ISSUE|SIZE|ISSUE\s+SIZE|SIZE\s*\(\d\)|\(.*(?:LAKH|CRORE|MILLION|NUMBER).*\))$/i;

/**
 * The cell under the cover table's fresh-issue heading, when it prints that there is none ("Nil",
 * "Not applicable", "-"). The heading may be stacked over several lines ("FRESH" / "ISSUE" / "SIZE")
 * and the cell may wrap ("Not" / "applicable"). A cell belongs to the column when its centre lies
 * within the heading's width and 15 points either side. Null when the heading is not found, or the
 * cell prints anything else (a count, a placeholder, other words).
 */
function coverNilUnder(ctx: ExtractContext): { text: string; page: ParsedPage; bbox: [number, number, number, number] } | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      const c = L[i].cells.find((x) => /^Fresh(?:\s+Issue(?:\s+Size)?)?$/i.test(x.text.trim()));
      if (!c) continue;
      const inColumn = (x: { x0: number; x1: number }) => {
        const mid = (x.x0 + x.x1) / 2;
        return mid > c.x0 - 15 && mid < c.x1 + 15;
      };
      const parts: string[] = [];
      const cells: Line['cells'] = [];
      for (let j = i + 1; j < Math.min(L.length, i + 9); j++) {
        const mine = L[j].cells.filter(inColumn);
        const t = mine.map((x) => x.text).join(' ').trim();
        if (!t) {
          if (parts.length) break;
          continue;
        }
        // the rest of a stacked heading, and a unit line, before the cell itself
        if (!parts.length && FRESH_HEADING_WORDS.test(t)) continue;
        parts.push(t);
        cells.push(...mine);
        if (parts.length >= 3) break;
      }
      const text = parts.join(' ').replace(/\s+/g, ' ').trim();
      const firstTwo = text.split(' ').slice(0, 2).join(' ');
      if (!text || !(NIL_CELL.test(text) || NIL_CELL.test(firstTwo))) return null;
      const bbox: [number, number, number, number] = [Math.min(...cells.map((x) => x.x0)), Math.min(...cells.map((x) => x.y - 2)), Math.max(...cells.map((x) => x.x1)), Math.max(...cells.map((x) => x.y + x.h))];
      return { text, page, bbox };
    }
  }
  return null;
}

/**
 * The whole text of a cover-table cell that runs over several lines ("Fresh Issue of up to" /
 * "49,02,000 Equity Shares" / "of face value of ₹ 10 each"), read down the column under its heading
 * until a line with nothing in the column. The column reaches halfway to the neighbouring headings,
 * as a cell is often wider than its heading. Unit lines before the first text are passed over.
 */
function coverColumnText(ctx: ExtractContext, heading: RegExp, maxLines = 6): TextHit | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      const cells = [...L[i].cells].sort((a, b) => a.x0 - b.x0);
      const k = cells.findIndex((x) => heading.test(x.text.trim()));
      if (k < 0) continue;
      const c = cells[k];
      const left = k > 0 ? (cells[k - 1].x1 + c.x0) / 2 : -Infinity;
      const right = k + 1 < cells.length ? (c.x1 + cells[k + 1].x0) / 2 : Infinity;
      const parts: string[] = [];
      const used: Line[] = [];
      for (let j = i + 1; j < L.length && j <= i + maxLines + 2 && used.length < maxLines; j++) {
        const t = L[j].cells
          .filter((x) => (x.x0 + x.x1) / 2 > left && (x.x0 + x.x1) / 2 < right)
          .map((x) => x.text)
          .join(' ')
          .trim();
        if (!t) {
          if (used.length) break;
          continue;
        }
        if (!used.length && UNIT_LINE.test(t)) continue;
        parts.push(t);
        used.push(L[j]);
      }
      if (!used.length) return null;
      const text = parts.join(' ').replace(/\s+/g, ' ');
      const match = /[\s\S]*/.exec(text)!;
      return { page, match, lines: used, excerpt: text };
    }
  }
  return null;
}

const WEEKDAY_WORD = String.raw`(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)`;
const MONTH_WORD = String.raw`(?:January|February|March|April|May|June|July|August|September|October|November|December)`;
/** A cell holding a date or a piece of one: "TUESDAY,", "DECEMBER 1,", "November", "25, 2026*", "Monday, November 30, 2026". */
const DATE_BIT = new RegExp(String.raw`^(?:${WEEKDAY_WORD},?)?\s*(?:${MONTH_WORD})?\s*(?:\d{1,2}(?:st|nd|rd|th)?,?)?\s*(?:\d{4})?(?:[#*^†]|\s*\(\d{1,2}\)|\s)*$`, 'i');
/** Not the first of a row of dates, which stand under a row of labels: the run-together text does not say whose each is. */
const NOT_A_ROW = String.raw`(?!\s*[*#^†]*\s*${WEEKDAY_WORD},?\s+${MONTH_WORD})`;
const FULL_DATE = new RegExp(String.raw`\b${WEEKDAY_WORD},?\s+${MONTH_WORD}\s+\d{1,2},?\s+\d{4}`, 'i');

/**
 * A date in the cover's bid/offer programme box, where each label has its date in the cell beside
 * it or under it, often broken over lines ("ANCHOR INVESTOR BID/OFFER DATE" next to "TUESDAY," /
 * "DECEMBER 1," / "2026"; "ANCHOR INVESTOR BID/ISSUE OPENS/CLOSES" over "ON: WEDNESDAY, NOVEMBER 18,
 * 2026"). The date cells a few lines around the label are grouped into columns by their horizontal
 * overlap. The label's date is its own cell's, else the column under it, else the nearest column at
 * most 60 points to its right; a column further away belongs to another label. Read only when the
 * weekday printed with the date agrees with it.
 */
function programmeBoxDate(ctx: ExtractContext, label: RegExp): { iso: string; text: string; page: ParsedPage; lines: Line[] } | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    for (const ln of page.lines) {
      const c = ln.cells.find((x) => label.test(x.text.trim()));
      if (!c) continue;
      const own = FULL_DATE.exec(c.text);
      if (own) {
        const chk = checkWeekdayDate(own[0]);
        if (chk.iso && chk.consistent === true) return { iso: chk.iso, text: own[0], page, lines: [ln] };
        continue;
      }
      // the start of the date may stand in the label's own cell: "BID/OFFER CLOSES ON*: MONDAY,"
      const tail = c.text.trim().replace(label, '').replace(/^[^A-Za-z0-9]+/, '').trim();
      const lead = tail && DATE_BIT.test(tail) && new RegExp(WEEKDAY_WORD, 'i').test(tail) ? tail : '';
      const bits = page.lines
        .filter((l) => l.y <= ln.y + 12 && l.y >= ln.y - 28)
        .flatMap((l) =>
          l.cells
            .filter((x) => x !== c)
            // the end of a label wrapped onto the date's line: "ON: WEDNESDAY, NOVEMBER 18, 2026"
            .map((x) => ({ x, l, text: x.text.trim().replace(/^(?:ON|DATE|PERIOD)\s*[*#^†]*\s*:\s*/i, '') }))
            .filter((b) => DATE_BIT.test(b.text) && new RegExp(`${WEEKDAY_WORD}|${MONTH_WORD}|\\d{4}`, 'i').test(b.text)),
        )
        .sort((p, q) => q.l.y - p.l.y || p.x.x0 - q.x.x0);
      const cols: { x0: number; x1: number; parts: typeof bits }[] = [];
      for (const b of bits) {
        // under the date's first line, or the next word of it on the same line ("September" "16,")
        const k = cols.find((k) => (b.x.x0 < k.x1 && b.x.x1 > k.x0) || (k.parts.some((p) => p.l === b.l) && b.x.x0 - k.x1 >= 0 && b.x.x0 - k.x1 <= 16));
        if (k) {
          k.parts.push(b);
          k.x0 = Math.min(k.x0, b.x.x0);
          k.x1 = Math.max(k.x1, b.x.x1);
        } else cols.push({ x0: b.x.x0, x1: b.x.x1, parts: [b] });
      }
      const under = cols.find((k) => k.x0 < c.x1 && k.x1 > c.x0);
      const right = cols.filter((k) => k.x0 >= c.x1 - 2 && k.x0 - c.x1 <= 60).sort((p, q) => p.x0 - q.x0)[0];
      const col = under ?? right;
      if (!col) continue;
      const text = [lead, ...col.parts.map((p) => p.text)]
        .join(' ')
        .replace(/[#*^†]+/g, '')
        .replace(/\(\d{1,2}\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const chk = checkWeekdayDate(text);
      if (!chk.iso || chk.consistent !== true) continue;
      return { iso: chk.iso, text, page, lines: [ln, ...col.parts.map((p) => p.l).filter((l) => l !== ln)] };
    }
  }
  return null;
}

/** A cell made only of the words used in cover-page column headings. */
const COLUMN_HEADING = /^(?:(?:NAME|LOGO|CONTACT|PERSONS?|PERSON\(S\)|TELEPHONE|E-?MAIL|ADDRESS|WEBSITE|AND|OF|THE|BOOK|RUNNING|LEAD|MANAGERS?|BRLMS?|REGISTRAR|TO|OFFER|ISSUE|DETAILS)[\s/&,]*)+$/i;

function coverNameColumn(ctx: ExtractContext, title: RegExp, until: RegExp): ColumnNames | null {
  for (const page of pagesIn(ctx.parsed, COVER)) {
    const L = page.lines;
    const start = L.findIndex((l) => title.test(l.text.trim()));
    if (start < 0) continue;
    let contactX: number | null = null;
    const parts: string[] = [];
    const used: Line[] = [];
    for (let i = start + 1; i < L.length && i <= start + 40; i++) {
      const ln = L[i];
      if (until.test(ln.text.trim())) break;
      if (contactX === null) {
        const c = ln.cells.find((x) => /^contact\b/i.test(x.text.trim()));
        if (c) contactX = c.x0;
        else if (i - start > 3) break;
        continue; // header lines
      }
      // a heading wrapped round the CONTACT cell ("CONTACT" / "NAME AND LOGO OF ..." / "PERSON(S)")
      if (ln.cells.every((x) => COLUMN_HEADING.test(x.text.trim()))) continue;
      const left: string[] = [];
      for (const x of ln.cells) {
        if (x.x1 < contactX - 1) left.push(x.text);
        else if (x.x0 < contactX - 20) {
          // cells run together where the gap between the columns is narrow ("Alpha Capital Limited
          // Asha Rao / Ravi Kumar Tel: ..."): the name is the words up to the company suffix, when
          // that part of the cell lies in the name column by the cell's average character width
          const m = /^(.*?\b(?:Limited|Ltd\.?))(?=\s|$)/i.exec(x.text);
          if (m && x.x0 + (m[1].length / x.text.length) * (x.x1 - x.x0) < contactX + 4) left.push(m[1]);
        }
      }
      if (!left.length) continue;
      parts.push(left.join(' '));
      used.push(ln);
    }
    if (contactX === null || !parts.length) continue;
    const text = parts
      .join(' ')
      .replace(/\(\s*formerly[^)]*\)?/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const names = (text.match(/.+?\b(?:Limited|Ltd\.?)(?=[\s,]|$)/gi) ?? []).map((n) => n.replace(/^[\s,]+/, '').trim()).filter((n) => n.split(' ').length >= 2);
    if (names.length) return { names, page, lines: used };
  }
  return null;
}

function addColumnHit(ctx: ExtractContext, key: string, value: string | string[], col: ColumnNames, what: string, doubt: string | null = null) {
  add(ctx, key, value, {
    raw: Array.isArray(value) ? value.join('; ') : value,
    page: col.page,
    excerpt: `${what}: ${Array.isArray(value) ? value.join('; ') : value}`,
    bbox: lineBox(col.lines),
    locator: `Cover page: ${what.toLowerCase()}`,
    // a doubt about the reading is the reviewer's to settle before the list is used
    confidence: doubt ? 0.6 : confidenceForPage(col.page, 0.94),
    method: 'table',
    notes: doubt ? [doubt] : undefined,
  });
}

/**
 * How many book running lead managers the definitions name: "Book running lead managers to the
 * Offer, namely, A, B Capital, C and D". Null where no such sentence is found.
 */
export function namedLeadManagers(P: ParsedDocument): number | null {
  const h = firstFlat(P, /book running lead managers? to the (?:Offer|Issue),? (?:namely|being|i\.e\.),?\s+([A-Z][^.;:“”"]{2,300}?)(?=\s*(?:\.|;|$|[“"]|Financial\s*$))/i, CH.definitions);
  if (!h) return null;
  const list = h.match[1].replace(/\s+/g, ' ').trim();
  // one manager only: no list to count
  const parts = list.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
  return parts.length >= 1 && parts.every((x) => /^[A-Z]/.test(x) && x.split(' ').length <= 8) ? parts.length : null;
}

/** A second place for a cover fact, "General Information": searched only where the document has that chapter. */
function inGeneral(P: ParsedDocument, re: RegExp): TextHit | null {
  const at = { section: /GENERAL INFORMATION/i, sectionName: 'General Information' };
  return P.pages.some((p) => at.section.test(p.section ?? '')) ? firstFlat(P, re, at) : null;
}

/** What a short term of the definitions stands for: "“Alpha” Alpha Capital Limited", or the term and the name in columns of their own. */
function definedName(P: ParsedDocument, term: string): string | null {
  const q = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const said = firstFlat(P, new RegExp(`[“"]${q}[”"]\\s+((?:[A-Z][A-Za-z&.()]*\\s+){1,9}?(?:Limited|Ltd\\.?|LLP))`), CH.definitions)?.match[1];
  if (said) return said.replace(/\s+/g, ' ');
  for (const page of pagesIn(P, CH.definitions)) {
    for (let i = 0; i < page.lines.length; i++) {
      const c = page.lines[i].cells;
      if (c.length < 2 || c[0].text.replace(/[“”"]/g, '').trim() !== term) continue;
      let text = c.slice(1).map((x) => x.text).join(' ');
      // the name runs on under itself, right of the column of terms
      for (let j = i + 1; j <= i + 2 && j < page.lines.length && !/\b(?:Limited|Ltd\.?|LLP)\b/.test(text) && page.lines[j].x0 > c[0].x1; j++) text += ` ${page.lines[j].text}`;
      const m = /^([A-Z].*?\b(?:Limited|Ltd\.?|LLP))(?=\W|$)/.exec(text) ?? /^([A-Z][A-Za-z&.]*(?: [A-Z][A-Za-z&.]*){0,4})$/.exec(text.trim());
      if (m) return m[1].replace(/\s+/g, ' ');
    }
  }
  return null;
}

/**
 * The book running lead managers by the names the definitions give: "The book running lead managers
 * to the Offer, namely, A Limited, B Limited and C Limited". The defined term stands in a column of
 * its own, and its second line ("or “BRLMs”", "BRLMs", "Manager") falls into the run of names: it is
 * taken out. Null unless every name ends as a company's does.
 */
export function definedLeadManagers(P: ParsedDocument): { names: string[]; hit: TextHit } | null {
  // the one manager in quotes: "... in this case being “M/s. Alpha Services Limited”"
  const one = firstFlat(P, /book running lead manager to (?:the|this) (?:Offer|Issue),?\s*(?:namely|being|in this case being)[,:]?\s+[“"](?:M\/s\.?\s+)?([A-Z][^“”"]{4,80}?\b(?:Limited|Ltd\.?|LLP))[”"]/i, CH.definitions);
  if (one && !/\b(?:and|,)\s/.test(one.match[1].replace(/\band\s+\w+\s+(?:Limited|Ltd)/i, ''))) return { names: [one.match[1]], hit: one };
  const h = firstFlat(P, /book running lead managers? to (?:the|this) (?:Offer|Issue),?\s*(?:namely|being|i\.e\.|in this case being)[,:]?\s+[“\"]?(?:M\/s\.?\s+)?([A-Z].{4,1200}?)(?=\s*[“"]?(?:Broker Cent|Bid Lot|Bidding Cent|$))/i, CH.definitions);
  if (!h) return null;
  const text = h.match[1]
    .replace(/(?:[“"]?(?:Book\s+)?(?:Running\s+)?(?:Lead\s+)?)?Managers?(?:\(s\))?[”"]\s+or\s+[“"]?BRLMs?(?:\(s\))?[”"]/g, ' ')
    .replace(/\bBRLMs?\s*\/\s*(?:Lead\s+)?Managers?\b/g, ' ')
    .replace(/[“"]?Managers?[”"]\s*\/\s*/g, ' ')
    // a footnote to the list ("# In compliance with the proviso to ...")
    .replace(/\.?\s*[*#^]\s*(?:In compliance|In accordance|Pursuant)\b.*$/i, '')
    .replace(/\((?:formerly|earlier|previously)[^)]*\)/gi, ' ')
    .replace(/\s*,?\s+SEBI Registered.*$/i, '')
    .replace(/(?:\s+or)?\s+[“"(]?BRLMs?[”")]?(?=\s)|\s+(?:Book\s+)?(?:Running\s+)?(?:Lead\s+Managers?|Managers?)[”\"]?(?:\s*\/\s*BRLMs?)?(?=\s|$)|\s+(?:Book\s+)?Running\s+Lead(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s.;,”"*#^]+$/, '');
  if (!/\b(?:Limited|Ltd\.?|LLP)\b/.test(text)) {
    // named by the short terms the definitions set ("Alpha, Beta and Gamma"): each one's own entry gives the name
    const short = text.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((x) => x.replace(/[*#^]+$/, '').trim()).filter(Boolean);
    const full = short.map((t) => definedName(P, t));
    return short.length && full.every((x) => !!x) ? { names: full as string[], hit: h } : null;
  }
  const names = (text.match(/.+?\b(?:Limited|Ltd\.?|LLP)(?=\s*(?:,|and\b|$))/g) ?? []).flatMap((x) => x.replace(/^[\s,]*(?:and\s+)?/i, '').split(/,\s+(?=[A-Z])/)).map((x) => x.trim());
  if (!names.length || names.join('').replace(/\W/g, '').length < text.replace(/\band\b|\W/g, '').length) return null;
  return names.every((x) => /^[A-Z]/.test(x) && x.split(' ').length >= 2 && x.split(' ').length <= 9) ? { names, hit: h } : null;
}

/**
 * A company run by its managers, with no promoter. Its cover says so where the promoters' names
 * would stand ("OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER", "OUR COMPANY IS A
 * PROFESSIONALLY MANAGED COMPANY AND DOES NOT HAVE AN IDENTIFIABLE PROMOTER"). No promoter or
 * promoter group then holds shares before the offer, and there is no business group to add
 * exposures up for.
 */
function noPromoter(ctx: ExtractContext) {
  const h = firstFlat(ctx.parsed, /(?:OUR|THE) COMPANY (?:IS (?:A )?PROFESSIONALLY MANAGED(?: COMPANY)?,? AND )?(?:DOES NOT HAVE|HAS NO)(?: AN?| ANY)? IDENTIFIABLE PROMOTERS?/i, COVER);
  if (!h) return;
  const stated = 'The cover states that the Company does not have an identifiable promoter';
  for (const key of ['cap.promoterPreShares', 'cap.promoterPrePct', 'cap.promoterPostPct'])
    addHit(ctx, key, 0, h, 0.9, { method: 'derived-in-source', notes: [`${stated}: no promoter or promoter group holds shares before or after the offer.`] });
  addHit(ctx, 'issuer.group', 'No business group (the Company has no identifiable promoter)', h, 0.7, {
    method: 'derived-in-source',
    notes: [`${stated}, so there is no promoter group; reviewer to confirm the group mapping used for concentration limits.`],
  });
  noteAbsent(ctx, ['issuer.promoters'], `${stated} (page ${h.page.printedPage ?? h.page.pageNo}).`);
}

function cover(ctx: ExtractContext) {
  const P = ctx.parsed;
  let h =
    first(P, /^RED HERRING PROSPECTUS\s*\n\s*Dated:?\s+([A-Za-z]+ \d{1,2},? \d{4})/m, COVER) ??
    // in small letters, or with the words of the box beside it between the two lines
    firstFlat(P, /RED HERRING PROSPECTUS.{0,60}?\bDated:?\s+([A-Za-z]+ \d{1,2},? \d{4})/i, { from: 1, to: 1 });
  if (h) addHit(ctx, 'issue.rhpDate', parseDate(h.match[1]), h, 0.98);

  h = first(P, /^([A-Z][A-Z0-9&.,'’() -]{3,80}\bLIMITED)\s*$/m, COVER);
  if (h) addHit(ctx, 'issuer.name', asPrinted(P, h.match[1]) ?? titleCase(h.match[1]).replace(/\bLimited\b/i, 'Limited'), h, 0.96);

  // "Corporate Identity Number: L...", the number of a fixed form of 21 characters; or the short
  // "CIN: U..." of the issuer's block, on the first page only and for a public limited company
  // ("PLC"): the registrar's and the lead managers' numbers stand further on, and an earlier
  // private company number ("PTC") is the issuer's before it became public
  const cin = (label: string, kind: string) => new RegExp(String.raw`${label}(?:\s*\(CIN\))?(?:\s+OF OUR COMPANY)?(?:\s+IS)?\s*[:.–-]*\s*([LU]\d{5}[A-Z]{2}\d{4}${kind}\d{6})\b`, 'i');
  const LONG = String.raw`CORPORATE IDENTI(?:TY|FICATION) NUMBERS?`;
  h = firstFlat(P, cin(LONG, 'PLC'), COVER) ?? firstFlat(P, cin(String.raw`\bCIN(?:\s*NO\.?)?`, 'PLC'), { from: 1, to: 1 }) ?? firstFlat(P, cin(LONG, '[A-Z]{3}'), COVER);
  if (h) addHit(ctx, 'issuer.cin', h.match[1], h, 0.98);

  // "OUR PROMOTERS: A AND B", "THE PROMOTERS OF OUR COMPANY ARE A AND B"
  h = firstFlat(P, /(?:OUR PROMOTERS?|PROMOTERS? OF (?:OUR|THE) COMPANY)(?::|\s+(?:IS|ARE)\b)\s*([A-Z][A-Z .,'’&-]+?)(?=\s+(?:DETAILS|INITIAL|CORPORATE|REGISTERED|\n|$))/, COVER);
  // "A AND B ARE THE PROMOTERS OF OUR COMPANY"
  h ??= firstFlat(P, /(?<![A-Z])([A-Z][A-Z .,'’&-]{4,400}?)\s+(?:ARE|IS) THE PROMOTERS? OF (?:OUR|THE) COMPANY/, COVER);
  if (h) addHit(ctx, 'issuer.promoters', promoterNames(h.match[1]).map((n) => asPrinted(P, n) ?? n), h, 0.95);
  else noPromoter(ctx);

  h = firstFlat(P, /Registered Office:\s*([^;]{10,200}?India)/i, COVER);
  if (h) addHit(ctx, 'issuer.registeredOffice', cleanProse(h.match[1]), h, 0.9);

  // total offer: "initial public offer of up to N equity shares", or of a fixed N
  h = firstFlat(P, /INITIAL PUBLIC (?:OFFER(?:ING)?|ISSUE) OF (?:UP ?TO )?([\d,]+)[*#^†]* EQUITY SHARES/i, COVER);
  if (h) addHit(ctx, 'issue.totalOfferShares', intOf(h.match[1]), h, 0.98);
  else {
    // the cover table of an SME offer document: "TOTAL ISSUE SIZE" / "Up to 36,48,000 Equity Shares"
    const tc = coverCellUnder(ctx, /^TOTAL (?:ISSUE|OFFER) SIZE\b/i);
    const tm = tc ? /^Up ?to ([\d,]+) Equity Shares/i.exec(tc.text) : null;
    if (tc && tm) add(ctx, 'issue.totalOfferShares', intOf(tm[1]), { raw: tm[0], page: tc.page, excerpt: `Details of the issue: total issue size - ${tc.text}`, bbox: lineBox([tc.line]), locator: 'Cover page: details of the issue', confidence: confidenceForPage(tc.page, 0.95), method: 'table' });
    else {
      const under = countUnderHeading(ctx, /^TOTAL (?:ISSUE|OFFER)(?: SIZE)?$/i);
      if (under) addHit(ctx, 'issue.totalOfferShares', intOf(under.match[1]), { ...under, excerpt: `Details of the issue: total issue size - ${under.excerpt}` }, 0.93);
    }
  }

  // issue type
  let fresh = firstFlat(P, /FRESH ISSUE (?:OF )?UP ?TO ([\d,]+) EQUITY SHARES/i, COVER);
  if (!fresh) {
    // the cover table of an SME offer document, where the cell runs over several lines:
    // "Fresh Issue of up to" / "49,02,000 Equity Shares" / "of face value of ₹ 10 each"
    const cell = coverColumnText(ctx, /^FRESH ISSUE(?: SIZE)?\b/i);
    // under a "Fresh Issue Size" heading the cell may start with the count itself, after a unit note:
    // "(By Number of Shares)" / "Up to 27,50,000 Equity Shares of ..."
    const m = cell ? /^(?:\(\s*By Number of Shares\s*\)\s*)?(?:FRESH ISSUE (?:OF )?)?(?:UP ?TO )?([\d,]{6,}) EQUITY SHARES/i.exec(cell.excerpt) : null;
    if (cell && m) fresh = { ...cell, match: m, excerpt: `Details of the issue: fresh issue size - ${cell.excerpt}` };
  }
  if (!fresh) {
    const under = countUnderHeading(ctx, /^FRESH ISSUE(?: SIZE)?$/i);
    if (under) fresh = { ...under, excerpt: `Details of the issue: fresh issue size - ${under.excerpt}` };
  }
  // a fresh issue sized as an amount ("a fresh issue of [●] equity shares ... aggregating up to
  // ₹3,550.03 million"): its share count depends on the final price, so none is read here
  const freshAmount = fresh
    ? null
    : firstFlat(P, /FRESH\s+ISSUE OF (?:UP TO )?\[\s*[●•]?\s*\]\s*EQUITY SHARES.{0,160}?AGGREGATING (?:UP )?TO ₹\s?([\d,]+(?:\.\d+)?)\s*(MILLION|CRORE|LAKH)/i, COVER);
  // the cover table cell "Fresh Issue | Up to [●] Equity Shares ...", its columns run together in the
  // page text so the amount cannot be told apart: there is a fresh issue, its size set by the price
  const freshUnpriced = fresh || freshAmount ? null : firstFlat(P, /FRESH\s+ISSUE (?:OF )?UP ?TO \[\s*[●•]?\s*\]\s*EQUITY/i, COVER) ??
    // "BY WAY OF A FRESH ISSUE AGGREGATING UP TO ₹ 33,500.00 MILLION", with no offer for sale beside it
    firstFlat(P, /BY\s+WAY\s+OF\s+A\s+FRESH\s+ISSUE\s+AGGREGATING\s+UP\s?TO\s+₹/i, COVER);
  const ofsCell = coverCellUnder(ctx, /^OFFER FOR SALE(?: SIZE)?\b/i) ?? coverCellUnder(ctx, /^OFS(?:\s+SIZE)?$/i, 8);
  const ofsNil = ofsCell && /^(?:Nil|NA|N\.A\.|Not applicable|-)$/i.test(ofsCell.text) ? ofsCell : null;
  const allFresh =
    firstFlat(P, /NOT APPLICABLE AS THE ENTIRE (?:ISSUE|OFFER) (?:CONSTITUTES|COMPRISES|IS) (?:A )?FRESH (?:ISSUE|OFFER)/i, COVER) ??
    firstFlat(P, /DETAILS OF (?:THE )?OFFER FOR SALE(?:\s*,\s*SELLING SHAREHOLDERS?[^:]{0,60})?\s*:?\s*NOT APPLICABLE/i, COVER);
  const noOfs = !!ofsNil || !!allFresh;
  const ofs = noOfs ? null : firstFlat(P, /OFFER FOR SALE/i, COVER);
  const typeHit = firstFlat(P, /DETAILS OF THE OFFER TO PUBLIC.{0,200}?(Offer for Sale|Fresh Issue(?: and Offer for Sale)?)/i, COVER) ?? fresh ?? freshAmount ?? freshUnpriced ?? allFresh ?? ofs;
  if (typeHit) {
    const hasFresh = !!(fresh || freshAmount || freshUnpriced || allFresh);
    const type = hasFresh && ofs ? 'Fresh issue and offer for sale' : hasFresh ? 'Fresh issue' : 'Offer for sale';
    addHit(ctx, 'issue.type', type, typeHit, 0.95);
    if (hasFresh && noOfs) {
      // a fresh issue only: no shares are offered for sale, so none by the promoter group
      const at = ofsNil
        ? { raw: ofsNil.text, page: ofsNil.page, bbox: lineBox([ofsNil.line]), excerpt: `Details of the issue: offer for sale - ${ofsNil.text}` }
        : { raw: allFresh!.match[0], page: allFresh!.page, bbox: hitBox(allFresh!), excerpt: allFresh!.excerpt };
      const common = { ...at, locator: 'Cover page: details of the issue', confidence: confidenceForPage(at.page, 0.93), method: 'derived-in-source' as const };
      add(ctx, 'issue.ofsShares', 0, { ...common, notes: ['The cover states that the issue has no offer for sale'] });
      add(ctx, 'cap.promoterOfsShares', 0, { ...common, notes: ['No offer for sale: the promoter group sells no shares in the issue'] });
    }
    if (fresh) addHit(ctx, 'issue.freshIssueShares', intOf(fresh.match[1]), fresh, 0.97);
    else if (freshAmount) {
      noteUnread(
        ctx,
        ['issue.freshIssueShares'],
        `Fresh issue stated as an amount (up to ₹${freshAmount.match[1]} ${freshAmount.match[2].toLowerCase()}, page ${freshAmount.page.pageNo}); the number of new shares depends on the final price and is taken from the price band advertisement.`,
      );
    } else if (freshUnpriced) {
      noteUnread(
        ctx,
        ['issue.freshIssueShares'],
        `Fresh issue of up to [●] equity shares on the cover (page ${freshUnpriced.page.pageNo}); the number of new shares depends on the final price and is taken from the price band advertisement.`,
      );
    } else {
      // no fresh issue is read: 0 only where the cover table's fresh-issue cell prints that there is
      // none, cited on that cell. Anything else may be a count no pattern reads, and is left unread.
      const nil = coverNilUnder(ctx);
      if (nil)
        add(ctx, 'issue.freshIssueShares', 0, {
          raw: nil.text,
          page: nil.page,
          excerpt: `Details of the offer to public: fresh issue size - ${nil.text}`,
          bbox: nil.bbox,
          locator: 'Cover page: details of the issue',
          confidence: confidenceForPage(nil.page, 0.93),
          method: 'derived-in-source',
        });
      else
        noteUnread(
          ctx,
          ['issue.freshIssueShares'],
          `Cover page ${typeHit.page.pageNo}: the offer type is read but the fresh-issue cell does not print Nil or Not applicable, and no fresh-issue count could be read; no count is taken from the cover.`,
        );
    }
  }

  h = firstFlat(P, /RESERVATION OF UP TO ([\d,]+) EQUITY SHARES[^.]{0,200}?ELIGIBLE EMPLOYEES/i, COVER);
  if (h) addHit(ctx, 'issue.employeeReservationShares', intOf(h.match[1]), h, 0.97);

  // face value: the most frequent "face value of ₹X" on the cover
  const fvHits = searchFlat(P, /FACE VALUE OF (?:(?:THE |EACH )?EQUITY SHARES? IS )?(?:₹|RS\.?|INR)\s?(\d+(?:\.\d+)?)\s*(?:\/-)?\s*(?:EACH|PER EQUITY SHARE)/i, COVER);
  if (fvHits.length) {
    const counts = new Map<string, number>();
    for (const x of fvHits) counts.set(x.match[1], (counts.get(x.match[1]) ?? 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const hit = fvHits.find((x) => x.match[1] === best)!;
    addHit(ctx, 'issue.faceValue', +best, hit, 0.98, { notes: [`Stated ${counts.get(best)} times on the cover pages`] });
  } else {
    // a cover that leaves it out: "The face value of each Equity Share is ₹ 10/-", one value all through the document
    const said = searchFlat(P, /FACE VALUE OF (?:THE |EACH |OUR )?EQUITY SHARES? (?:IS|ARE|BEING) (?:₹|RS\.?|INR)\s?(\d+(?:\.\d+)?)/i, { from: 1, to: P.pages.length });
    if (said.length && said.every((x) => x.match[1] === said[0].match[1])) addHit(ctx, 'issue.faceValue', +said[0].match[1], said[0], 0.9, { notes: [`Stated ${said.length} time${said.length > 1 ? 's' : ''} in the document, not on its cover pages`] });
  }

  // allocation percentages: "not more than 50% ... QIBs, not less than 15% ... NIIs, not less than
  // 35% ... retail" under Regulation 6(1); the bounds turn round under Regulation 6(2) ("not less than
  // 75% ... QIBs, not more than 15% ... not more than 10%"). Categories may be abbreviated (NIBs,
  // RIBs), and a line break may split "Non-Institutional" after its hyphen.
  const BOUND = '(?:not more than|not less than|at least|up to)';
  h = firstFlat(P, new RegExp(`${BOUND} (\\d{1,2})\\s?% of the (?:Net )?(?:Offer|Issue) shall be (?:available for allocation|allocated)[^.]{0,120}?(?:Qualified Institutional Buyers|QIBs)`, 'i'), COVER);
  if (h) addHit(ctx, 'issue.qibPortionPct', +h.match[1], h, 0.96);
  h = firstFlat(P, new RegExp(`${BOUND} (\\d{1,2})\\s?% of the (?:Net )?(?:Offer|Issue) shall be available for allocation(?: on a proportionate basis)? to (?:Non-?\\s?Institutional|NIBs?\\b|NIIs?\\b)`, 'i'), COVER);
  if (h) addHit(ctx, 'issue.niiPortionPct', +h.match[1], h, 0.96);
  h = firstFlat(P, new RegExp(`${BOUND} (\\d{1,2})\\s?% of the (?:Net )?(?:Offer|Issue) shall be available for allocation(?: on a proportionate basis)? to (?:Retail|Individual|RIBs?\\b|RIIs?\\b)`, 'i'), COVER);
  if (h) addHit(ctx, 'issue.retailPortionPct', +h.match[1], h, 0.96);

  // listing
  h = firstFlat(P, /proposed to be listed on[^.]{0,120}?(BSE)[^.]{0,80}?(National Stock Exchange)/i, COVER);
  if (h) addHit(ctx, 'issue.exchanges', ['BSE', 'NSE'], h, 0.95);
  else {
    // "listed on the Stock Exchanges. Our Company has received in-principle approvals from BSE and NSE"
    h = firstFlat(P, /in\s?-\s?principle[”"’']? approvals? from (?:each of )?(?:the )?(?:BSE(?: Limited)?(?: \([^)]*\))? and (?:the )?(?:NSE|National Stock Exchange)|(?:NSE|National Stock Exchange of India Limited)(?: \([^)]*\))? and (?:the )?BSE)\b/i, COVER);
    if (h) addHit(ctx, 'issue.exchanges', ['BSE', 'NSE'], h, 0.93);
    else {
      // an SME issue goes to the SME platform of one exchange
      const nse = firstFlat(P, /listed on (?:the )?(?:NSE EMERGE|(?:SME|EMERGE)(?: \(?SME\)?)? Platform of (?:the )?(?:NSE|National Stock Exchange))/i, COVER);
      const bse = firstFlat(P, /listed on (?:the )?(?:BSE SME|SME Platform (?:of )?(?:the )?BSE)/i, COVER);
      if (nse && !bse) addHit(ctx, 'issue.exchanges', ['NSE'], nse, 0.93);
      else if (bse && !nse) addHit(ctx, 'issue.exchanges', ['BSE'], bse, 0.93);
    }
  }
  const sme = firstFlat(P, /\b(SME Platform|NSE EMERGE|EMERGE Platform|BSE SME)\b/i, COVER);
  const mb = firstFlat(P, /Regulation 6\(1\) of the (?:Securities and Exchange Board of India|SEBI ICDR)/i, COVER) ?? firstFlat(P, /MAIN BOARD/i, COVER);
  if (sme) addHit(ctx, 'issue.board', 'SME', sme, 0.9);
  else if (mb) addHit(ctx, 'issue.board', 'Mainboard', mb, 0.9, { notes: ['Offer under Regulation 6(1) of SEBI ICDR; no SME platform reference on the cover'] });
  else {
    // an issuer without the profit record of 6(1) comes to the main board under 6(2); SME issues have a chapter of their own
    const qib = firstFlat(P, /Regulation 6\(2\) of the (?:Securities and(?: Exchange Board of India)?|SEBI ICDR)/i, COVER);
    if (qib) addHit(ctx, 'issue.board', 'Mainboard', qib, 0.9, { notes: ['Offer under Regulation 6(2) of SEBI ICDR; no SME platform reference on the cover'] });
  }

  // book running lead managers and registrar (cover tables): read by column where the table has a
  // "Contact person" column, else from the flat text
  // headings with or without "DETAILS OF THE" ("DETAILS OF THE REGISTRAR TO THE ISSUE")
  const brlmCol = coverNameColumn(ctx, /^(?:DETAILS OF (?:THE )?)?BOOK RUNNING LEAD MANAGERS?(?: TO THE (?:OFFER|ISSUE))?$/i, /^(?:DETAILS OF (?:THE )?)?REGISTRAR TO THE (?:OFFER|ISSUE)/i);
  const regCol = coverNameColumn(ctx, /^(?:DETAILS OF (?:THE )?)?REGISTRAR TO THE (?:OFFER|ISSUE)$/i, /^BID\s*\/\s*(?:OFFER|ISSUE)|^ANCHOR INVESTOR|^(?:OFFER|ISSUE) PROGRAMME/i);
  const brlmBlock = brlmCol && regCol ? null : firstFlat(P, /BOOK RUNNING LEAD MANAGERS?(.{0,1400}?)REGISTRAR TO THE (?:OFFER|ISSUE)(.{0,500}?)(?:BID\/(?:OFFER|ISSUE) PERIOD|BID\/ (?:OFFER|ISSUE)|$)/i, COVER);
  let blockReg: string | null = null;
  if (brlmBlock) {
    const regText = brlmBlock.match[2].replace(/NAME OF (?:THE )?REGISTRAR|CONTACT PERSON|TELEPHONE AND E-?\s?MAIL|E-?\s?MAIL AND TELEPHONE|E-?MAIL/gi, ' ');
    blockReg = /([A-Z][A-Za-z&.]+(?: [A-Z][A-Za-z&.]+){0,4} (?:Limited|Ltd\.?|Private Limited))/.exec(regText)?.[1] ?? null;
    // the end of a name broken over lines ("Example Registry India / Private Limited") is no name
    if (blockReg && /^(?:(?:India|Private|Pvt\.?)\s+)*(?:Limited|Ltd\.?)$/i.test(blockReg)) blockReg = null;
  }
  // the registrar's column sits next to the lead managers' in the cover table, and a column read can
  // run into it: a name that is the registrar's is not a lead manager
  // the words of a logo run into the name below it ("Alpha Registry Alpha Registry India Private Limited")
  const unrepeated = (n: string) => n.replace(/^((?:\S+ ){1,4})\1/, '$1').replace(/^[a-z]\s+(?=[A-Z]{2})/, ''); // and a stray letter of a logo before it
  if (regCol) regCol.names = regCol.names.map(unrepeated);
  if (brlmCol) brlmCol.names = brlmCol.names.map(unrepeated);
  const registrar = regCol?.names[0] ?? blockReg;
  const firm = (n: string) => n.toUpperCase().replace(/\b(?:PRIVATE|PVT|LIMITED|LTD)\b/g, '').replace(/[^A-Z0-9]/g, '');
  const notRegistrar = (n: string) => !registrar || firm(n) !== firm(registrar);
  if (brlmCol) {
    const names = Array.from(new Set(brlmCol.names)).filter(notRegistrar);
    // the definitions name the lead managers too ("... to the Offer, namely, A, B and C"): where
    // they name another number than the cover table gave, a name was lost or split there
    const inFull = definedLeadManagers(P);
    const named = inFull?.names.length ?? namedLeadManagers(P);
    const doubt = named !== null && named !== names.length ? `The definitions name ${named} book running lead manager${named > 1 ? 's' : ''}; ${names.length} read from the cover table. Confirm the list against the cover page.` : null;
    // where the two differ and the definitions print every name in full, theirs is the whole list
    // a word of a name lost on the cover ("Alpha Limited" for "Alpha Advisors Limited"): the definitions' names again
    const words = (n: string) => n.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const cut = !doubt && inFull && !inFull.names.some((n) => /manager|brlm|[“”"/]/i.test(n)) && names.some((n) => !inFull.names.some((f) => firm(f) === firm(n))) && names.every((n) => inFull.names.some((f) => words(n).every((w) => words(f).includes(w))));
    if ((doubt || cut) && inFull) addHit(ctx, 'issue.brlms', inFull.names, inFull.hit, 0.92, { notes: [`The cover table gave ${names.length}; the list is the one the definitions print.`] });
    else if (names.length) addColumnHit(ctx, 'issue.brlms', names, brlmCol, 'Details of the book running lead managers', doubt);
  }
  // a cover table with no column of names that can be told apart: the list the definitions print is
  // whole, where the names in the run-together text of the table may be cut or joined
  const defined = brlmCol ? null : definedLeadManagers(P);
  if (defined) addHit(ctx, 'issue.brlms', defined.names.filter(notRegistrar), defined.hit, 0.93);
  if (regCol) addColumnHit(ctx, 'issue.registrar', regCol.names[0], regCol, 'Registrar to the offer');
  if (brlmBlock) {
    const names = Array.from(brlmBlock.match[1].replace(/\(formerly known as[^)]*\)/gi, ' ').matchAll(/([A-Z][A-Za-z&.]+(?: [A-Z][A-Za-z&.]+){0,5} (?:Limited|Ltd\.?))/g)).map((m) => m[1].trim());
    // a run of capitalised words that starts inside an address ("Floor ...", "Tower ...") is not a firm's name
    const ADDRESS_WORD = /^(?:Floor|Place|Towers?|Building|Plot|Road|Marg|Street|Lane|Wing|Block|Park|Plaza|House|Complex|Estate|Nagar|Unit|Office|Level|Compound|Chambers)\b/;
    const uniq = Array.from(new Set(names)).filter((n) => !ADDRESS_WORD.test(n)).filter(notRegistrar);
    if (uniq.length && !brlmCol && !defined) addHit(ctx, 'issue.brlms', uniq, brlmBlock, 0.9);
    if (blockReg && !regCol) addHit(ctx, 'issue.registrar', blockReg, brlmBlock, 0.9);
  }
  if (!registrar) {
    // the definitions: "Registrar to the Offer" or "Registrar", then the name
    const d = firstFlat(P, /[“"]?Registrar to the (?:Offer|Issue)[”"]?(?:\s*(?:or|\/|,)\s*[“"]?Registrar[”"]?)?\s+((?:[A-Z][A-Za-z&.]*\s+){1,6}(?:Limited|Ltd\.?))/, CH.definitions) ??
      // the term's second half wrapped under it: “Registrar to the Offer” or, then the name, then “Registrar”
      firstFlat(P, /[“"]Registrar to the (?:Offer|Issue)[”"]\s+or\s+((?:[A-Z][A-Za-z&.]*\s+){1,6}(?:Limited|Ltd\.?))(?=[^“"]{0,80}[“"]Registrar[”"])/, CH.definitions);
    // "Registrar to the Issue being X Limited"
    const e = d ?? firstFlat(P, /Registrar to the (?:Offer|Issue)(?: to the (?:Offer|Issue))?,? (?:being|namely|is)\s+((?:[A-Z][A-Za-z&.]*\s+){1,6}(?:Limited|Ltd\.?))/, CH.definitions) ?? inGeneral(P, /REGISTRAR TO THE (?:OFFER|ISSUE)\s+((?:[A-Z][A-Za-z&.]*\s+){1,5}(?:Limited|Ltd\.?))/);
    if (e) addHit(ctx, 'issue.registrar', e.match[1].replace(/\s+/g, ' ').trim(), e, 0.93);
  }

  sellingShareholders(ctx);
}

const SELLER_COLUMNS = ['Selling shareholder', 'Category', 'Shares offered', 'Weighted average cost of acquisition (₹ per share)'];

/**
 * Selling shareholders named one by one in the cover paragraph: "... THROUGH AN OFFER FOR SALE OF
 * UP TO 580,000 EQUITY SHARES ... BY ANKIT KUMAR, ... (“OFFERED SHARES”)", or "... (THE “OFFER FOR
 * SALE”), COMPRISING UP TO 580,000 EQUITY SHARES ... BY ANKIT KUMAR, ...". A group the paragraph
 * names only together ("... BY THE INVESTOR SELLING SHAREHOLDERS (AS DEFINED BELOW)") is one row.
 */
function paragraphSellers(ctx: ExtractContext): { rows: { name: string; cat: string; shares: number }[]; hit: TextHit; total: number | null } | null {
  let total: number | null = null;
  let body: string;
  let h = firstFlat(ctx.parsed, /THROUGH AN OFFER FOR SALE(.{50,4000}?)\(?["“]?OFFERED SHARES["”]?\)/i, COVER);
  if (h) body = h.match[1];
  else {
    // "AN OFFER FOR SALE OF UP TO 300,000 EQUITY SHARES ... (THE “OFFER FOR SALE”), COMPRISING ...":
    // the total comes first, in the same sentence, and the rows read must add up to it
    h = firstFlat(ctx.parsed, /OFFER FOR SALE OF UP ?TO ([\d,]{5,}) EQUITY SHARES[^.]{0,400}?["“]OFFER FOR SALE["”]\)?,?\s*COMPRISING(.{50,4000}?)\.\s+(?:THE|OUR)\b/i, COVER);
    if (!h) return null;
    total = intOf(h.match[1]);
    body = h.match[2];
  }
  // split into categories by the collective-name brackets
  const together = String.raw`(?:\)|\s*\(AS DEFINED[^)]*\)|\s*$)`;
  const cats: { cat: string; re: RegExp }[] = [
    { cat: 'Promoter', re: new RegExp(String.raw`PROMOTER SELLING SHAREHOLDERS?["”]?${together}`, 'i') },
    { cat: 'Promoter group', re: new RegExp(String.raw`PROMOTER GROUP SELLING SHAREHOLDERS?["”]?${together}`, 'i') },
    { cat: 'Investor', re: new RegExp(String.raw`INVESTOR SELLING SHAREHOLDERS?["”]?${together}`, 'i') },
    { cat: 'Other', re: /OTHER SELLING SHAREHOLDERS?["”]?/i },
  ];
  const segments: { cat: string; text: string }[] = [];
  let rest = body;
  for (const c of cats) {
    const m = c.re.exec(rest);
    if (!m) continue;
    segments.push({ cat: c.cat, text: rest.slice(0, m.index) });
    rest = rest.slice(m.index + m[0].length);
  }
  const rows: { name: string; cat: string; shares: number }[] = [];
  for (const s of segments) {
    for (const m of s.text.matchAll(/UP TO ([\d,]+) EQUITY SHARES OF FACE VALUE OF ₹\s?\d+ EACH(?: AGGREGATING TO ₹\s?\[[^\]]*\] MILLION)? BY ([A-Z][A-Za-z0-9 .’'&-]+?)(?=\*|,|\s+\(|\s+AND\s+UP|\s+AND\s*$|$)/gi)) {
      let name = m[2].replace(/\s+AND\s*$/i, '').trim();
      name = name.replace(/\s+/g, ' ');
      // "... BY THE INVESTOR SELLING SHAREHOLDERS": the group, named together
      if (/^THE$/i.test(name)) {
        rows.push({ name: `${s.cat} selling shareholders (named together)`, cat: s.cat, shares: intOf(m[1]) ?? 0 });
        continue;
      }
      // the paragraph is in capitals; where a table prints the name, that spelling is used instead
      rows.push({ name: titleCase(name).replace(/\bLlp\b/, 'LLP').replace(/\bLlc\b/, 'LLC').replace(/\bL\.p\./i, 'L.P.').replace(/\bPte\b/, 'Pte'), cat: s.cat, shares: intOf(m[1]) ?? 0 });
    }
  }
  return rows.length ? { rows, hit: h, total } : null;
}

/**
 * Selling shareholders. Who sells how many shares comes from the cover paragraph that names each
 * seller, else from the cover table. The cost of acquisition is matched to a seller by name: from
 * the cover table, and for sellers that table leaves out (it holds ten at most) from the table of
 * average cost of acquisition in the capital structure section, which is used only if it agrees
 * with the cover table on every seller both list.
 */
function sellingShareholders(ctx: ExtractContext) {
  const P = ctx.parsed;
  const para = paragraphSellers(ctx);
  const cover = readCoverSellers(pagesIn(P, COVER));
  if (!para && !cover?.rows.length) return;
  const notes: string[] = [];
  const doubts: string[] = [...(cover?.doubts ?? [])];

  interface Row { key: string; name: string; cat: string; shares: number | null; size: string | null; cost: string | null; costFrom: 'cover' | 'body' | null }
  let rows: Row[];
  if (para) {
    const byKey = new Map((cover?.rows ?? []).map((r) => [nameKey(r.name), r]));
    rows = para.rows.map((r) => {
      const cv = byKey.get(nameKey(r.name));
      if (cv && cv.shares !== null && cv.shares !== r.shares) doubts.push(`${cv.name}: the cover table gives ${cv.shares.toLocaleString('en-IN')} shares offered against ${r.shares.toLocaleString('en-IN')} in the cover paragraph`);
      return { key: nameKey(r.name), name: cv?.name ?? r.name, cat: r.cat, shares: r.shares, size: null, cost: cv?.cost ?? null, costFrom: cv?.cost ? 'cover' : null };
    });
    if (cover) {
      const unknown = cover.rows.filter((r) => !rows.some((x) => x.key === nameKey(r.name)));
      if (unknown.length) doubts.push(`The cover table names ${unknown.map((r) => r.name).join(', ')}, not found among the selling shareholders of the cover paragraph`);
      const matched = rows.filter((r) => r.costFrom === 'cover').length;
      notes.push(`Names, categories and shares offered: cover paragraph. Cost of acquisition: cover table on page ${cover.page.pageNo}, matched by name (${matched} of ${rows.length} selling shareholders are listed there)`);
    }
  } else {
    rows = cover!.rows.map((r) => ({
      key: nameKey(r.name), name: r.name, cat: r.category, shares: r.shares,
      size: r.shares === null && r.amount ? `Not stated; up to ${r.amount}` : null,
      cost: r.cost, costFrom: r.cost ? 'cover' : null,
    }));
    if (rows.some((r) => r.size)) notes.push('The offer document states this offer for sale as an amount; the number of shares depends on the final price');
    if (cover!.partial) doubts.push(`The cover table lists ${rows.length} selling shareholders and refers to another section for the complete list; the others are not in this table`);
  }

  // costs the cover table does not give: the table of average cost of acquisition, by name
  const costPages: ParsedPage[] = [];
  if (rows.some((r) => r.cost === null)) {
    for (const t of readCostTables(pagesIn(P, CH.capitalOrSummary))) {
      const by = new Map(t.rows.map((x) => [x.key, x]));
      const fill = rows.filter((r) => r.cost === null && by.get(r.key)?.cost);
      if (!fill.length) continue;
      const both = rows.filter((r) => r.costFrom === 'cover' && by.get(r.key)?.cost);
      const differ = both.filter((r) => !sameCost(r.cost!, by.get(r.key)!.cost!));
      if (differ.length) {
        doubts.push(`The table of average cost of acquisition on page ${t.page.pageNo} gives a different cost from the cover table for ${differ.map((r) => `${r.name} (${by.get(r.key)!.cost} against ${r.cost})`).join(', ')}; it was not used`);
        continue;
      }
      for (const r of fill) {
        const x = by.get(r.key)!;
        r.cost = x.cost;
        r.costFrom = 'body';
        if (para) r.name = x.name;
      }
      costPages.push(t.page);
      notes.push(
        `Cost of acquisition of ${fill.map((r) => r.name).join('; ')}: table of average cost of acquisition on page ${t.page.pageNo}, matched by name` +
          (both.length ? `; that table agrees with the cover table on all ${both.length} selling shareholders both list` : '; no selling shareholder is in both tables, so the two could not be compared'),
      );
      if (t.doubts.length) doubts.push(...t.doubts);
    }
  }
  const noCost = rows.filter((r) => r.cost === null);
  if (noCost.length) notes.push(`No cost of acquisition read for ${noCost.map((r) => r.name).join('; ')}`);

  const table: TableValue = { columns: SELLER_COLUMNS, rows: rows.map((r) => [r.name, r.cat, r.shares ?? r.size, r.cost]) };
  const sizeOf = (r: Row) => (r.shares !== null ? r.shares.toLocaleString('en-IN') : r.size ?? 'shares not stated');
  const allNotes = [...notes, ...doubts];
  const promoters = rows.filter((r) => r.cat === 'Promoter' || r.cat === 'Promoter group');
  if (para) {
    const h = para.hit;
    // where the paragraph states the total first, totals only if the rows read add up to it
    const paraSum = rows.reduce((s, r) => s + r.shares!, 0);
    if (para.total !== null && para.total !== paraSum) {
      doubts.push(`The ${rows.length} selling shareholders read from the cover paragraph add up to ${paraSum.toLocaleString('en-IN')} shares against an offer for sale of up to ${para.total.toLocaleString('en-IN')} shares stated in the same sentence`);
      addHit(ctx, 'issue.sellingShareholders', table, h, 0.7, { basedOn: costPages, raw: `${rows.length} selling shareholders`, notes: [...notes, ...doubts] });
      noteUnread(ctx, ['issue.ofsShares', 'cap.promoterOfsShares'], `Cover paragraph of selling shareholders on page ${h.page.pageNo}: the ${rows.length} rows read add up to ${paraSum.toLocaleString('en-IN')} shares, not the ${para.total.toLocaleString('en-IN')} offered for sale; no total is taken from it.`);
      return;
    }
    addHit(ctx, 'issue.sellingShareholders', table, h, doubts.length ? 0.7 : 0.9, {
      basedOn: costPages,
      raw: `${rows.length} selling shareholders`,
      excerpt: `Cover page: offer for sale by ${rows.length} selling shareholders (${para.rows.map((r) => `${r.name} ${r.shares.toLocaleString('en-IN')}`).slice(0, 4).join('; ')}; ...)`,
      notes: allNotes.length ? allNotes : undefined,
    });
    addHit(ctx, 'cap.promoterOfsShares', promoters.reduce((s, r) => s + r.shares!, 0), h, 0.9, {
      method: 'derived-in-source',
      raw: promoters.map((r) => r.shares).join(' + '),
      excerpt: `Promoter and promoter group selling shareholders: ${para.rows
        .filter((r) => r.cat.startsWith('Promoter'))
        .map((r) => `${r.name} up to ${r.shares.toLocaleString('en-IN')}`)
        .join('; ')}`,
      notes: ['Sum of shares offered by promoter and promoter group selling shareholders'],
    });
    addHit(ctx, 'issue.ofsShares', rows.reduce((s, r) => s + r.shares!, 0), h, 0.9, {
      method: 'derived-in-source',
      raw: `${rows.length} selling shareholders`,
      notes: ['Sum of shares offered by each selling shareholder on the cover page'],
    });
    return;
  }
  const c = cover!;
  const at = { page: c.page, bbox: lineBox(c.lines), locator: 'Cover page: details of the selling shareholders' };
  add(ctx, 'issue.sellingShareholders', table, {
    ...at,
    raw: `${rows.length} selling shareholder${rows.length > 1 ? 's' : ''}`,
    excerpt: `Cover table: ${rows.map((r) => `${r.name} (${r.cat}), ${sizeOf(r)}, cost of acquisition ${r.cost ?? 'not stated'}`).slice(0, 4).join('; ')}${rows.length > 4 ? '; ...' : ''}`,
    confidence: doubts.length ? 0.7 : confidenceForPage(c.page, 0.9),
    method: 'table',
    notes: allNotes.length ? allNotes : undefined,
    basedOn: costPages,
  });
  // totals only where the table is complete and states every count
  if (c.partial || rows.some((r) => r.shares === null)) return;
  // and only where the rows add up to the offer for sale the document states: a sum that falls
  // short of it means a row was not read (the table went on where this reading stopped)
  const stated = statedOfsShares(ctx);
  const sum = rows.reduce((s, r) => s + r.shares!, 0);
  if (stated && stated.shares !== sum) {
    noteUnread(
      ctx,
      ['issue.ofsShares', 'cap.promoterOfsShares'],
      `Cover table of selling shareholders: the ${rows.length} rows read add up to ${sum.toLocaleString('en-IN')} shares against an offer for sale of up to ${stated.shares.toLocaleString('en-IN')} shares stated on page ${stated.page}; the table was not read in full, so no total is taken from it.`,
    );
    return;
  }
  add(ctx, 'cap.promoterOfsShares', promoters.reduce((s, r) => s + r.shares!, 0), {
    ...at,
    raw: promoters.length ? promoters.map((r) => r.shares).join(' + ') : 'no promoter selling shareholder',
    excerpt: promoters.length
      ? `Promoter and promoter group selling shareholders: ${promoters.map((r) => `${r.name} up to ${r.shares!.toLocaleString('en-IN')}`).join('; ')}`
      : `Selling shareholders: ${rows.map((r) => `${r.name} (${r.cat})`).join('; ')}; none is a promoter or promoter group member`,
    confidence: doubts.length ? 0.7 : confidenceForPage(c.page, 0.9),
    method: 'derived-in-source',
    notes: ['Sum of shares offered by promoter and promoter group selling shareholders in the cover table'],
  });
  add(ctx, 'issue.ofsShares', rows.reduce((s, r) => s + r.shares!, 0), {
    ...at,
    raw: `${rows.length} selling shareholder${rows.length > 1 ? 's' : ''}`,
    excerpt: `Cover table: ${rows.map((r) => `${r.name} up to ${r.shares!.toLocaleString('en-IN')}`).slice(0, 4).join('; ')}${rows.length > 4 ? '; ...' : ''}`,
    confidence: doubts.length ? 0.7 : confidenceForPage(c.page, 0.9),
    method: 'derived-in-source',
    notes: ['Sum of shares offered by each selling shareholder in the cover table'],
  });
}

/** The number of shares offered for sale as the cover sentence states it, else as "The Offer" chapter does. */
function statedOfsShares(ctx: ExtractContext): { shares: number; page: number } | null {
  const h =
    firstFlat(ctx.parsed, /OFFER FOR SALE OF UP ?TO ([\d,]{5,}) EQUITY SHARES/i, COVER) ??
    firstFlat(ctx.parsed, /Offer for Sale\s*(?:(?:\(\d{1,2}\)|[*#^†]+)\s*){0,4}Up ?to ([\d,]{5,})\s*(?:\(\d\)|[*#^†]+)?\s*Equity Shares/i, CH.theOffer);
  const shares = h ? intOf(h.match[1]) : null;
  return h && shares ? { shares, page: h.page.pageNo } : null;
}

// ---------------------------------------------------------------------------
// The Offer, capital structure, objects
// ---------------------------------------------------------------------------

/**
 * An issue the chapter splits into the market maker reservation portion and the net issue to the
 * public, the two adding up to the whole issue, keeps no shares for employees: the employee
 * reservation is zero, as the document's own split shows. Nothing is recorded where the parts do
 * not add up, or where any of the three counts is not read.
 */
function noEmployeePortion(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = CH.theOffer;
  const MARK = String.raw`\s*(?:(?:\(\d{1,2}\)|[*#^†]+)\s*){0,3}`;
  const whole = firstFlat(P, /\b(?:Issue|Offer) of up ?to ([\d,]{5,}) Equity Shares/i, S);
  const mm = firstFlat(P, new RegExp(String.raw`(?:Market Maker Reservation Portion|Reserved for (?:the )?Market Makers?)${MARK}(?:Up ?to )?([\d,]{4,})${MARK}Equity Shares`, 'i'), S);
  const net = firstFlat(P, new RegExp(String.raw`Net (?:Issue|Offer) to the Public${MARK}(?:Up ?to )?([\d,]{5,})${MARK}Equity Shares`, 'i'), S);
  if (!whole || !mm || !net) return;
  const [w, m, n] = [intOf(whole.match[1]), intOf(mm.match[1]), intOf(net.match[1])];
  if (w === null || m === null || n === null || m + n !== w) return;
  const fmt = (x: number) => x.toLocaleString('en-IN');
  addHit(ctx, 'issue.employeeReservationShares', 0, whole, 0.9, {
    method: 'derived-in-source',
    raw: `${fmt(w)} = ${fmt(m)} + ${fmt(n)}`,
    excerpt: `The issue of up to ${fmt(w)} equity shares is the market maker reservation portion of ${fmt(m)} and the net issue to the public of ${fmt(n)}`,
    basedOn: [mm.page, net.page].filter((p) => p !== whole.page),
    notes: [`The chapter splits the issue into the market maker reservation portion and the net issue to the public, which add up to the whole issue; no shares are reserved for employees`],
  });
}

function theOffer(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = CH.theOffer;
  // "Offer for Sale(2) Up to 1,23,000 Equity Shares", "Offer for Sale Up to 14,20,500* Equity Shares":
  // a footnote mark before or after the number
  // (more than one mark too: "Offer for Sale(1) (2) Up to 71,00,000 Equity Shares")
  let h = firstFlat(P, /Offer for Sale\s*(?:(?:\(\d{1,2}\)|[*#^†]+)\s*){0,4}Up ?to ([\d,]+)\s*(?:\(\d\)|[*#^†]+)?\s*Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.ofsShares', intOf(h.match[1]), h, 0.97);
  else if (!ctx.out.some((c) => c.fieldKey === 'issue.ofsShares')) {
    // the count under its heading in the table of the cover
    const u = countUnderHeading(ctx, /^OFFER FOR SALE(?: SIZE)?$/i);
    if (u) addHit(ctx, 'issue.ofsShares', intOf(u.match[1]), { ...u, excerpt: `Details of the offer: offer for sale size - ${u.excerpt}` }, 0.93);
  }
  h = firstFlat(P, /Fresh Issue\s*(?:(?:\(\d{1,2}\)|[*#^†]+)\s*){0,4}Up ?to ([\d,]+)\s*(?:\(\d\)|[*#^†]+)?\s*Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.freshIssueShares', intOf(h.match[1]), h, 0.97);
  h = firstFlat(P, /Employee Reservation Portion\s*(?:\(\d\))*\s*Up to ([\d,]+) Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.employeeReservationShares', intOf(h.match[1]), h, 0.97);
  else noEmployeePortion(ctx);
  h = firstFlat(P, /Equity Shares outstanding prior to and after the (?:Offer|Issue)[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
  if (h) {
    addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
    addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.97, { notes: ['Offer for sale only: share count unchanged by the offer'] });
  } else {
    h = firstFlat(P, /Equity Shares outstanding prior to the (?:Offer|Issue)[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
    if (h) addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
    h = firstFlat(P, /Equity Shares outstanding after the (?:Offer|Issue)[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
    if (h) addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.97);
  }
  h = firstFlat(P, /Use of proceeds of the (?:Offer|Issue)\s+(.{20,220}?\.)/i, S);
  if (h) addHit(ctx, 'objects.summary', cleanProse(h.match[1]), h, 0.93);
}

function capitalStructure(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = CH.capitalStructure;
  // the share count may follow a row number ("1. 63,417,200"); it never starts inside another number
  // or follow the aggregate nominal value printed in the column beside it ("... BEFORE THE OFFER 775.52
  // 68,30,415 Equity Shares")
  let h = firstFlat(P, /PAID[- ]UP (?:EQUITY SHARE|EQUITY|SHARE) CAPITAL\s*#?\s*(?:BEFORE|PRIOR TO) THE (?:OFFER|ISSUE)\*?(?: AS ON (?:THE )?DATE OF THIS RED HERRING PROSPECTUS)?\s*(?:Equity Share capital comprising:?\s*)?(?:[A-H]\s+)?(?:\d{1,2}\.\s+|[\d,]+\.\d{2}\s+(?:-\s+)?)?(?<![\d,])([\d,]{7,}) Equity Shares/i, S);
  if (h) addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
  else {
    // the heading may not say "before the offer": "ISSUED, SUBSCRIBED AND PAID-UP SHARE CAPITAL" /
    // "Equity Shares comprising of:" / "6,34,17,200 Equity Shares of face value ₹ 5 each", in a table
    // whose later heading is the capital after the offer (never taken: its count does not follow the
    // heading directly, and a heading that says "after" or "post" is passed over)
    h = firstFlat(P, /ISSUED,? SUBSCRIBED AND PAID[- ]UP (?:EQUITY )?(?:SHARE )?CAPITAL(?!\s*(?:AFTER|POST|PRIOR|BEFORE))\s*[#*]?\s*(?:\(\d\)\s*)?(?:Equity Shares comprising(?: of)?\s*:?\s*)?(?<![\d,])([\d,]{7,}) Equity Shares/i, S);
    if (h) addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.95, { notes: ['Issued, subscribed and paid-up share capital as on the date of the offer document (the heading does not say "before the offer")'] });
  }
  // SME documents: "... PAID-UP EQUITY SHARE CAPITAL # AFTER THE ISSUE [●] - Up to 1,42,08,350 Equity Shares"
  h = firstFlat(P, /PAID[- ]UP (?:EQUITY SHARES? SHARE|EQUITY SHARE|EQUITY|SHARE) CAPITAL\s*#?\s*AFTER THE (?:OFFER|ISSUE)\*?\s*(?:\[\s*[●•]?\s*\]\s*-?\s*)?(?:Up ?to\s+)?(?:\d{1,2}\.\s+)?(?<![\d,])([\d,]{7,}) Equity Shares/i, S);
  if (h) addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.95);

  // shareholding pattern (category-wise)
  for (const page of pagesIn(P, S)) {
    if (!/shareholding pattern/i.test(page.text)) continue;
    const lines = page.lines;
    for (let i = 0; i < lines.length; i++) {
      // the figures of the row may stand a point or two below its label
      const next = lines[i + 1];
      const t = /^\(A\)\s+Promoters?\b[^\d]*$/i.test(lines[i].text) && next && lines[i].y - next.y < 6 ? `${lines[i].text.replace(/[*#\s]+$/, '')} ${next.text}` : lines[i].text;
      // "(A) Promoter & Promoter Group <holders> <shares> ... <%>": narrow columns wrap long
      // figures ("127,46" / "3,651"), so the first whole share count in the row is used
      const promRow = /^\(A\)\s+Promoters?\b(.*)$/i.exec(t);
      const toks = promRow ? promRow[1].replace(/^[\s&]*(?:and\b\s*)?(?:Promoter\s+Group\b)?/i, '').trim().split(/\s+/).slice(1) : [];
      const promShares = toks.find((x) => isWholeGroupedNumber(x) && x.replace(/,/g, '').length >= 7);
      const promPct = toks.find((x) => /^(?:\d{1,3}\.\d{2}|100)$/.test(x));
      if (promShares && promPct) {
        const box = lineBox(lines.slice(i, i + 3));
        add(ctx, 'cap.promoterPreShares', intOf(promShares), {
          raw: promShares, page, excerpt: `Shareholding pattern — (A) Promoters and Promoter Group: ${promShares} shares, ${promPct}%`, bbox: box,
          locator: 'Capital Structure: Our shareholding pattern', confidence: confidenceForPage(page, 0.96), method: 'table',
        });
        add(ctx, 'cap.promoterPrePct', +promPct, {
          raw: promPct, page, excerpt: `Shareholding pattern — (A) Promoters and Promoter Group: ${promPct}% of total shares`, bbox: box,
          locator: 'Capital Structure: Our shareholding pattern', confidence: confidenceForPage(page, 0.96), method: 'table', precision: 0.01,
        });
      }
    }
  }
  employeeTrustRow(ctx);
  shareholdingTotal(ctx);
  promoterTableTotal(ctx);
  // Some prospectuses state the Promoters' combined holding in prose before their build-up table:
  // "As on the date of this Red Herring Prospectus, our Promoters (collectively / in aggregate) hold
  //  1,23,45,678 equity shares ... equivalent to / constituting 61.25% of the issued, subscribed and
  //  paid-up equity share capital (of our Company on a fully diluted basis)"
  if (!ctx.out.some((c) => c.fieldKey === 'cap.promoterPrePct')) {
    const ph = firstFlat(
      P,
      /our Promoters\s+(?:(?:collectively|in\s+aggregate)\s+)?hold\s+(?:(?:collectively|in\s+aggregate)\s+)?([\d,]{7,})\s+equity shares[^.]{0,90}?(?:equivalent to|constituting)\s+(\d{1,3}\.\d{2})%\s+of\s+(?:the|our)\s+issued,?\s+subscribed and paid[- ]up equity share capital(?:\s+of\s+(?:our|the)\s+Company)?(\s+on\s+a\s+fully[- ]diluted\s+basis)?/i,
      S,
    );
    if (ph && isWholeGroupedNumber(ph.match[1])) {
      const fd = !!ph.match[3];
      addHit(ctx, 'cap.promoterPreShares', intOf(ph.match[1]), ph, 0.92, { method: 'pattern' });
      addHit(ctx, 'cap.promoterPrePct', +ph.match[2], ph, 0.92, {
        method: 'pattern',
        precision: 0.01,
        notes: fd ? ['Stated on a fully diluted basis in the prospectus (includes potential ESOP / convertible dilution)'] : undefined,
      });
    }
  }
  postIssueFromFreshIssue(ctx);
}

/** The row that closes the shareholding pattern: "Total", "Total (A+B+C)", "Total (A)+(B)+(C2)". Never the total of one category ("Total (A)"). */
const PATTERN_TOTAL = /^Total(?:\s*\(?\s*A\s*\)?\s*\+\s*\(?\s*B\s*\)?(?:\s*\+\s*\(?\s*C\d?\s*\)?)?\s*\)?)?$/i;
const HUNDRED_PER_CENT = /^100(?:\.0{1,2})?%?$/;

/**
 * All the shares before the offer, from the row that closes the shareholding pattern: a second
 * reading of the count the capital table gives. SEBI's format prints the count in several columns
 * of that row, with 100 per cent beside it. The columns are narrow and long figures wrap
 * ("150,116,7" over "00"), so a figure is taken only where it stands whole: a whole grouped number
 * of seven digits or more straight before the 100 per cent, with nothing carried on to the line
 * below it, and no figure in the row that begins with the same digits and goes on further. The row
 * is the one under the promoters' row "(A)" of the same table.
 */
export function shareholdingTotal(ctx: ExtractContext) {
  const digits = (t: string) => t.replace(/\D/g, '');
  for (const page of pagesIn(ctx.parsed, CH.capitalStructure)) {
    if (!/shareholding pattern/i.test(page.text)) continue;
    const L = page.lines;
    const a = L.findIndex((ln) => /^\(A\)\s+Promoters?\b/i.test(ln.text));
    if (a < 0) continue;
    for (let i = a + 1; i < L.length && i <= a + 40; i++) {
      // every figure of the row with its place: a cell may hold more than one
      const parts = L[i].cells.flatMap((c) => {
        const w = (c.x1 - c.x0) / Math.max(1, c.text.length);
        return [...c.text.matchAll(/\S+/g)].map((m) => ({ text: m[0], x0: c.x0 + m.index * w, x1: c.x0 + (m.index + m[0].length) * w }));
      });
      const firstFig = parts.findIndex((c) => /^(?:[\d,]+(?:\.\d+)?%?|[-–—])$/.test(c.text));
      if (firstFig < 1 || !PATTERN_TOTAL.test(parts.slice(0, firstFig).map((c) => c.text).join(' '))) continue;
      const figs = parts.slice(firstFig);
      // what a figure of this row carries on to the line below
      const below = L.slice(i + 1, i + 3)
        .filter((ln) => L[i].y - ln.y <= L[i].h * 2.2)
        .flatMap((ln) => ln.cells.filter((c) => /^[\d,.%]+$/.test(c.text.trim())));
      const carried = (c: { x0: number; x1: number }) => below.filter((b) => b.x0 < c.x1 && b.x1 > c.x0);
      const whole = figs.filter((c, k) => isWholeGroupedNumber(c.text) && digits(c.text).length >= 7 && HUNDRED_PER_CENT.test(figs[k + 1]?.text ?? '') && !carried(c).length);
      if (!whole.length) continue;
      const count = digits(whole[0].text);
      // one count: every whole figure before a 100 per cent is the same, and none in the row goes on further
      if (whole.some((c) => digits(c.text) !== count)) continue;
      if (figs.some((c) => /^[\d,]+$/.test(c.text) && digits(c.text).startsWith(count) && (digits(c.text).length > count.length || /,$/.test(c.text)))) continue;
      // The pattern prints the total number of shares held straight before the first percentage of
      // the row. A later 100 per cent may follow another figure (the shares that convertible
      // securities would give stand before "% assuming full conversion"), so the figure before the
      // first one has to be the count itself, or the piece of it a narrow column leaves on this
      // line with the rest of its digits straight below.
      const lead = figs[figs.findIndex((c, k) => k >= 1 && HUNDRED_PER_CENT.test(c.text)) - 1];
      const spelled = lead === whole[0] ? count : /^[\d,]+$/.test(lead.text) ? digits(lead.text) + carried(lead).map((b) => digits(b.text)).join('') : '';
      if (spelled !== count) continue;
      add(ctx, 'cap.preIssueShares', intOf(whole[0].text), {
        raw: whole[0].text,
        page,
        excerpt: `Shareholding pattern — Total: ${whole[0].text} shares, 100% of the shares before the offer`,
        bbox: lineBox([L[i]]),
        locator: 'Capital Structure: Our shareholding pattern',
        confidence: confidenceForPage(page, 0.94),
        method: 'table',
        notes: ['The total of the shareholding pattern: all the shares held before the offer'],
      });
      return;
    }
  }
}

/**
 * SME offer documents often leave the post-issue line blank ("[●] Equity Shares", to be filled in
 * once the price is fixed) even when the fresh issue is a fixed number of shares. The post-issue
 * count is then the pre-issue count plus the fresh issue (shares sold in an offer for sale already
 * exist, so they do not add to it). Read only when the document states both counts and no
 * post-issue count of its own.
 */
function postIssueFromFreshIssue(ctx: ExtractContext) {
  const own = (key: string) => ctx.out.filter((c) => c.fieldKey === key && c.citation.docId === ctx.doc.docId);
  if (own('cap.postIssueShares').length) return;
  const pre = own('cap.preIssueShares')[0];
  const fresh = own('issue.freshIssueShares').find((c) => typeof c.value === 'number' && c.value > 0);
  if (!pre || !fresh || typeof pre.value !== 'number' || typeof fresh.value !== 'number') return;
  const page = ctx.parsed.pages.find((p) => p.pageNo === pre.citation.page) ?? null;
  const n = (v: number) => v.toLocaleString('en-IN');
  add(ctx, 'cap.postIssueShares', pre.value + fresh.value, {
    raw: `${n(pre.value)} + ${n(fresh.value)}`,
    page,
    excerpt: `${n(pre.value)} equity shares before the issue (page ${pre.citation.page}) plus the fresh issue of up to ${n(fresh.value)} equity shares (page ${fresh.citation.page})`,
    bbox: pre.citation.bbox,
    locator: 'Capital Structure: before the issue, plus the fresh issue',
    confidence: 0.9,
    method: 'derived-in-source',
    derivedFrom: ['cap.preIssueShares', 'issue.freshIssueShares'],
    basedOn: [pre, fresh],
    notes: ['The document leaves the post-issue line blank; this is the pre-issue count plus the fresh issue, so it assumes the fresh issue is taken up in full.'],
  });
}

/**
 * Shares held by employee trusts: row (C2), or (2) under "(C) Non-Promoter-Non-Public", of the
 * shareholding pattern. The first figure of the row is the number of holders; the count is the
 * largest whole figure after it (narrow columns wrap long figures over two lines, and a figure
 * with its remainder on the line below is not whole). A row of dashes or zeros means no shares.
 */
export function employeeTrustRow(ctx: ExtractContext) {
  const NONE = /^(?:[-–—]|0(?:\.0+)?|Nil|N\.?A\.?)$/i;
  const NUMERIC = /^[\d,]+(?:\.\d+)?$/;
  for (const page of pagesIn(ctx.parsed, CH.capitalStructure)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      if (!/^\(?(?:C\s?2|2)\)\s+Shares\s+held\b/i.test(L[i].text)) continue;
      // the rest of the row: lines below it up to the next row
      let end = i + 1;
      while (end < L.length && end < i + 5 && !/^(?:\(|Total\b|Note\b|[*#^])/i.test(L[end].text.trim())) end++;
      const row = L.slice(i, end);
      const figs = L[i].cells.filter((c) => NONE.test(c.text.trim()) || NUMERIC.test(c.text.trim()));
      if (figs.length < 3) continue;
      const labelRight = figs[0].x0 - 1;
      const label = row
        .map((ln) => ln.cells.filter((c) => c.x1 <= labelRight).map((c) => c.text.trim()).join(' '))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!/Employee/i.test(label)) continue;
      // a figure is whole when nothing of it continues on the line below
      const below = row.slice(1).flatMap((ln) => ln.cells.filter((c) => c.x0 > labelRight && /^[\d,]+$/.test(c.text.trim())));
      const whole = figs.slice(1).filter((c) => isWholeGroupedNumber(c.text) && !below.some((b) => b.x0 < c.x1 && b.x1 > c.x0));
      const at = { page, bbox: lineBox(row), locator: 'Capital Structure: Our shareholding pattern', method: 'table' as const };
      if (figs.every((c) => NONE.test(c.text.trim()))) {
        add(ctx, 'cap.nonPublicOtherShares', 0, { ...at, raw: figs[1].text.trim(), excerpt: `Shareholding pattern — ${label}: ${figs.slice(0, 4).map((c) => c.text.trim()).join(' ')} ... (no shares)`, confidence: confidenceForPage(page, 0.92), notes: ['The row shows no shares held by employee trusts'] });
        return;
      }
      if (whole.length) {
        const best = whole.reduce((a, b) => (intOf(b.text)! > intOf(a.text)! ? b : a));
        add(ctx, 'cap.nonPublicOtherShares', intOf(best.text), { ...at, raw: best.text.trim(), excerpt: `Shareholding pattern — ${label}: ${best.text.trim()}`, confidence: confidenceForPage(page, 0.95) });
        return;
      }
    }
  }
}

/**
 * Second source for the promoter holding: the total of the "Shareholding of our Promoters and
 * members of our Promoter Group" table, used only when that total covers the promoters and the
 * promoter group and nothing else ("Total", "Total (A + B)"). Sub-totals ("Total (A)") are passed
 * over; a wider total ("Total (A+B+C+D)", with directors and key managers) ends the search.
 */
/**
 * The text of a table row whose cells sit on more than one line: figures centred against a cell that
 * wraps ("1,26,40,500 100%" half a line below "Total (A) + (B)", because the post-issue count wraps
 * as "1,26,40,50" over "0"). Lines just below that hold only figures are taken into the row, and
 * cells in one column are joined top to bottom.
 */
function wrappedRowText(lines: Line[], i: number): string {
  const parts = [lines[i]];
  for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
    const ln = lines[j];
    if (parts[parts.length - 1].y - ln.y >= Math.max(lines[i].h, 6)) break;
    if (!/^[\d(][\d,.%()*\s-]*$/.test(ln.text.trim())) break;
    parts.push(ln);
  }
  if (parts.length === 1) return lines[i].text.trim();
  const cols: { x0: number; x1: number; items: { text: string; y: number }[] }[] = [];
  for (const c of parts.flatMap((l) => l.cells.map((x) => ({ x0: x.x0, x1: x.x1, text: x.text.trim(), y: l.y }))).sort((a, b) => a.x0 - b.x0)) {
    const col = cols.find((k) => c.x0 < k.x1 - 1 && c.x1 > k.x0 + 1);
    if (col) {
      col.items.push(c);
      col.x0 = Math.min(col.x0, c.x0);
      col.x1 = Math.max(col.x1, c.x1);
    } else cols.push({ x0: c.x0, x1: c.x1, items: [c] });
  }
  return cols.map((k) => k.items.sort((a, b) => b.y - a.y).map((x) => x.text).join('')).join(' ');
}

function promoterTableTotal(ctx: ExtractContext) {
  let seen = false;
  let seenGroup = false;
  let pagesAfter = 0;
  for (const page of pagesIn(ctx.parsed, CH.capitalStructure)) {
    if (seen && ++pagesAfter > 3) seen = false;
    for (let i = 0; i < page.lines.length; i++) {
      const t = page.lines[i].text.trim();
      // Sub-heading under "Promoters and Promoter Group" that narrows the table to Promoters alone:
      // e.g. "(i) Equity Shareholding of the Promoters"
      if (seen && /^(?:\(?(?:[ivx]{1,5}|[a-h]|\d{1,2})[.)]\s*)(?:Equity\s+)?Shareholding\s+of\s+(?:the|our)\s+Promoters?\s*$/i.test(t)) {
        seenGroup = false;
        pagesAfter = 0;
        continue;
      }
      // "4. Shareholding of our Promoters", "(iv) Shareholding of our Promoters and Promoter Group",
      // "9. The shareholding pattern of our Promoter and Promoters' Group and public before and after the Offer:"
      // a later heading of the kind starts afresh: the build-up of each promoter's shares comes before the table
      if (/^(?:\(?(?:\d{1,2}|[ivx]{1,5}|[a-h])[.)]\s*)?(?:Details of (?:the )?)?(?:Pre(?:[- ](?:Issue|Offer))?[- ]and[- ]Post[- ](?:Issue|Offer) )?(?:The )?Shareholding (?:pattern )?of (?:(?:our|the) )?Promoters?\b/i.test(t)) {
        seen = true;
        seenGroup = /promoter\s*group|promoters['’]?\s*group/i.test(t);
        pagesAfter = 0;
        continue;
      }
      if (!seen) continue;
      if (!/^(?:Grand\s+)?Total\b/i.test(t)) continue;
      const row = wrappedRowText(page.lines, i);
      if (/^Total\s*(?:\(\s*[A-Z]\s*\)|[–-]\s*[A-Z])\s(?!\s*\+)/i.test(t)) continue; // a sub-total of one group ("Total (A)", "Total – A"), not "Total (A) + (B)"
      // the total of a table with no percentage column (the build-up of a promoter's shares, printed
      // under the same heading before the shareholding table) is not the shareholding total
      if (!/\s(?:\d{1,3}\.\d{2}%?|100%)(?:\s|$)/.test(row)) continue;
      // Avoid overwriting/conflicting with SEBI Shareholding Pattern Table (A) Promoters and Promoter Group
      // when this sub-table lists Promoters alone (without Promoter Group).
      const hasPatternA = ctx.out.some((c) => c.fieldKey === 'cap.promoterPrePct' && /Shareholding pattern — \(A\) Promoters and Promoter Group/i.test(c.citation?.excerpt ?? ''));
      if (hasPatternA && !seenGroup && !/promoter\s*group/i.test(row)) return;
      // the percentage with two decimals, or a whole "100%"
      const m = /^(?:Grand\s+)?Total(?:\s*\(\s*(?:C\s*=\s*)?A\s*\)?\s*\+\s*\(?\s*B\s*\))?(?: (?:shareholding of )?(?:the )?Promoters?\s*(?:&|and)\s*Promoter Group(?: Shareholding)?)?\s+([\d,]{7,})\s+(\d{1,3}\.\d{2}|100(?=%))%?(?:\s|$)/i.exec(row);
      // the running total of one promoter's own shares (a row for each allotment and transfer), or of the
      // promoters without their group: below the holding the shareholding pattern gives for them all
      const inPattern = ctx.out.find((c) => c.fieldKey === 'cap.promoterPreShares' && c.citation.locator === 'Capital Structure: Our shareholding pattern')?.value;
      if (m && typeof inPattern === 'number' && intOf(m[1])! < inPattern) continue;
      const rowsAbove = page.lines.slice(Math.max(0, i - 30), i).map((l) => l.text);
      if (inPattern === undefined && rowsAbove.filter((x) => /\b(?:transfer(?:red)? (?:from|to)|allotment|bonus issue|sub-?division)\b/i.test(x)).length >= 2) continue;
      if (m && isWholeGroupedNumber(m[1])) {
        const box = lineBox([page.lines[i]]);
        const locator = 'Capital Structure: shareholding of our Promoters and Promoter Group';
        const above = page.lines.slice(Math.max(0, i - 30), i).map((l) => l.text).join(' ').replace(/\s+/g, ' ');
        // the total of the promoters alone, without their group: "our Promoters hold 10,67,79,804 Equity Shares"
        if (new RegExp(`our Promoters?(?: collectively| together)? holds? (?:an aggregate of )?${m[1]}\\b`, 'i').test(above)) return;
        // a percentage of the fully diluted capital counts options not yet exercised: where the shareholding pattern gives the holding, that is used
        const diluted = /fully[\s-]+diluted/i.test(above);
        add(ctx, 'cap.promoterPreShares', intOf(m[1]), { raw: m[1], page, excerpt: `Shareholding of our Promoters and Promoter Group — ${row}`, bbox: box, locator, confidence: confidenceForPage(page, 0.9), method: 'table' });
        const only = !ctx.out.some((c) => c.fieldKey === 'cap.promoterPrePct');
        if (!diluted || only) add(ctx, 'cap.promoterPrePct', +m[2], { raw: m[2], page, excerpt: `Shareholding of our Promoters and Promoter Group — ${row}`, bbox: box, locator, confidence: confidenceForPage(page, 0.9), method: 'table', precision: 0.01, notes: diluted ? ['A share of the fully diluted capital, which counts options not yet exercised'] : undefined });
      }
      // a total of one promoter's build-up; a wider total, with others than the group, ends the search
      if ((m && isWholeGroupedNumber(m[1])) || /^Total\b[^\d]*\+\s*\(?\s*C/i.test(row)) return;
    }
  }
}

/** SME issues: the market maker and the shares reserved for it (definitions, capital structure). */
function marketMaker(ctx: ExtractContext) {
  const P = ctx.parsed;
  const name =
    firstFlat(P, /\bMarket Maker\s+(?:The )?Market Maker (?:to|of) (?:the|this) (?:Issue|Offer),?\s+(?:in this case\s+)?being\s+([A-Z][A-Za-z&.'\- ]*?\b(?:Limited|Ltd\.?))/) ??
    firstFlat(P, /\bMarket Maker (?:to|of) the (?:Issue|Offer)\s*[:\-–]\s*([A-Z][A-Za-z&.'\- ]*?\b(?:Limited|Ltd\.?))/) ??
    // "... a Market Making Agreement dated October 30, 2026, with the following Market Maker, duly
    // registered with NSE Emerge to fulfil the obligations of Market Making: Harbour Equity Broking Limited"
    firstFlat(P, /\bMarket Making Agreement dated [A-Z][a-z]+ \d{1,2},? \d{4},? with the following Market Maker\b[^:]{0,140}:\s*([A-Z][A-Za-z&.'\- ]*?\b(?:Limited|Ltd\.?))/) ??
    // the definitions table, a line of its own: "Market Maker A. B. Stockholding (P) Limited."
    first(P, /^(?:Designated\s+)?Market Maker\s+([A-Z][A-Za-z&.'\-() ]{2,80}?\b(?:Limited|Ltd\.?))\.?\s*$/m, CH.definitions) ??
    // "reserved for subscription by the Market Maker, <Name Limited>."
    firstFlat(P, /reserved for subscription by the Market Maker,\s*([A-Z][A-Za-z&.'\- ]*?\b(?:Limited|Ltd\.?))/i, CH.definitions);
  if (name) addHit(ctx, 'issue.marketMaker', name.match[1].replace(/\s+/g, ' ').trim(), name, 0.93);
  const res =
    firstFlat(P, /Market Maker Reservation(?: Portion)?\s+(?:The )?reserved portion of (?:up ?to )?([\d,]+) Equity Shares/i) ??
    firstFlat(P, /(?:Up ?to )?([\d,]{5,}) Equity Shares[^.]{0,120}?reserved as (?:the )?Market Maker Portion/i, CH.capitalStructure) ??
    firstFlat(P, /Market Maker Reservation Portion\s+Up ?to ([\d,]{5,}) Equity Shares/i, CH.theOffer);
  if (res) addHit(ctx, 'issue.marketMakerShares', intOf(res.match[1]), res, 0.93);
}

/**
 * The objects as the chapter lists them: a sentence that ends in a colon ("We propose to utilise the Net
 * Proceeds towards funding the following objects:") and the numbered lines under it. A line with no
 * number carries on the object above it where it stands under that object's words.
 */
function listedObjects(pages: ParsedPage[]): { items: string[]; page: ParsedPage; lines: Line[]; lead: string } | null {
  const ITEM = /^\(?(?:\d{1,2}|[a-h]|[ivx]{1,4})[.)]\s*/i;
  for (const page of pages.slice(0, 3)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      if (!/:\s*[-–—]?$/.test(L[i].text.trim())) continue;
      const lead = `${i > 1 ? L[i - 2].text : ''} ${i ? L[i - 1].text : ''} ${L[i].text}`.replace(/\s+/g, ' ').trim();
      if (!/\bproceeds\b/i.test(lead) || !/\butili[sz]|\btowards\b|\bto meet\b/i.test(lead) || !/\b(?:objects?|purposes?)\b[^.]{0,70}:\s*[-–—]?$/i.test(lead)) continue;
      const items: string[] = [];
      const used: Line[] = [];
      let textX = 0;
      for (let j = i + 1; j < L.length; j++) {
        const t = L[j].text.trim();
        const apart = L[j].cells.length >= 2 && ITEM.test(`${L[j].cells[0].text.trim()} `) && !/\s/.test(L[j].cells[0].text.trim());
        if (ITEM.test(t) && t.replace(ITEM, '').length > 3) {
          items.push(t.replace(ITEM, ''));
          textX = apart ? L[j].cells[1].x0 : L[j].x0 + 8;
        } else if (items.length && L[j].x0 >= textX - 4 && !/^\(?(?:collectively|in addition|the above|we )/i.test(t)) items[items.length - 1] += ` ${t}`;
        else break;
        used.push(L[j]);
      }
      if (items.length) return { items: items.map((x) => cleanProse(x).replace(/[;,.]?\s*(?:and)?\s*$/i, '').trim()), page, lines: [L[i], ...used], lead };
    }
  }
  return null;
}

function objects(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = CH.objects;
  const h =
    firstFlat(P, /(The objects of the Offer are[^.]{10,400}\.)/i, S) ??
    // a numbered list of objects: "... towards funding the following objects: 1. ...; 2. ...; and 5. General Corporate Purposes."
    firstFlat(P, /((?:Our Company|We) proposes? to utili[sz]e the Net Proceeds[^.:]{0,160}:\s*(?:1\.|\(?i\)|\(?a\))\s.{20,900}?\.)(?=\s+(?:\(collectively|In addition|Further|The main objects|Our Company))/i, S) ??
    // NBFC / MFI / Bank single-object augmentation prose: "... towards augmenting our Company's Tier I capital base ..."
    firstFlat(P, /((?:Our Company|We) proposes? to utili[sz]e the Net Proceeds(?: from the Fresh Issue)? towards augmenting (?:our|the)(?: Company['’]s)? Tier[- ]?(?:I|1) capital base[^.]{0,240}\.)/i, S);
  const listed = h ? null : listedObjects(pagesIn(P, S));
  if (h) addHit(ctx, 'objects.summary', cleanProse(h.match[1]), h, 0.95);
  else if (listed)
    add(ctx, 'objects.summary', `The net proceeds are to be used for: ${listed.items.join('; ')}.`, {
      raw: listed.lines.map((l) => l.text).join(' ').slice(0, 600),
      page: listed.page,
      excerpt: listed.items.join('; '),
      bbox: lineBox(listed.lines),
      locator: 'Objects of the Issue: the list of objects',
      confidence: confidenceForPage(listed.page, 0.93),
      method: 'pattern',
    });
  // fresh issue: the table of objects and amounts under "Utilisation of Net Proceeds"
  let t = readProceedsTable(pagesIn(P, S));
  // an amount above the whole fresh issue is the cost of a project, part of it paid from elsewhere
  const gross = firstFlat(P, /Gross proceeds (?:from|of) the (?:Fresh )?(?:Issue|Offer)\s*[*#^]*\s*(?:Up ?to )?(?:₹ ?)?([\d,]+\.\d+)/i, S);
  if (t && gross && t.rows.some((r) => r.amount !== null && r.amount > parseNumber(gross.match[1]).value!)) {
    noteUnread(ctx, ['objects.freshIssueUse'], `The table of the use of proceeds on page ${t.page.pageNo} gives amounts above the gross proceeds (${gross.match[1]}): the total cost of the objects, not what the issue pays for. It is not used.`);
    t = null;
  }
  const noProceeds = () => {
    // an offer for sale alone, with no sentence on its objects
    if (ctx.out.some((c) => c.fieldKey === 'objects.summary')) return;
    const none = firstFlat(P, /(Our Company will not receive any (?:portion of the )?proceeds (?:from|of) the Offer[^.]{0,200}\.)/i, S);
    if (none) addHit(ctx, 'objects.summary', cleanProse(none.match[1]), none, 0.95);
  };
  if (!t) {
    noProceeds();
    const tierH = firstFlat(P, /((?:Our Company|We) proposes? to utili[sz]e the Net Proceeds(?: from the Fresh Issue)? towards augmenting (?:our|the)(?: Company['’]s)? Tier[- ]?(?:I|1) capital base[^.]{0,240}\.)/i, S);
    if (tierH) {
      noteAbsent(ctx, ['objects.freshIssueUse'], `Single-object augmentation of Tier I capital base — no breakdown table in the Objects chapter (${ctx.doc.fileName}, page ${tierH.page.printedPage ?? tierH.page.pageNo}).`);
    }
    return;
  }
  // a chapter that names its objects only in that table ("... in the following manner:"): the
  // summary lists them, as the table names them
  if (!h && !listed && t.rows.length && !t.doubts.length) {
    const names = t.rows.map((r) => cleanProse(r.object).replace(/^(?:\(?\d{1,2}[.)]|\(?[ivx]{1,4}\)|[a-h]\))\s*/i, '').replace(/[.;,\s]+$/, ''));
    add(ctx, 'objects.summary', `The net proceeds are to be used for: ${names.join('; ')}.`, {
      raw: `${t.rows.length} objects`,
      page: t.page,
      excerpt: names.join('; '),
      bbox: lineBox(t.lines),
      locator: 'Objects of the Issue: utilisation of net proceeds (objects named in the table)',
      confidence: confidenceForPage(t.page, 0.88),
      method: 'derived-in-source',
      notes: ['The chapter has no sentence that sums up the objects; this lists the objects named in its table of utilisation of net proceeds'],
    });
  }
  noProceeds();
  const unit = t.unit ?? documentScale(ctx).toLowerCase();
  const stated = t.rows.filter((r) => r.amount !== null);
  const blank = t.rows.length - stated.length;
  // where every amount is printed as a ceiling the heading says so; else the cell does
  const allUpTo = stated.length > 0 && stated.every((r) => r.upTo);
  const amountText = (r: (typeof t.rows)[number]) => `${r.upTo ? 'up to ' : ''}${r.amount!.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const table: TableValue = {
    columns: ['Object', `${allUpTo ? 'Amount, up to' : 'Amount'} (₹ ${unit})`],
    rows: t.rows.map((r) => [r.object, r.amount === null ? 'Left blank in the RHP' : r.upTo && !allUpTo ? `Up to ${amountText({ ...r, upTo: false })}` : r.amount]),
  };
  const notes = [`Amount column as printed: ${t.heading}`];
  if (blank) notes.push(`${blank} of ${t.rows.length} amounts ${blank === 1 ? 'is' : 'are'} left blank ([●]) in the RHP, to be filled in at the prospectus stage`);
  add(ctx, 'objects.freshIssueUse', table, {
    raw: `${t.rows.length} objects`,
    page: t.page,
    excerpt: t.rows.map((r) => `${r.object}: ${r.amount === null ? '[●]' : `${amountText(r)} ${unit}`}`).join('; '),
    bbox: lineBox(t.lines),
    locator: 'Objects of the Offer: utilisation of net proceeds',
    confidence: t.doubts.length ? 0.7 : confidenceForPage(t.page, 0.88),
    method: 'table',
    notes: [...notes, ...t.doubts],
  });
}

// ---------------------------------------------------------------------------
// Bid/offer programme, rating, business, risks, contingent liabilities, litigation
// ---------------------------------------------------------------------------

function programme(ctx: ExtractContext) {
  const P = ctx.parsed;
  const PROG_DATE = String.raw`((?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+)?[A-Za-z]+,?\s+\d{1,2},?\s+\d{4})`;
  const PROG_MARK = String.raw`\s*(?:\(\d\)|[*#^†]+)*\s*:?\s*`;
  const PROG_MARK_LINE = String.raw`[ \t]*(?:\(\d\)|[*#^†]+)*[ \t]*:?[ \t]*`;
  // Contradiction gate ("Solving vs Verifying"): emit both the terms chapter and cover page dates
  // whenever they disagree, turning silent issuer typos into explicit reviewer conflicts.
  const emitIfConflict = (key: string, termsHit: TextHit | null, coverHit: TextHit | null, conf: number) => {
    // "June, 26, 2026": a comma after the month is not part of the date
    const iso = (x: TextHit | null) => (x ? parseDate(x.match[1].replace(/([a-z]),(?=\s+\d{1,2},?\s)/i, '$1')) : null);
    const tIso = iso(termsHit);
    const cIso = iso(coverHit);
    if (termsHit) addHit(ctx, key, tIso, termsHit, conf);
    if (coverHit && cIso && cIso !== tIso) {
      addHit(ctx, key, cIso, coverHit, conf, tIso ? { notes: [`Contradicts the date on page ${termsHit!.page.pageNo} (${tIso}); check both pages`] } : undefined);
    }
  };
  // Only use same-line cover matches (not cross-line table headers that wrap into column 1)
  // when cross-checking against the Terms chapter; fall back to flat match only if Terms is absent.
  const coverDate = (lineRe: RegExp, flatRe: RegExp, hasTerms: boolean): TextHit | null => first(P, lineRe, COVER) ?? (hasTerms ? null : firstFlat(P, flatRe, COVER));
  const openTerms = firstFlat(P, new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID\/\s?(?:OFFER|ISSUE) OPENS ON${PROG_MARK}${PROG_DATE}${NOT_A_ROW}`, 'i'), CH.terms);
  emitIfConflict(
    'issue.openDate',
    openTerms,
    coverDate(
      new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID[ \t]*\/[ \t]*(?:OFFER|ISSUE) OPENS ON${PROG_MARK_LINE}${PROG_DATE}`, 'i'),
      new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID\s*\/\s*(?:OFFER|ISSUE) OPENS ON${PROG_MARK}${PROG_DATE}${NOT_A_ROW}`, 'i'),
      !!openTerms,
    ),
    0.97,
  );
  const closeTerms = firstFlat(P, new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID\/\s?(?:OFFER|ISSUE) CLOSES ON${PROG_MARK}${PROG_DATE}${NOT_A_ROW}`, 'i'), CH.terms);
  emitIfConflict(
    'issue.closeDate',
    closeTerms,
    coverDate(
      new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID[ \t]*\/[ \t]*(?:OFFER|ISSUE) CLOSES ON${PROG_MARK_LINE}${PROG_DATE}`, 'i'),
      new RegExp(String.raw`(?<!ANCHOR\s+(?:INVESTORS?\s+)?)BID\s*\/\s*(?:OFFER|ISSUE) CLOSES ON${PROG_MARK}${PROG_DATE}${NOT_A_ROW}`, 'i'),
      !!closeTerms,
    ),
    0.97,
  );
  // the programme box on the cover, the date in the cell under or beside its label, its weekday
  // checked, where neither the terms of the offer nor a line of the cover gave the date
  for (const [id, what, label] of [
    ['issue.openDate', 'bid/offer opening date', /^BID\s?\/\s?(?:OFFER|ISSUE)\s+OPENS(?:\s+ON)?\b/i],
    ['issue.closeDate', 'bid/offer closing date', /^BID\s?\/\s?(?:OFFER|ISSUE)\s+CLOSES(?:\s+ON)?\b/i],
  ] as const) {
    if (ctx.out.some((c) => c.fieldKey === id)) continue;
    const b = programmeBoxDate(ctx, label);
    if (b)
      add(ctx, id, b.iso, {
        raw: b.text,
        page: b.page,
        excerpt: `Cover page, bid/offer programme: ${what} - ${b.text}`,
        bbox: lineBox(b.lines),
        locator: 'Cover page: bid/offer programme',
        confidence: confidenceForPage(b.page, 0.94),
        method: 'table',
        notes: ['Weekday matches the date'],
      });
  }
  // else as the cover or the general information prints it, with no weekday or with the day as "4th"
  const MARKS = String.raw`(?:\s|:|\(\d\)|[*#^†])*`;
  const ANY_DATE = String.raw`((?:${WEEKDAY_WORD},?\s+)?${MONTH_WORD}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})`;
  const plain = (text: string) => parseDate(text.replace(new RegExp(`^${WEEKDAY_WORD},?\\s+`, 'i'), '').replace(/(\d)(?:st|nd|rd|th)\b/i, '$1'));
  for (const [key, what] of [['issue.openDate', 'OPENS'], ['issue.closeDate', 'CLOSES']] as const) {
    if (ctx.out.some((c) => c.fieldKey === key)) continue;
    const re = new RegExp(String.raw`(?<!ANCHOR\s.{0,30})(?:BID\s?\/\s?)?(?:OFFER|ISSUE)\s+${what}\s+ON${MARKS}${ANY_DATE}${NOT_A_ROW}`, 'i');
    const x = firstFlat(P, re, COVER) ?? inGeneral(P, re);
    if (x && plain(x.match[1])) addHit(ctx, key, plain(x.match[1]), x, 0.92);
  }
  const anchorTerms =
    firstFlat(P, /Anchor Investor Bidding Date will be[^.]{0,80}?i\.e\.,?\s*((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, CH.terms) ??
    firstFlat(P, /Anchor Investor Bidding\s+The date being\s+((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, CH.definitions) ??
    // "The Anchor Investor Bid/Offer Period shall be Wednesday, November 18, 2026, i.e., one Working Day prior to ..."
    firstFlat(P, /Anchor Investor Bid\/\s?(?:Offer|Issue) Period shall be\s+((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+\s+\d{1,2},?\s+\d{4})/i, CH.terms);
  const anchorCover = coverDate(
    new RegExp(String.raw`ANCHOR (?:INVESTOR )?(?:BIDDING DATE|BID[ \t]*\/[ \t]*(?:OFFER|ISSUE) (?:DATE|PERIOD)|PORTION (?:ISSUE |OFFER )?OPENS[ \t]*\/[ \t]*CLOSES ON)${PROG_MARK_LINE}${PROG_DATE}`, 'i'),
    new RegExp(String.raw`ANCHOR (?:INVESTOR )?(?:BIDDING DATE|BID\s*\/\s*(?:OFFER|ISSUE) (?:DATE|PERIOD)|PORTION (?:ISSUE |OFFER )?OPENS\s*\/\s*CLOSES ON)${PROG_MARK}${PROG_DATE}`, 'i'),
    !!anchorTerms,
  );
  const anchorTermsIso = anchorTerms ? parseDate(anchorTerms.match[1]) : null;
  if (anchorTerms || anchorCover) {
    emitIfConflict('issue.anchorBidDate', anchorTerms, anchorCover, 0.96);
  }
  if (!anchorCover) {
    // the programme box, the date in the cell beside or under its label
    const b = programmeBoxDate(ctx, /^ANCHOR(?:\s+INVESTOR)?(?:\s+(?:BIDDING|BID|PORTION)\b|$)/i);
    const re = new RegExp(String.raw`ANCHOR\s+(?:INVESTOR\s+)?(?:BID\s?\/?(?:\s?(?:OFFER|ISSUE)\s+PERIOD)?|BIDDING(?:\s+DATE)?|PORTION\s+(?:OFFER|ISSUE)\s+OPENS\s?\/\s?CLOSES(?:\s+ON)?)${MARKS}${ANY_DATE}${NOT_A_ROW}`, 'i');
    const x = b || anchorTerms ? null : (firstFlat(P, re, COVER) ?? inGeneral(P, re));
    if (x && plain(x.match[1])) addHit(ctx, 'issue.anchorBidDate', plain(x.match[1]), x, 0.92);
    if (b && b.iso !== anchorTermsIso)
      add(ctx, 'issue.anchorBidDate', b.iso, {
        raw: b.text,
        page: b.page,
        excerpt: `Cover page, bid/offer programme: anchor investor bidding date - ${b.text}`,
        bbox: lineBox(b.lines),
        locator: 'Cover page: bid/offer programme',
        confidence: confidenceForPage(b.page, 0.94),
        method: 'table',
        notes: [
          'Weekday matches the date',
          ...(anchorTermsIso ? [`Contradicts the date on page ${anchorTerms!.page.pageNo} (${anchorTermsIso}); check both pages`] : []),
        ],
      });
  }
}

function rating(ctx: ExtractContext) {
  const P = ctx.parsed;
  const h = firstFlat(
    P,
    /long[- ]term rating of\s+([A-D]{1,3}[+-]?)\s*\/\s*(Stable|Positive|Negative|Developing)(?:\s+and a\s+short[- ]term rating of\s+([A-D]\d\+?))?\s+by\s+([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+){0,3} (?:Limited|Ltd\.?))/i,
  );
  if (h) {
    addHit(ctx, 'rating.longTerm', h.match[1].toUpperCase(), h, 0.95);
    addHit(ctx, 'rating.outlook', titleCase(h.match[2]), h, 0.95);
    if (h.match[3]) addHit(ctx, 'rating.shortTerm', h.match[3].toUpperCase(), h, 0.93);
    addHit(ctx, 'rating.agency', h.match[4], h, 0.93);
    return;
  }
  // "CRISIL A+/Stable", "ICRA AA- (Positive)": the grade may not be followed by a word boundary ("A+/")
  // case-sensitive on purpose: with /i, "healthcare ... a stable" would read as CARE A/Stable
  const found = firstFlat(P, new RegExp(`(${AGENCY})[^.]{0,80}?${GRADE}\\s*[/(]?\\s*(${OUTLOOK})`));
  if (found) {
    const r = ratingOnPage(P, found.page.pageNo) ?? { hit: found, agency: found.match[1], grade: found.match[2], outlook: found.match[3], dated: null, grades: [found.match[2].toUpperCase()], unrated: false };
    const g = r.hit;
    // a page that prints more than one long-term grade (a rating history, several agencies) leaves
    // open which one is current: the reading is shown for review, never as a settled value
    // ... unless the grades stand in a table of ratings by date and the reading is the one under the
    // date of the offer document itself
    const settled = r.grades.length > 1 && gradeAsOfThisDocument(g.page) === r.grade.toUpperCase();
    const doubts: string[] = [];
    if (r.grades.length > 1 && !settled)
      doubts.push(
        `The page prints ${r.grades.length} long-term grades (${r.grades.join(', ')}): ratings of more than one year, instrument or agency. Read here: ${r.grade.toUpperCase()} (${titleCase(r.outlook)}), ${r.dated ? `the one stated with the latest date (${r.dated})` : 'the first one printed'}. Check which rating is current.`,
      );
    if (r.unrated) doubts.push('The page states that the Company itself has not obtained a credit rating: the rating read is that of another entity of the group (a subsidiary).');
    const conf = doubts.length ? 0.6 : 0.85;
    const extra = doubts.length
      ? { notes: doubts }
      : settled
        ? { notes: [`The page gives the rating at ${r.grades.length > 2 ? 'several' : 'two'} dates (${r.grades.join(', ')}); read here: the one in the column headed by the date of the offer document.`] }
        : {};
    addHit(ctx, 'rating.longTerm', r.grade.toUpperCase(), g, conf, extra);
    addHit(ctx, 'rating.outlook', titleCase(r.outlook), g, conf, extra);
    agencyHit(ctx, r.agency, g, doubts.length ? 0.6 : 0.8);
    const st = firstFlat(P, new RegExp(`(?:Short|SHORT)[- ](?:term|TERM)(?:\\s+(?:rating|RATING))?\\s+(?:${AGENCY})\\s+(A[1-4]\\+?)(?![A-Za-z0-9+])`), { pages: [g.page.pageNo] });
    if (st) addHit(ctx, 'rating.shortTerm', st.match[1].toUpperCase(), st, 0.85);
    return;
  }
  // a table of ratings by instrument ("CRISIL rating for NCDs A+ A+ A+", latest year first): the
  // first long-term instrument row; no outlook is printed in such tables
  const row = first(P, new RegExp(`^(${AGENCY})\\s+[Rr]ating for\\s+(?!CPs?\\b|[Cc]ommercial [Pp]aper)(.{2,40}?)\\s+${GRADE}`, 'm'));
  if (row) {
    addHit(ctx, 'rating.longTerm', row.match[3].toUpperCase(), row, 0.85, { notes: [`Rating for ${row.match[2].trim()} in the first (latest) column of the ratings table`] });
    agencyHit(ctx, row.match[1], row, 0.8);
    return;
  }
  // Tabular rating history without an outlook column:
  // "<Agency> [Ratings] Long Term Facilities [IVR|IND|...] A- December 31, 2025"
  const MONTH_ALT = MONTHS.join('|');
  const ltRe = new RegExp(`^(${AGENCY})(?:\\s+Ratings?)?\\s+(Long[- ]?Term\\s+[A-Za-z &/()-]{2,40}?)\\s+(?:(?:CRISIL|ICRA|CARE|IND|IVR|ACUIT[EÉ]|BWR)\\s+)?${GRADE}\\s+((?:${MONTH_ALT})\\s+\\d{1,2},?\\s+20\\d{2})$`, 'm');
  const ltHits = search(P, ltRe, { maxHits: 30 });
  if (ltHits.length) {
    const stamp = (d: string) => {
      const iso = parseDate(d);
      return iso ? Date.parse(iso) : 0;
    };
    const latest = [...ltHits].sort((a, b) => stamp(b.match[4]) - stamp(a.match[4]))[0];
    addHit(ctx, 'rating.longTerm', latest.match[3].toUpperCase(), latest, 0.85, {
      notes: [`Latest dated long-term rating in the table (${latest.match[4]}); no outlook printed in this table`],
    });
    agencyHit(ctx, latest.match[1], latest, 0.82);
    const stRe = new RegExp(`^(${AGENCY})(?:\\s+Ratings?)?\\s+(Short[- ]?Term\\s+[A-Za-z &/()-]{2,40}?)\\s+(?:(?:CRISIL|ICRA|CARE|IND|IVR|ACUIT[EÉ]|BWR)\\s+)?(A[1-4]\\+?)(?![A-Za-z0-9+])\\s+((?:${MONTH_ALT})\\s+\\d{1,2},?\\s+20\\d{2})$`, 'm');
    const stHits = search(P, stRe, { pages: [latest.page.pageNo], maxHits: 30 });
    if (stHits.length) {
      const stLatest = [...stHits].sort((a, b) => stamp(b.match[4]) - stamp(a.match[4]))[0];
      addHit(ctx, 'rating.shortTerm', stLatest.match[3].toUpperCase(), stLatest, 0.85, {
        notes: [`Latest dated short-term rating in the table (${stLatest.match[4]})`],
      });
    }
  }
}

interface PageRating {
  hit: TextHit;
  agency: string;
  grade: string;
  outlook: string;
  /** the month and year stated in the sentence of the reading, where it has one */
  dated: string | null;
  /** every long-term grade the page prints with an outlook */
  grades: string[];
  /** the page says the company itself has no rating */
  unrated: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The long-term rating a page gives. A page may print several: one per year in a table of the
 * rating history, one per agency, and the latest one in a sentence of its own ("in October 2026,
 * our Company received a credit rating of A (Stable) from ..."). The reading whose sentence states
 * the latest month and year is the current one; with no date anywhere, the first one printed.
 * Both word orders are read: "CRISIL A+/Stable" and "A+ (Stable) ... from CRISIL".
 */
function ratingOnPage(P: ParsedDocument, pageNo: number): PageRating | null {
  const scope = { pages: [pageNo] };
  const all: Omit<PageRating, 'grades' | 'unrated'>[] = [];
  const dateOf = (h: TextHit): { text: string; at: number } | null => {
    // the sentence up to the reading: back to the last full stop, 300 characters at most
    const before = h.match.input.slice(Math.max(0, h.match.index - 300), h.match.index);
    const sentence = before.slice(before.search(/[^.]*$/));
    let best: { text: string; at: number } | null = null;
    for (const m of `${sentence} ${h.match[0]}`.matchAll(new RegExp(`(${MONTHS.join('|')})(?:\\s+\\d{1,2})?,?\\s+(20\\d{2})`, 'g'))) {
      const at = +m[2] * 12 + MONTHS.indexOf(m[1]);
      if (!best || at > best.at) best = { text: `${m[1]} ${m[2]}`, at };
    }
    return best;
  };
  const dates = new Map<object, number>();
  const push = (h: TextHit, agency: string, grade: string, outlook: string) => {
    const d = dateOf(h);
    const r = { hit: h, agency, grade, outlook, dated: d?.text ?? null };
    dates.set(r, d?.at ?? -1);
    all.push(r);
  };
  for (const h of searchFlat(P, new RegExp(`(${AGENCY})[^.]{0,80}?${GRADE}\\s*[/(]?\\s*(${OUTLOOK})`), scope)) push(h, h.match[1], h.match[2], h.match[3]);
  // "A (Stable) for its bank facilities from CRISIL": the words between the outlook and "from" never
  // hold another grade with its outlook (the reading would then be that later grade's)
  const pair = `${GRADE.replace('(AAA', '(?:AAA')}\\s*[/(]?\\s*(?:${OUTLOOK})`;
  for (const h of searchFlat(P, new RegExp(`${GRADE}\\s*[/(]?\\s*(${OUTLOOK})\\)?(?:(?!${pair})[^.;]){0,90}?\\bfrom\\s+(${AGENCY})`), scope)) push(h, h.match[3], h.match[1], h.match[2]);
  if (!all.length) return null;
  // the latest date first; readings with the same date (or none) in the order printed
  const order = [...all].sort((a, b) => (dates.get(b)! - dates.get(a)!) || a.hit.match.index - b.hit.match.index);
  const pick = order[0];
  const grades = [...new Set(searchFlat(P, new RegExp(`${GRADE}\\s*[/(]?\\s*(?:${OUTLOOK})`), scope).map((h) => h.match[1].toUpperCase()))];
  const unrated = !!firstFlat(P, /our Company (?:has not|does not have|has neither) (?:obtained|been assigned|received)?\s*any credit ratings?/i, scope);
  return { ...pick, grades: grades.length ? grades : [pick.grade.toUpperCase()], unrated };
}

/**
 * A table of ratings with one column per date ("As of the date of this Red Herring Prospectus", "As
 * of June 30, 2026", "As of March 31, 2025"): the column headed by the date of the offer document
 * itself holds the current rating. Returns the long-term grade printed under that heading, or null
 * where the page has no such column.
 */
function gradeAsOfThisDocument(page: ParsedPage): string | null {
  const graded = new RegExp(`${GRADE}\\s*[/(]?\\s*(?:${OUTLOOK})`);
  for (let i = 0; i < page.lines.length; i++) {
    const head = page.lines[i].cells.find((c) => /^As (?:of|on|at) (?:the )?date of this\b/i.test(c.text.trim()));
    if (!head) continue;
    for (const ln of page.lines.slice(i + 1, i + 9)) {
      for (const c of ln.cells) {
        const mid = (c.x0 + c.x1) / 2;
        if (mid < head.x0 - 6 || mid > head.x1 + 6) continue;
        const m = graded.exec(c.text);
        if (m) return m[1].toUpperCase();
      }
    }
  }
  return null;
}

const AGENCY = '\\b(?:CRISIL|Crisil|ICRA|CARE|India Ratings|IND|Acuit[eé]|ACUIT[EÉ]|Infomerics|INFOMERICS|Brickworks?|BRICKWORKS?)\\b';
const OUTLOOK = 'Stable|Positive|Negative|Developing|STABLE|POSITIVE|NEGATIVE|DEVELOPING';
const GRADE = '(?<![A-Za-z0-9])(AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?)(?![A-Za-z0-9+-])';

/** Rating symbols that carry an agency's prefix rather than its name ("IND BBB+/Stable"). */
const AGENCY_OF_PREFIX: Record<string, string> = { IND: 'India Ratings', IVR: 'Infomerics' };

/** The rating agency, by its full name when the RHP gives it anywhere ("CRISIL" -> "CRISIL Ratings Limited"). */
function agencyHit(ctx: ExtractContext, short: string, h: TextHit, conf: number) {
  const alias = AGENCY_OF_PREFIX[short.toUpperCase()];
  const brand = (alias ?? short).replace(/s$/i, '').replace(/[eé]$/i, '[eé]');
  const full = firstFlat(ctx.parsed, new RegExp(`\\b(${brand}s?(?: Ratings?)?(?: (?:and|&) Research)?(?: India)?(?: Private)? Limited)\\b`, 'i'));
  if (full && full.match[1].split(' ').length >= 3) {
    addHit(ctx, 'rating.agency', full.match[1], h, conf, { notes: [`Full name as given on page ${full.page.pageNo} of the RHP`] });
  } else if (alias) {
    // the prefix of the rating symbol names the agency; its name as the RHP writes it, where it does
    const named = firstFlat(ctx.parsed, new RegExp(`\\b(${alias}(?: (?:and|&) Research)?)\\b`, 'i'));
    addHit(ctx, 'rating.agency', named ? named.match[1] : alias, h, conf, { notes: [`"${short}" in the rating symbol is the prefix used by ${alias}${named ? `, named on page ${named.page.pageNo} of the RHP` : ''}`] });
  } else addHit(ctx, 'rating.agency', short, h, conf);
}

/** The company speaks of itself by its short name: "Acme is a consumer-first technology company ..." */
function namedBusiness(ctx: ExtractContext): TextHit | null {
  const name = ctx.out.find((c) => c.fieldKey === 'issuer.name')?.value;
  const short = typeof name === 'string' ? name.split(' ')[0] : '';
  if (short.length < 3 || /^(?:the|shree|shri|sri|india|indian|new|national)$/i.test(short)) return null;
  return firstFlat(ctx.parsed, new RegExp(`(?<=[.:]\\s|Overview\\s|^)(${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: [A-Z][A-Za-z]+){0,3} is (?:an?|one of|the) [^.]{20,420}\\.)`), CH.business);
}

function business(ctx: ExtractContext) {
  const P = ctx.parsed;
  // a full stop within a figure or after "viz" does not end the sentence; and "where our Company is the
  // service provider" is a condition, not a description
  const first = (re: RegExp) => searchFlat(P, re, CH.business).find(isSelfDescription);
  const at = (x: TextHit) => x.page.pageNo * 1e6 + x.match.index;
  // what the company says it is; else the first sentence that says what it is engaged in or what it is
  const engaged = first(/((?<!\b(?:where|when|if|that|which|whether) )(?:Our Company is|We are) (?:primarily |principally |mainly )?engaged in (?:the business of )?(?:[^.]|\.(?=\d)|(?<=\bviz)\.){15,400}\.)/gi);
  const loose = first(/((?<!\b(?:where|when|if|that|which|whether) )(?:Our Company is|We are) (?:an?|one of|the) (?:[^.]|\.(?=\d)|(?<=\bviz)\.){20,400}\.)/gi);
  const h =
    first(/((?<!\b(?:where|when|if|that|which|whether) )(?:Our Company is|We are) (?:an?|one of|the) (?:[^.]|\.(?=\d)|(?<=\bviz)\.){20,320}(?:manufacturer|company|provider|player|OEM)(?:[^.]|\.(?=\d)|(?<=\bviz)\.){0,200}\.)/gi) ??
    (engaged && loose ? (at(engaged) <= at(loose) ? engaged : loose) : engaged ?? loose) ??
    namedBusiness(ctx);
  if (h) addHit(ctx, 'issuer.business', cleanProse(h.match[1]), h, 0.9);
}

function risks(ctx: ExtractContext) {
  const P = ctx.parsed;
  const pages = pagesIn(P, CH.riskFactors);
  const items: { n: number; text: string; page: ParsedPage }[] = [];
  let expect = 1;
  for (const page of pages) {
    const lines = page.lines;
    for (let i = 0; i < lines.length && items.length < 12; i++) {
      const m = /^(\d{1,2})\.\s+([A-Z][^]*)$/.exec(lines[i].text.trim());
      if (!m || +m[1] !== expect) continue;
      let text = m[2];
      let j = i + 1;
      while (!/[.?]$/.test(text.trim()) && j < lines.length && j < i + 5) {
        text += ' ' + lines[j].text.trim();
        j++;
      }
      if (text.length < 30) continue;
      items.push({ n: expect, text: cleanProse(text), page });
      expect++;
    }
    if (items.length >= 12) break;
  }
  if (!items.length) return;
  const top = items.slice(0, 10);
  const table: TableValue = {
    columns: ['#', 'Risk factor', 'Printed page in RHP'],
    rows: top.map((r) => [r.n, r.text, r.page.printedPage ?? String(r.page.pageNo)]),
  };
  add(ctx, 'risk.topRisks', table, {
    raw: `${top.length} risk factor headings`,
    page: top[0].page,
    excerpt: top.map((r) => `${r.n}. ${r.text}`).join(' | '),
    locator: 'Section II - Risk Factors (first risk factors as presented)',
    confidence: 0.85,
    method: 'pattern',
    notes: top.map((r) => `Risk ${r.n}: physical page ${r.page.pageNo}${r.page.printedPage ? ` (printed ${r.page.printedPage})` : ''}`),
  });
  const lit = items.find((r) => /litigation|legal proceedings|proceedings/i.test(r.text));
  if (lit) {
    add(ctx, 'risk.litigation', lit.text, {
      raw: lit.text,
      page: lit.page,
      excerpt: `${lit.n}. ${lit.text}`,
      locator: 'Risk Factors',
      confidence: 0.8,
      method: 'pattern',
    });
  }
}

function contingentLiabilities(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = CH.contingent;
  const pages = pagesIn(P, S);
  const page = pages[0];
  if (!page) return;
  // the table as printed, every item with its amounts, from the page that prints its heading
  const tablePage = pages.find((p) => p.lines.some(isContingentHeading)) ?? null;
  const t = tablePage ? readContingentTable(tablePage) : null;
  if (t && tablePage)
    add(ctx, 'risk.contingentTable', { columns: t.columns, rows: t.rows } as TableValue, {
      raw: `${t.rows.length} rows of the summary of contingent liabilities`,
      page: tablePage,
      excerpt: `${t.columns.join(' | ')} || ${t.rows.map((r) => r.join(' | ')).slice(0, 3).join(' || ')}`,
      locator: 'Summary of Contingent Liabilities',
      confidence: confidenceForPage(tablePage, t.doubts.length ? 0.6 : 0.85),
      method: 'table',
      notes: [`As printed: ${t.rows.length} rows, ${t.columns.length - 1} column${t.columns.length > 2 ? 's' : ''} of amounts`, ...t.doubts],
    });
  const asAt = /as at ([A-Za-z]+ \d{1,2}, \d{4})/i.exec(page.text);
  const scaleM = /\(in ₹\s*(millions?|crores?|lakhs?)\)/i.exec(page.text);
  // within the chapter still: a page read in place of a chapter that was not found keeps its mark
  const tot = first(P, /^Total\s+([\d,]+\.\d{2})$/m, { ...S, pages: [page.pageNo] });
  if (tot && scaleM) {
    const scale: MoneyScale = /crore/i.test(scaleM[1]) ? 'CRORE' : /lakh/i.test(scaleM[1]) ? 'LAKH' : 'MILLION';
    const m = money(tot.match[1], scale);
    if (m)
      addHit(ctx, 'risk.contingentLiabilities', m.value, tot, 0.95, {
        method: 'table',
        precision: m.precision,
        observedAt: asAt ? parseDate(asAt[1]) : null,
        excerpt: `Summary of contingent liabilities${asAt ? ` as at ${asAt[1]}` : ''}: Total ${tot.match[1]} (₹ ${scaleM[1]})`,
      });
  }
  const mat = firstFlat(P, /i\.e\.,?\s*₹\s?([\d.,]+) million\s*\(["“]Materiality Amount["”]\)/i);
  if (mat) {
    const m = money(mat.match[1], 'MILLION');
    if (m) addHit(ctx, 'risk.materialityThreshold', m.value, mat, 0.93, { precision: m.precision });
  }
}

// ---------------------------------------------------------------------------
// Basis for offer price
// ---------------------------------------------------------------------------

/** The chapter that sets out the basis for the price: "Basis for Offer Price", "Basis for the Offer Price", "Basis for Issue Price". */
const BASIS_FOR_PRICE = CH.basisForPrice;

function periodFromRowDate(text: string): string | null {
  const p = periodFromHeader(text, '');
  return p ? p.key : null;
}

function basisForOfferPrice(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = BASIS_FOR_PRICE;
  const pages = pagesIn(P, S);
  type Block = 'eps' | 'ronw' | 'nav' | 'peers' | 'peerpe' | null;
  let block: Block = null;
  // sub-heading markers vary: "(a)", "a)", "A.", "1.", and Roman numerals in capitals ("I.", "IV.",
  // "(II)"). The marker is matched as printed, so a note numbered "i." or "iv." is not taken for a
  // sub-heading; the words after it are matched in any case.
  const MARK = /^(?:(?:\(?[a-hA-H]\)|\(?[IVX]{1,4}\)|[a-hA-H]\.|[IVX]{1,4}\.|\d{1,2}\.)\s+|[IVX]{1,4}\.(?=[A-Z][a-z]))/;
  const heading = (re: string, optionalMarker = false) => {
    const words = new RegExp(`^${re}`, 'i');
    return {
      test: (t: string) => {
        const m = MARK.exec(t);
        return m ? words.test(t.slice(m[0].length)) : optionalMarker && words.test(t);
      },
    };
  };
  // "Basic and Diluted Earnings per share", "Basic & Diluted Earnings per share (EPS):"
  const H_EPS = heading(String.raw`Basic\s*(?:and|&)\s*Diluted\s+Earnings`);
  const H_PE = heading(String.raw`Price\s*(?:\/\s*)?Earning`);
  // "Industry Peer Group P/E ratio", "Industry Peer Group Price / Earnings (P/E) ratio"
  const H_PEERPE = heading(String.raw`Industry (?:Peer Group )?(?:P\/?E\b|Price\s*\/?\s*Earnings?\b)`, true);
  // "Return on Net Worth as per Restated Financial Statements" can appear with no (d)/4. prefix;
  // allow marker-less headings only when the line is short and free of sentence punctuation/verbs.
  const H_RONW_PLAIN = /^Return on Net Worth\b(?:\s+(?:as per|\(|:|$))/i;
  const H_RONW_ALONE = /^Return on Net Worth(?:\s*\([^)]{2,12}\))?\s*:?$/i;
  const H_RONW = { test: (t: string) => heading('(?:Average )?Return on Net Worth').test(t) || H_RONW_ALONE.test(t) || (t.length <= 75 && H_RONW_PLAIN.test(t) && !/[.,;]|\b(?:is|was|are|has|have|computed|calculated|derived|divided|shall|means)\b/i.test(t)) };
  const H_NAV_ALONE = /^Net Asset Value(?: per (?:Equity )?Share)?(?:\s*\([^)]{2,50}\))?\s*:?$/i;
  const H_NAV = { test: (t: string) => heading('Net Asset Value').test(t) || H_NAV_ALONE.test(t) };
  const H_PEERS = heading('Comparison of accounting ratios', true);
  const H_KPI = heading('Key Performance Indicators', true);
  const peerPe: { key: string; v: number; raw: string; page: ParsedPage; ln: Line }[] = [];
  // the lines under each "Comparison of accounting ratios" heading, page by page (a sentence that
  // quotes the heading starts a block too; the table is read from the first block that holds one)
  const peerBlocks: BlockPart[][] = [];
  let epsCombined = false;
  // a column heading wrapped over lines: "EPS Basic/", "Year/Month ended Weight", "Diluted(₹)"
  let epsBasicWrapped = false;
  // a document with both sets of accounts gives each ratio twice: the group's are read
  const OF = (kind: string) => new RegExp(String.raw`^(?:\(?[a-z\d]{1,3}[.)]\s+)?(?:as per|based on|return on net worth as per|derived from)\b.{0,40}\b${kind}\b.{0,60}:?$`, 'i');
  const hasGroup = pages.some((p) => p.lines.some((l) => OF('consolidated').test(l.text.trim())));
  let alone = false;
  // tables worked out as if an acquisition had already happened are not the company's own record
  let proForma = false;
  let navBoth = false;
  // the column of the P/E figure in the industry P/E table, from its heading cell
  let peCol: { x0: number; x1: number } | null = null;
  for (const page of pages) {
    for (const ln of page.lines) {
      const t = ln.text.trim();
      if (/\bpro\s?-?\s?forma\b/i.test(t) && t.length < 190 && !/\brestated\b/i.test(t)) proForma = true;
      else if (MARK.test(t) || /\brestated\b/i.test(t)) proForma = false;
      if (OF('consolidated').test(t)) alone = false;
      else if (hasGroup && OF('standalone').test(t)) alone = true;
      if (/\bstandalone\b.{0,12}\bconsolidated\b/i.test(t) && t.length < 70) navBoth = true;
      if (H_EPS.test(t)) {
        block = 'eps';
        epsCombined = false;
        epsBasicWrapped = false;
      }
      // "Industry Peer Group P/E ratio", "Industry P/ E ratio": the peers', not the issuer's own
      else if (/^(?:\(?[a-z0-9]{1,3}[.)]\s*)?Industry(?:\s+Peers?)?(?:\s+Group)?\s+P\s?\/\s?E(?:\s+ratios?)?\s*:?$/i.test(t)) block = 'peerpe';
      else if (H_PE.test(t)) block = null;
      // the peers' table under no heading of its own: "Particulars P/E Ratio*" right above "Highest"
      else if (/^Particulars\s+P\s?\/\s?E(?:\s+Ratios?)?[*#^]*$/i.test(t) && /^Highest\b/i.test(page.lines[page.lines.indexOf(ln) + 1]?.text.trim() ?? '')) block = 'peerpe';
      else if (H_PEERPE.test(t)) {
        block = 'peerpe';
        peCol = null;
      }
      else if (H_RONW.test(t)) block = 'ronw';
      else if (H_NAV.test(t) || /^Net Asset Value per (?:Equity )?Share as (?:on|at|of) [A-Z]/i.test(t)) block = 'nav';
      else if (H_PEERS.test(t)) {
        block = 'peers';
        peerBlocks.push([]);
        continue;
      } else if (H_KPI.test(t)) block = null;
      if (!block || ((alone || proForma) && (block === 'eps' || block === 'ronw'))) continue;
      if (block === 'peers') {
        const parts = peerBlocks[peerBlocks.length - 1];
        if (!parts.length || parts[parts.length - 1].page !== page) parts.push({ page, lines: [] });
        parts[parts.length - 1].lines.push(ln);
        continue;
      }
      // one column for both: "Basic/Diluted EPS", "Basic & Diluted (₹)", "Basic and Diluted (In Rs.) Weights"
      if (block === 'eps' && /\bBasic\s*(?:\/|&|and)\s*Diluted(?:\s+EPS\b|\s*\((?:In\s+)?(?:₹|Rs\.?|INR)\s*\)|\s+Weights?\b)/i.test(t)) epsCombined = true;
      if (block === 'eps' && !/\d/.test(t)) {
        if (/\bBasic\s*(?:\/|&|and)$/i.test(t)) epsBasicWrapped = true;
        else if (epsBasicWrapped && /^Diluted(?:\s+EPS\b|\s*\((?:₹|Rs\.?|INR)\)|\s*$)/i.test(t)) epsCombined = true;
      }
      if (block === 'peerpe') {
        // "Highest 31.20", "Lowest (Gaja Alternative Asset Management Limited) 20.24", "Average 39.89",
        // "Industry Average – Packaging* 34.17", "Industry Composite 23.53" (the average of the peers),
        // or "Highest 45.93 A Limited 2" (the peer's name and face value after the figure)
        const pm = /^(?:Industry\s+)?(Highest|Lowest|Average|Composite)(?:\s*[-–—:]\s*[A-Za-z][A-Za-z &]*)?\*?(?:\s*\([^)]*\))?\s+(-?\d+(?:\.\d+)?)(?:\s+(?:[-–—]|[A-Z][A-Za-z.&()' ]+\b(?:Limited|Ltd\.?))(?:\s+(?:[-–—]|\d+(?:\.\d+)?))?)?$/i.exec(t)
          // a peer's name may stand before a figure that is alone, or a multiple ("48.4x 13.8x"): not before a face value
          ?? /^(?:Industry\s+)?(Highest|Lowest|Average|Composite)\s+(?:[A-Z][A-Za-z.&()' ]+\s(?=\S+$|[\d.]+x\s))?(\d+(?:\.\d+)?)x?(?:\s+\d+(?:\.\d+)?x?)?$/i.exec(t)
          ?? /^(?:Industry\s+)?(Highest|Lowest|Average|Composite)(?:\s*[-–—:]\s*[A-Za-z][A-Za-z &]*)?\*?(?:\s*\([^)]*\))?\s+(-?\d+(?:\.\d+)?)(?:\s+[A-Z][A-Za-z0-9 .,'&()-]+(?:\s+\d{1,2})?)?$/i.exec(t);
        // a table that prints the company and its face value before the figure: the figure is the one
        // under the P/E column heading, taken from a row of column headings only (two cells or more,
        // a short P/E cell, no figure), never from the block's own title or a sentence
        const cellsHere = ln.cells.filter((c) => c.text.trim());
        const head = cellsHere.find((c) => /\bP\s*\/?\s*E\b|Price\s*\/?\s*Earnings?/i.test(c.text) && c.text.trim().length <= 40);
        if (head && cellsHere.length >= 2 && !H_PEERPE.test(t) && !cellsHere.some((c) => /^-?\d+(?:\.\d+)?$/.test(c.text.trim()))) peCol = { x0: head.x0, x1: head.x1 };
        const lab = /^(?:Industry\s+)?(Highest|Lowest|Average|Composite)\b/i.exec(t);
        const under = lab && peCol ? ln.cells.filter((c) => /^-?\d+(?:\.\d+)?$/.test(c.text.trim()) && c.x0 < peCol!.x1 && c.x1 > peCol!.x0) : [];
        const found = lab && under.length === 1 ? { which: lab[1], raw: under[0].text.trim() } : pm ? { which: pm[1], raw: pm[2] } : null;
        if (found) {
          const key = { highest: 'val.peerPeHigh', lowest: 'val.peerPeLow', average: 'val.peerPeAvg', composite: 'val.peerPeAvg' }[found.which.toLowerCase() as 'highest' | 'lowest' | 'average' | 'composite'];
          if (!peerPe.some((x) => x.key === key)) peerPe.push({ key, v: +found.raw, raw: found.raw, page, ln });
        }
        continue;
      }
      const box = lineBox([ln]);
      if (block === 'eps' || block === 'ronw') {
        // "March 31, 2026 ...", "As at March 31, 2026 ...", "1 Financial Year ending March 31, 2026 ...",
        // "Three months ended June 30, 2026 ...", "Period ended July 31, 2026* ..."
        const dm =
          /^(?:\d{1,2}\.?\s+)?(?:(?:As (?:on|at|of)|Financial Year (?:ending|ended)|(?:Fiscal )?Year ended|Fiscal ended|Period ending)\s+)?([A-Za-z]+ \d{1,2},\s?\d{4})\*?\s+(.*)$/.exec(t) ??
          /^(?:\d{1,2}\.?\s+)?((?:For the )?(?:(?:Three|Four|Five|Six|Nine) months? )?(?:period )?ended [A-Za-z]+ \d{1,2},\s?\d{4})\*?\s+(.*)$/i.exec(t);
        // "Fiscal 2024 39.54% 3", a loss printed as "(4.62) %"
        const fm = dm ? null : /^((?:Fiscal|FY|Financial Year)\s*20\d{2}(?:-\d{2})?)\*?\s+(.*)$/i.exec(t);
        // "2024 56.82 3" under "Fiscal / Period ended": the year, the ratio and its weight
        const ym = dm || fm ? null : /^(20\d{2})\s+(\(?-?[\d.]+%?\)?%?\s+[1-9])$/.exec(t);
        const wm = /^Weighted Average\s+(.*)$/i.exec(t);
        // "28.07", "28.07%", "(67.05)", and a loss with the sign inside the brackets: "(67.05%)"
        const nums = (s: string) => (s.match(/\(?-?\d[\d,]*\.\d+%?\)?%?/g) ?? []).map((x) => ({ raw: x.replace(/%/g, ''), v: parseNumber(x.replace(/%/g, '')).value as number }));
        const yearRow = fm ?? (ym ? (Object.assign([ym[0], `Fiscal ${ym[1]}`, ym[2]], { index: 0 }) as unknown as RegExpExecArray) : null);
        const rowOf = dm ?? (yearRow && !ctx.out.some((c) => c.fieldKey === (block === 'eps' ? 'fin.epsBasic' : 'val.ronw') && c.period === periodFromRowDate(yearRow[1]) && c.citation.locator?.startsWith('Basis for Offer Price')) ? yearRow : null);
        if (rowOf) {
          const dm = rowOf;
          // a year or a period ends with its month: "March 13, 2024 500 10 44.00" is a transfer of shares
          if (Number(/[A-Za-z]+ (\d{1,2}),/.exec(dm[1])?.[1] ?? 31) < 28) continue;
          const pk = periodFromRowDate(dm[1].replace(/,(?=\d{4})/, ', '));
          let vals = nums(dm[2]);
          if (!pk || !vals.length) continue;
          // "<value> <weight> <value x weight>": the third figure is the weighted product, not a value
          const tk = dm[2].trim().split(/\s+/);
          const weightRow = tk.length === 3 && /^[1-9]$/.test(tk[1]) && vals.length === 2 && Math.abs(vals[0].v * +tk[1] - vals[1].v) <= 0.02 * +tk[1];
          if (weightRow) vals = [vals[0]];
          if (block === 'eps') {
            // one column for both ("Basic/ Diluted EPS"): the same figure is the basic and the diluted EPS
            if (epsCombined && vals.length === 1) vals = [vals[0], vals[0]];
            if (vals[0]) add(ctx, 'fin.epsBasic', vals[0].v, { period: pk, raw: vals[0].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: basic and diluted EPS', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
            if (vals[1]) add(ctx, 'fin.epsDiluted', vals[1].v, { period: pk, raw: vals[1].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: basic and diluted EPS', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
          } else {
            add(ctx, 'val.ronw', vals[0].v, { period: pk, raw: vals[0].raw, page, excerpt: `Basis for Offer Price (d) RoNW — ${t}`, bbox: box, locator: 'Basis for Offer Price: return on net worth', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01, notes: /\*/.test(t) ? ['Not annualised'] : undefined });
          }
        } else if (wm) {
          const vals = nums(wm[1]);
          const both = vals.length >= 2 ? vals : vals.length === 1 && epsCombined ? [vals[0], vals[0]] : null;
          if (block === 'eps' && both) {
            add(ctx, 'val.epsWeightedBasic', both[0].v, { raw: both[0].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average EPS', confidence: 0.95, method: 'table', precision: 0.01 });
            add(ctx, 'val.epsWeightedDiluted', both[1].v, { raw: both[1].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average EPS', confidence: 0.95, method: 'table', precision: 0.01, notes: both[1] === both[0] ? ['One column for basic and diluted EPS'] : undefined });
          }
          if (block === 'ronw' && vals.length >= 1) {
            add(ctx, 'val.ronwWeighted', vals[0].v, { raw: vals[0].raw, page, excerpt: `Basis for Offer Price (d) RoNW — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average RoNW', confidence: 0.95, method: 'table', precision: 0.01 });
          }
        }
      } else if (block === 'nav') {
        // "As on March 31, 2026 57.33*": a footnote mark after the figure too
        // two columns, standalone then consolidated: the second
        const nm = /^(?:\d{1,2}\.?\s+)?(?:(?:As (?:on|at|of)|(?:Financial Year|Period|Year) (?:ending|ended)|Net Asset Value per Equity Share as (?:on|at|of)) )?([A-Za-z]+ \d{1,2},\s?\d{4})[*#^†]*\s+([\d,]+\.\d+)[*#^†]*$/i.exec(navBoth ? t.replace(/\s[\d,]+\.\d+(?=\s+[\d,]+\.\d+\*?$)/, '') : t.replace(/\s([\d,]+\.\d+)(?=\s+\1$)/, ''));
        if (nm) {
          const pk = periodFromRowDate(nm[1].replace(/,(?=\d{4})/, ', '));
          if (pk) add(ctx, 'val.navPerShare', parseNumber(nm[2]).value, { period: pk, raw: nm[2], page, excerpt: `Basis for Offer Price (e) NAV per share — ${t}`, bbox: box, locator: 'Basis for Offer Price: net asset value per share', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
        }
      }
    }
  }
  // listed peers: every figure under the heading the document prints above it
  const issuer = ctx.out.find((c) => c.fieldKey === 'issuer.name');
  let peerTable: PeerTable | null = null;
  for (const parts of peerBlocks) {
    const read = readPeerTable(parts, issuer && typeof issuer.value === 'string' ? issuer.value : null);
    if (read && read.rows.length >= 2) {
      peerTable = read;
      break;
    }
  }
  if (peerTable) {
    const { rows } = peerTable;
    const iPe = peerTable.columns.findIndex((c) => c.kind === 'pe');
    const peers: TableValue = { columns: peerTable.columns.map((c) => c.label), rows };
    add(ctx, 'val.peers', peers, {
      raw: `${rows.length} rows`,
      page: peerTable.page,
      excerpt: rows.map((r) => (iPe >= 0 ? `${r[0]} P/E ${r[iPe] ?? 'NA'}` : String(r[0]))).join('; '),
      bbox: lineBox(peerTable.lines),
      locator: 'Basis for Offer Price: comparison of accounting ratios with listed industry peers',
      // a doubt about the layout is the reviewer's to settle before the table is used
      confidence: peerTable.doubts.length ? 0.7 : confidenceForPage(peerTable.page, 0.88),
      method: 'table',
      notes: [...peerTable.notes, ...peerTable.doubts],
    });
  }
  // industry P/E sentence
  // numbers as digits with an optional decimal part, so a sentence's full stop is not read as part of one
  const pe = firstFlat(P, /highest P\/E ratio is (\d+(?:\.\d+)?),? the lowest P\/E ratio is (\d+(?:\.\d+)?),?(?: and)? the average P\/E ratio is (\d+(?:\.\d+)?)/i, S);
  if (pe) {
    addHit(ctx, 'val.peerPeHigh', +pe.match[1], pe, 0.96, { precision: 0.01 });
    addHit(ctx, 'val.peerPeLow', +pe.match[2], pe, 0.96, { precision: 0.01 });
    addHit(ctx, 'val.peerPeAvg', +pe.match[3], pe, 0.96, { precision: 0.01 });
  } else {
    // the same figures as a small table under "Industry Peer Group P/E ratio"; read only when they
    // are in order (highest >= average >= lowest), so a face value or another column is not taken
    const v = (k: string) => peerPe.find((x) => x.key === k)?.v;
    const [hi, av, lo] = [v('val.peerPeHigh'), v('val.peerPeAvg'), v('val.peerPeLow')];
    const ordered = (hi === undefined || lo === undefined || hi >= lo) && (av === undefined || ((hi === undefined || av <= hi) && (lo === undefined || av >= lo)));
    if (!ordered)
      noteUnread(ctx, ['val.peerPeHigh', 'val.peerPeLow', 'val.peerPeAvg'], `Industry peer group P/E: the figures read (highest ${hi ?? '-'}, average ${av ?? '-'}, lowest ${lo ?? '-'}) are not in order, so none is used`);
    for (const x of ordered ? peerPe : []) {
      add(ctx, x.key, x.v, {
        raw: x.raw,
        page: x.page,
        excerpt: `Basis for Offer Price — Industry peer group P/E ratio: ${x.ln.text}`,
        bbox: lineBox([x.ln]),
        locator: 'Basis for Offer Price: industry peer group P/E ratio',
        confidence: confidenceForPage(x.page, 0.95),
        method: 'table',
        precision: Math.pow(10, -((x.raw.split('.')[1] ?? '').length)),
      });
    }
  }
  // A company with no listed peer says so in place of the comparison ("There are no listed companies
  // in India that engage in a business similar to that of our Company. Accordingly, it is not
  // possible to provide an industry comparison in relation to our Company.").
  if (!ctx.out.some((c) => c.fieldKey === 'val.peers' || c.fieldKey.startsWith('val.peerPe'))) {
    const none =
      firstFlat(P, /There (?:are|is) no (?:listed )?(?:compan(?:y|ies)|peers?|entit(?:y|ies))[^.]{0,200}?(?:similar|comparable|identical|same)[^.]{0,200}\./i, S) ??
      firstFlat(P, /not possible to provide an? industry (?:peer )?comparison/i, S);
    const PEER_FIELDS = ['val.peers', 'val.peerPeAvg', 'val.peerPeHigh', 'val.peerPeLow'];
    if (none && none.page.chapterNotFound)
      // found without the chapter: the sentence may stand anywhere and speak of something else, so
      // the fields stay gaps to check and are not marked "not applicable"
      noteUnread(
        ctx,
        PEER_FIELDS,
        `A sentence on page ${none.page.printedPage ?? none.page.pageNo} says there are no listed companies in a business similar to the Company's, but it was read without the chapter "${none.page.chapterNotFound.name}" (not in the chapter map of this document): the industry comparison is left as a gap to check.`,
      );
    else if (none)
      noteAbsent(
        ctx,
        PEER_FIELDS,
        `The offer document states that there are no listed companies in a business similar to the Company's, and gives no industry comparison (page ${none.page.printedPage ?? none.page.pageNo}).`,
      );
  }
  // P/E at floor / cap if filled in (Prospectus); RHPs normally show [●]
  const pc =
    firstFlat(P, /Based on diluted EPS for (?:Fiscal|FY|Financial Year) ?\d{4}\s+([\d.]+)\s+([\d.]+)/i, S) ??
    // "P/E ratio based on the Basic & Diluted EPS, as restated for FY 2025-26 12.71 13.39"
    firstFlat(P, /P\/E ratio based on (?:the )?(?:Basic (?:&|and) )?Diluted EPS,?(?: as restated)? for (?:Fiscal|FY|Financial Year) ?\d{4}(?:-\d{2})?\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?!\d)/i, S);
  if (pc) {
    addHit(ctx, 'val.peAtFloor', +pc.match[1], pc, 0.93, { precision: 0.01 });
    addHit(ctx, 'val.peAtCap', +pc.match[2], pc, 0.93, { precision: 0.01 });
  } else {
    const ph = firstFlat(P, /Based on diluted EPS for (?:Fiscal|FY|Financial Year) ?\d{4}\s+\[[^\]]*\]\s+\[[^\]]*\]/i, S);
    if (ph) noteUnread(ctx, ['val.peAtFloor', 'val.peAtCap'], `P/E at floor and cap price left blank ([●]) in the RHP (page ${ph.page.printedPage ?? ph.page.pageNo}); to be read from the price band advertisement.`);
  }
}

// ---------------------------------------------------------------------------
// Industry report and business group (the group is derived and needs a reviewer to confirm it)
// ---------------------------------------------------------------------------

/**
 * The industry report the offer document takes its industry and market data from: "the report
 * titled “…”", in the definitions and wherever the data is used. Only a title that names an
 * industry, a market or a sector counts (not a technical or project report); the title cited most
 * often is the one, the first page it appears on is cited. The issuer's industry in the bank's
 * classification is matched from it later (resolve/industry.ts).
 */
function industryReport(ctx: ExtractContext) {
  const hits = searchFlat(ctx.parsed, /\b(?:report|study)s?,? (?:titled|entitled|named),? (?:“([^”]{6,220})”|"([^"]{6,220})"|‘([^’]{6,220})’)/gi);
  const seen = new Map<string, { title: string; hit: TextHit; n: number }>();
  for (const h of hits) {
    const title = (h.match[1] ?? h.match[2] ?? h.match[3] ?? '').replace(/\s+/g, ' ').trim();
    if (!/\b(?:industry|market|sector)\b/i.test(title)) continue;
    const key = title.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
    const cur = seen.get(key);
    if (cur) cur.n++;
    else seen.set(key, { title, hit: h, n: 1 });
  }
  const best = [...seen.values()].sort((a, b) => b.n - a.n || a.hit.page.pageNo - b.hit.page.pageNo)[0];
  if (!best) return;
  addHit(ctx, 'issuer.industryReport', best.title, best.hit, 0.9, { notes: [`Cited ${best.n === 1 ? 'once' : `${best.n} times`} in the document as the source of its industry and market data`] });
}

function classify(ctx: ExtractContext) {
  const prom = ctx.out.find((c) => c.fieldKey === 'issuer.promoters');
  if (prom && Array.isArray(prom.value)) {
    const corporate = (prom.value as string[]).some((n) => /\b(limited|ltd|llp|trust|holdings?)\b/i.test(n));
    add(ctx, 'issuer.group', corporate ? `Promoter group: ${(prom.value as string[]).join(', ')}` : 'No business group (individual promoters)', {
      raw: (prom.value as string[]).join(', '),
      page: ctx.parsed.pages.find((p) => p.pageNo === prom.citation.page) ?? null,
      excerpt: prom.citation.excerpt,
      bbox: prom.citation.bbox,
      confidence: 0.7,
      method: 'derived-in-source',
      basedOn: [prom],
      notes: ['Derived from the promoter list; reviewer to confirm the group mapping used for concentration limits.'],
    });
  }
}

// ---------------------------------------------------------------------------
// Strengths, and the size and growth of the industry's market
// ---------------------------------------------------------------------------

/**
 * The marker of a list item: a bullet, an arrow or a check mark (some fonts print these as
 * private-use characters), or a number, a letter or a roman numeral in brackets.
 */
const ITEM_MARK = /^(?:([•●▪■◆◇❖➢➤►▶✓✔·\u25aa\u25cf\u27a2\uf000-\uf0ff])\s*|\(?(\d{1,2})[.)]\s+|\(?([a-h])[.)]\s+|\(([ivx]{1,4})\)\s+)(\S.*)$/;
/** a page number or a running head at the foot of a page */
const PAGE_FOOT = /^(?:Page\s*)?\d{1,4}$/i;

interface ListLine { text: string; x: number; page: ParsedPage }

/** The lines of the given pages from a line of the first one on, without page numbers. */
function linesFrom(pages: ParsedPage[], start: number): ListLine[] {
  return pages.flatMap((p, k) => p.lines.slice(k === 0 ? start : 0).map((l) => ({ text: l.text.trim(), x: l.x0, page: p }))).filter((l) => l.text && !PAGE_FOOT.test(l.text));
}

/**
 * The items of the first list in the lines, up to a line the stop pattern matches: each item's
 * own words, with the lines it wraps onto. A list is the run of items with the same marker at the
 * same indent (numbered ones in sequence); what is printed under an item (a paragraph, a list of
 * its own) is not part of it.
 */
function listItems(lines: ListLine[], stop: RegExp): { text: string; page: ParsedPage }[] {
  const items: { text: string; page: ParsedPage; open: boolean }[] = [];
  let kind: string | null = null;
  let x0 = 0;
  let num = 0;
  const ends = (t: string) => /[.;:]$/.test(t);
  for (const l of lines) {
    if (stop.test(l.text)) break;
    const m = ITEM_MARK.exec(l.text);
    const k = m ? m[1] ?? (m[2] ? 'n' : m[3] ? 'a' : 'r') : null;
    if (m && (kind === null || (k === kind && Math.abs(l.x - x0) <= 6 && (k !== 'n' || +m[2] === num + 1)))) {
      if (kind === null) [kind, x0] = [k, l.x];
      if (k === 'n') num = +m[2];
      items.push({ text: m[5], page: l.page, open: !ends(m[5]) });
      continue;
    }
    const cur = items[items.length - 1];
    if (!cur) continue;
    // an item that wraps goes on in small letters or figures, or after a word that cannot end it
    // ("... in the north of" / "India;"); a sub-item ("o ...") or a paragraph does not
    const goesOn = /^[a-z0-9(“"‘'&-]/.test(l.text) || /\b(?:of|in|the|and|or|to|for|with|a|an|by|on|at|from|across|its|our)$/i.test(cur.text);
    if (cur.open && !m && goesOn && !/^o\s/.test(l.text) && l.x > x0 + 2 && cur.text.length < 400) {
      cur.text += ' ' + l.text;
      cur.open = !ends(l.text);
    } else cur.open = false;
  }
  return items;
}

/** An item as a short line: its first sentence, without the list's own punctuation ("; and"). */
function itemTitle(text: string): string {
  let t = cleanProse(text);
  const cut = /[.;](?=\s+[A-Z“"])/.exec(t);
  if (cut) t = t.slice(0, cut.index);
  t = t.replace(/\s*[;,.:]?\s*(?:and|or)?\s*$/i, '').replace(/[;,.:]$/, '');
  return t.length > 300 ? `${t.slice(0, 300).replace(/\s+\S*$/, '')}…` : t;
}

/**
 * The issuer's strengths: the qualitative factors that "Basis for Offer Price" lists, else the
 * strengths "Our Business" lists (as items of a list, or as short headings that end in a colon,
 * each over its paragraph). Each with its page.
 */
function strengths(ctx: ExtractContext) {
  const P = ctx.parsed;
  let found: { items: { text: string; page: ParsedPage }[]; where: string } | null = null;
  const basis = pagesIn(P, CH.basisForPrice);
  for (let pi = 0; pi < basis.length; pi++) {
    const i = basis[pi].lines.findIndex((l) => /^(?:\d{1,2}\.\s*|[IVX]{1,4}\.\s*)?Qualitative Factors:?$/i.test(l.text.trim()));
    if (i < 0) continue;
    const items = listItems(linesFrom(basis.slice(pi, pi + 4), i + 1), /^(?:\d{1,2}\.\s*|[IVX]{1,4}\.\s*)?Quantitative Factors\b|^For (?:further|a detailed|more) (?:details|discussion|information)\b/i);
    if (items.length >= 2) found = { items, where: 'the qualitative factors listed in "Basis for Offer Price"' };
    break;
  }
  if (!found) {
    const biz = pagesIn(P, CH.business);
    for (let pi = 0; pi < biz.length; pi++) {
      const i = biz[pi].lines.findIndex((l) => /^(?:our\s+)?(?:key\s+|core\s+|principal\s+)?(?:competitive\s+)?strengths:?$/i.test(l.text.trim()));
      if (i < 0) continue;
      const stop = /^(?:our\s+)?(?:key\s+|business\s+|growth\s+)*strateg(?:y|ies)\b/i;
      const lines = linesFrom(biz.slice(pi, pi + 8), i + 1);
      let items = listItems(lines, stop);
      if (items.length < 2) {
        // short headings, each over its paragraph: ending in a colon, or a line without punctuation or
        // figures (not the head of a table that a line ending "as follows:" introduces)
        items = [];
        const intro = /\b(?:as (?:under|follows)|following|below)\b/i;
        const typical = medianLength(lines.slice(0, 300).map((l) => l.text));
        for (let k = 0; k < lines.length && items.length < 15; k++) {
          const t = lines[k].text;
          if (stop.test(t)) break;
          const prev = k > 0 ? lines[k - 1].text : '';
          if (k > 0 && (!/[.:]$/.test(prev) || (prev.endsWith(':') && intro.test(prev)))) continue;
          const colon = /^[A-Z][^:]{8,140}:$/.test(t);
          const bare = /^[A-Z][^.;:]{8,110}$/.test(t) && t.length < typical * 0.75 && !/[\d%]/.test(t) && /^[A-Z]/.test(lines[k + 1]?.text ?? '');
          if ((colon || bare) && !intro.test(t)) items.push({ text: t, page: lines[k].page });
        }
      }
      if (items.length >= 2) found = { items, where: 'the strengths listed in "Our Business"' };
      break;
    }
  }
  if (!found) return;
  const rows = found.items.map((it) => [itemTitle(it.text), it.page.pageNo]).filter((r) => String(r[0]).length >= 4);
  if (rows.length < 2) return;
  const first = found.items[0].page;
  add(ctx, 'issuer.strengths', { columns: ['Strength', 'Page'], rows } as TableValue, {
    raw: `${rows.length} strengths`,
    page: first,
    excerpt: rows.map((r) => r[0]).slice(0, 4).join('; ') + (rows.length > 4 ? '; ...' : ''),
    locator: found.where,
    confidence: confidenceForPage(first, 0.85),
    method: 'pattern',
    basedOn: [...new Set(found.items.map((it) => it.page))].filter((p) => p !== first),
    notes: [`As the offer document words them: ${found.where}, each with its page`],
  });
}

/** words that say nothing about which industry a sentence is about */
const NOT_INDUSTRY = new Set(
  'their there these those which while where with from into over under about after before being between during market markets industry industries india indian global report reports overview segment segments sector sectors company companies business largest leading engaged manufacturing manufacturer manufacturers providing provider services service products product solutions limited private fiscal year years term terms source based focus focused other range various diversified basis wide shape shapes size sizes type types including offering offerings high quality among across scale scaled combine combines approach disciplined experience experienced single'.split(' '),
);

/** the middle length of the lines: a full line of the page's text */
function medianLength(texts: string[]): number {
  const lens = texts.map((t) => t.trim().length).filter((n) => n > 0).sort((a, b) => a - b);
  return lens[Math.floor(lens.length / 2)] ?? 0;
}

/**
 * The sentences of the pages that state the size of a market and its growth, each with a score for
 * how closely it is about the industry the words name: words in the market it names count most,
 * then words anywhere in it, India, and a growth rate; a market elsewhere counts against it.
 * Captions, source notes and sentences about the economy are left out.
 */
export function marketSentences(pages: ParsedPage[], words: string[]): { s: string; page: ParsedPage; score: number; at: number }[] {
  const found: { s: string; page: ParsedPage; score: number; at: number }[] = [];
  for (const page of pages) {
    // a line that ends without punctuation and falls well short of a full line is a heading, a
    // caption or a cell, and a list item starts afresh: neither runs into the sentence after it
    const typical = medianLength(page.lines.map((l) => l.text));
    const blocks: string[] = [];
    let cur = '';
    const flush = () => {
      if (cur) blocks.push(cur);
      cur = '';
    };
    for (const l of page.lines) {
      let t = l.text.trim();
      if (!t || PAGE_FOOT.test(t)) continue;
      const m = ITEM_MARK.exec(t);
      if (m && m[1]) {
        flush();
        t = m[5];
      }
      if (t.length < typical * 0.8 && !/[.,;:]$/.test(t)) {
        flush();
        blocks.push(t);
      } else cur += ` ${t}`;
    }
    flush();
    for (let s of blocks.flatMap(splitSentences)) {
      // a label run into the sentence ("Market size & opportunity: India's ..."), or a heading printed
      // on the sentence's own line ("Global Crop Protection Market The crop protection market ...")
      s = s.replace(/^[^.:;]{3,80}:\s+(?=[A-Z“"])/, '').replace(/^[^.:;\d]{3,100}?[A-Za-z)]\s+(?=The\s)/, '');
      if (s.length < 60 || s.length > 520 || !/[.]$/.test(s)) continue;
      const named = /\b(?:market|industry|sector|segment|demand|production|consumption)\b/i.exec(s);
      if (!named || !/CAGR|\bgr[eo]w|\breach|\bexpand|\bincreas/i.test(s)) continue;
      if (!/(?:₹|INR|USD|US\$|\$|Rs\.?)\s?~?\d|\d[\d,.]*\s*(?:billion|crores?|lakhs?|million|trillion|bn|mn)\b/i.test(s)) continue;
      if (/\b(?:Exhibit|Figure|Chart|Table|Source|Note)s?\b\s*[:\d]|\bGDP\b|\beconom(?:y|ies)\b|\binflation\b/i.test(s)) continue;
      // a word counts where a word of the sentence starts with it ("packag" in "packaging")
      const has = (text: string, w: string) => new RegExp(`\\b${w}`, 'i').test(text);
      const overlap = words.filter((w) => has(s, w)).length;
      const subject = s.slice(0, named.index);
      let score = Math.min(3, overlap) * 2;
      if (words.some((w) => has(subject, w))) score += 3;
      if (/\bIndia(?:n|'s|’s)?\b|\bdomestic\b/i.test(s)) score += 2;
      if (/\bglobal\b|\bworld\b|\bworldwide\b|North America|Europe|APAC|Asia[- ]Pacific/i.test(s)) score -= 2;
      if (/CAGR/i.test(s)) score += 1;
      found.push({ s: cleanProse(s), page, score: overlap ? score : score - 10, at: found.length });
    }
  }
  return found;
}

/** The words that name the issuer's industry: the title of the industry report and the business description, read from this document. */
function industryTerms(ctx: ExtractContext): string[] {
  const said = (key: string) => ctx.out.filter((c) => c.fieldKey === key).map((c) => String(c.value));
  const about = [...said('issuer.industryReport').map(industryWords), ...said('issuer.business')].join(' ').toLowerCase();
  return [...new Set((about.match(/[a-z]{4,}/g) ?? []).filter((w) => !NOT_INDUSTRY.has(w)).map((w) => w.replace(/(?:ies|es|s)$/, '')))];
}

/**
 * Sentences of "Industry Overview" that state the size of a market and its growth, quoted as
 * printed with their pages: up to three, the closest to the issuer's industry (see marketSentences).
 */
function industryMarket(ctx: ExtractContext) {
  const pages = pagesIn(ctx.parsed, CH.industry);
  if (!pages.length) return;
  const found = marketSentences(pages, industryTerms(ctx));
  if (!found.length) return;
  // the three closest, and none far behind the closest
  const ranked = [...found].sort((a, b) => b.score - a.score || a.page.pageNo - b.page.pageNo);
  const top = ranked.filter((t) => t.score >= ranked[0].score - 6).slice(0, 3).sort((a, b) => a.at - b.at);
  const first = top[0].page;
  add(ctx, 'issuer.industryMarket', { columns: ['Statement', 'Page'], rows: top.map((t) => [t.s, t.page.pageNo]) } as TableValue, {
    raw: `${top.length} statements`,
    page: first,
    excerpt: top[0].s,
    locator: 'Industry Overview: market size and growth',
    confidence: confidenceForPage(first, 0.8),
    method: 'pattern',
    basedOn: [...new Set(top.map((t) => t.page))].filter((p) => p !== first),
    notes: [
      `Quoted as printed: ${top.length} of the ${found.length} sentences of "Industry Overview" that state a market size and its growth, chosen as the closest to the issuer's industry (words shared with the title of the industry report and the business description, about India, with a growth rate)`,
    ],
  });
}

// ---------------------------------------------------------------------------

/**
 * An issuer whose financial year does not end on 31 March (a company that follows its foreign parent
 * closes on 31 December). Every reader here files a year's figures under the year to 31 March, so its
 * figures would stand under periods they are not for. None of them is used: a person enters them.
 */
function otherYearEnd(ctx: ExtractContext) {
  const text = ctx.parsed.pages.slice(0, 140).map((p) => p.text.replace(/\s+/g, ' ')).join(' ');
  const said = (month: string) => (text.match(new RegExp(String.raw`\b(?:financial |fiscal )?years? (?:ended|ending)(?: on)? ${month}\b`, 'gi')) ?? []).length;
  const march = said('March 31') + said('31(?:st)? March');
  const [month, n] = [['December 31', said('December 31') + said('31(?:st)? December')], ['June 30', said('June 30')], ['September 30', said('September 30')]].sort((a, b) => (b[1] as number) - (a[1] as number))[0] as [string, number];
  if (n < 10 || n < march * 3) return;
  const dated = ctx.out.filter((c) => c.period && /^(?:fin|kpi|val)\./.test(c.fieldKey));
  if (!dated.length) return;
  ctx.out = ctx.out.filter((c) => !dated.includes(c));
  noteUnread(ctx, [...new Set(dated.map((c) => c.fieldKey))], `The issuer's financial year ends on ${month}, not 31 March: its figures are not filed under financial years to 31 March. A person enters them with their periods.`);
}

/**
 * The pages of a chapter of statements that hold the company's own (standalone) accounts, in a chapter
 * that also prints the group's: each page is of the kind last named above it in a title. Empty where
 * the chapter names one kind only.
 */
export function ownAccountPages(chapter: ParsedPage[]): Set<number> {
  const own = new Set<number>();
  let kind: 'own' | 'group' | null = null;
  let group = false;
  for (const page of chapter) {
    for (const l of page.lines.slice(0, 14)) {
      if (l.text.length > 140 || !/\b(?:restated|statements?|information)\b/i.test(l.text)) continue;
      const [a, b] = [/\bstandalone\b/i.test(l.text), /\bconsolidated\b/i.test(l.text)];
      if (a === b) continue;
      if (a) kind = 'own';
      // the group's begin at one of their statements, not at a mention of them in a note
      else if (/\bbalance sheet\b|\bassets and liabilities\b|\bprofits? (?:and|&) loss|\bcash flows?\b/i.test(l.text)) kind = 'group';
    }
    if (kind === 'own') own.add(page.pageNo);
    if (kind === 'group') group = true;
  }
  return group ? own : new Set();
}

export function extractRhp(ctx: ExtractContext, options: { statements?: boolean } = {}): void {
  cover(ctx);
  theOffer(ctx);
  capitalStructure(ctx);
  marketMaker(ctx);
  objects(ctx);
  programme(ctx);
  rating(ctx);
  business(ctx);
  industryReport(ctx);
  strengths(ctx);
  extractManagement(ctx);
  industryMarket(ctx);
  risks(ctx);
  contingentLiabilities(ctx);
  litigationSummary(ctx, 'Red herring prospectus');
  signals(ctx);
  basisForOfferPrice(ctx);
  const scale = documentScale(ctx);
  if (options.statements === false) {
    ctx.notes.push('The readers of the financial statements were switched off for this run (the fallback test of the summary-table readers): figures come from the summary tables alone.');
  } else {
    const summary = pagesIn(ctx.parsed, CH.summaryFinancial);
    if (summary.length) extractStatementRows(ctx, readStatementTables(summary, scale), 'Summary Financial Information');
    const chapter = pagesIn(ctx.parsed, CH.restated);
    const restated = chapter.slice(0, 14);
    if (restated.length) extractStatementRows(ctx, readStatementTables(restated, scale), 'Restated Financial Statements', 0.95);
    // a chapter that prints the company's own accounts first and the group's after them: both are read,
    // and where the two differ the group's stand, as everywhere else in the document
    const own = ownAccountPages(chapter);
    if (own.size && restated.some((p) => own.has(p.pageNo)) && chapter.some((p) => !own.has(p.pageNo) && p.pageNo > Math.min(...own))) {
      const group = chapter.filter((p) => !own.has(p.pageNo) && p.pageNo > Math.min(...own) && !restated.includes(p)).slice(0, 14);
      const before = ctx.out.length;
      if (group.length) extractStatementRows(ctx, readStatementTables(group, scale), 'Restated Financial Statements', 0.95);
      // a chapter of the group's accounts holds its main lines: without them these pages were notes
      const read = ctx.out.slice(before);
      if (!['fin.revenue', 'fin.totalAssets'].every((k) => read.some((c) => c.fieldKey === k))) ctx.out.length = before;
      else {
        const key = (c: Candidate) => `${c.fieldKey}@${c.period}`;
        const ofGroup = new Set(read.map(key));
        ctx.out = ctx.out.filter((c) => !(c.citation.page !== null && own.has(c.citation.page) && ofGroup.has(key(c))));
      }
    }
  }
  // the periods the statements report: the ratio tables below are read only for these
  const statementPeriods = new Set(ctx.out.flatMap((c) => (c.fieldKey.startsWith('fin.') && c.period ? [c.period] : [])));
  // Second readings of the same figures, from the tables that repeat them (summaryTables.ts). The
  // table of selected financial information in "Summary of the Offer Document", where the
  // prospectus has that chapter:
  const offerSummary = pagesOfOptionalChapter(ctx.parsed, CH.offerSummary.section);
  if (offerSummary.length) readSummaryTables(ctx, offerSummary, { locator: 'Summary of the Offer Document: summary of financial information', kpiLocator: 'Summary of the Offer Document: key performance indicators', confidence: 0.94 });
  // the accounting ratios table
  const otherFinancial = pagesIn(ctx.parsed, CH.otherFinancial).slice(0, 6);
  extractAccountingRatios(ctx, otherFinancial, statementPeriods);
  // and its earnings per share and return on net worth, which "Basis for Offer Price" also prints
  // (the net asset value and EBITDA of this table are read just above and below)
  readSummaryTables(ctx, otherFinancial, { locator: 'Other Financial Information: accounting ratios', only: new Set(['fin.epsBasic', 'fin.epsDiluted', 'val.ronw']), confidence: 0.93 });
  extractCapitalisation(ctx, pagesIn(ctx.parsed, CH.capitalisation).slice(0, 3), statementPeriods);
  extractKpiTable(ctx, pagesIn(ctx.parsed, BASIS_FOR_PRICE), statementPeriods);
  // EBITDA where the company's own indicators print only an adjusted measure, or none
  extractPlainEbitda(ctx, otherFinancial, statementPeriods);
  // the figures still blank, from any row of the document that bears their name
  if (options.statements !== false) fillFromRows(ctx, null);
  // and the facts of the issue and per-share figures still blank, by the words beside them
  fillGaps(ctx);
  classify(ctx);
  otherYearEnd(ctx);
}
