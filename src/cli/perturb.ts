// Rewrites of a parsed document into another common print form, for the robustness bench
// (scripts/robustness-bench.ts). Each rule changes how something is written, never what it says:
// a date in another order, "Offer" for "Issue", "Rs." for the rupee sign, a bracketed negative
// with a minus sign. A value the engine reads from the pages as printed must be read from the
// rewritten pages too (an invariance test, as in metamorphic testing and CheckList: Chen, Cheung
// and Yiu 1998; Ribeiro, Wu, Guestrin and Singh 2020). A value that is lost shows a reader that
// depends on one print form, before a new IPO printed the other way shows it.
//
// The rules know nothing of any case: they are the print forms Indian offer documents use.

import type { Cell, Line, ParsedDocument, ParsedPage, SourceDocument } from '../engine/types';
import { detectPrintedPage, plainTypography } from '../engine/pdf/layout';
import { assignSections } from '../engine/pdf/sections';
import { sectionRoute } from './loadCase';

export interface Perturbation {
  id: string;
  /** what the rule changes, in words */
  what: string;
  /** the text of one cell, rewritten; `row` tells where the cell stands in its line */
  cell: (text: string, row: RowInfo) => string;
}

export interface RowInfo {
  /** the cell's index in its line */
  index: number;
  /** how many cells the line has */
  cells: number;
  /** true when the cells after the first are all figures (a table row with its label first) */
  figureRow: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_RE = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)';
const monthNo = (m: string) => {
  const i = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m.toLowerCase().slice(0, 3)));
  return i + 1;
};
const ordinal = (d: number) => `${d}${d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'}`;
const two = (n: number) => String(n).padStart(2, '0');

type DateForm = 'mdy' | 'dmy' | 'dmy-ordinal' | 'dots' | 'slashes' | 'short';

function renderDate(d: number, m: number, y: number, form: DateForm, upper: boolean): string {
  const name = upper ? MONTHS[m - 1].toUpperCase() : MONTHS[m - 1];
  switch (form) {
    case 'mdy':
      return `${name} ${d}, ${y}`;
    case 'dmy':
      return `${d} ${name} ${y}`;
    case 'dmy-ordinal':
      return `${ordinal(d)} ${name}, ${y}`;
    case 'dots':
      return `${two(d)}.${two(m)}.${y}`;
    case 'slashes':
      return `${two(d)}/${two(m)}/${y}`;
    case 'short':
      return `${two(d)}-${name.slice(0, 1)}${name.slice(1, 3).toLowerCase()}-${String(y).slice(2)}`;
  }
}

const valid = (d: number, m: number, y: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1990 && y <= 2099;

/** Every date written out in a cell, in the form asked for. A month name must start with a capital, so "may" the verb is left alone. */
export function rewriteDates(text: string, form: DateForm): string {
  const mdy = new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*((?:19|20)\\d{2})\\b`, 'gi');
  const dmy = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+|-)${MONTH_RE}\\.?,?(?:\\s+|-)((?:19|20)\\d{2})\\b`, 'gi');
  const num = /(?<![\d./-])(\d{1,2})([./-])(\d{1,2})\2((?:19|20)\d{2})(?![\d./-])/g;
  const cap = (s: string) => /^[A-Z]/.test(s);
  let out = text.replace(mdy, (all, mon: string, d: string, y: string) => (cap(mon) && valid(+d, monthNo(mon), +y) ? renderDate(+d, monthNo(mon), +y, form, mon === mon.toUpperCase()) : all));
  out = out.replace(dmy, (all, d: string, mon: string, y: string) => (cap(mon) && valid(+d, monthNo(mon), +y) ? renderDate(+d, monthNo(mon), +y, form, mon === mon.toUpperCase()) : all));
  out = out.replace(num, (all, d: string, _sep: string, m: string, y: string) => (valid(+d, +m, +y) ? renderDate(+d, +m, +y, form, false) : all));
  return out;
}

type FiscalForm = 'fiscal' | 'fy' | 'fy-range' | 'fy-short' | 'financial-year';

/** "Fiscal 2026", "FY 2025-26", "FY26", "Financial Year 2026": the year that ends is found and written in the form asked for. */
export function rewriteFiscal(text: string, form: FiscalForm): string {
  const re = /\b(Fiscal(?:\s+Year)?|FY|F\.Y\.|Financial\s+Year)(\s*)((?:20)?\d{2})(?:\s*[-–/]\s*((?:20)?\d{2}))?(?![\d,.]*\d)/g;
  return text.replace(re, (all, _w: string, _sp: string, a: string, b?: string) => {
    const full = (s: string) => (s.length === 2 ? 2000 + +s : +s);
    const end = b ? full(b) : full(a);
    if (b && full(b) !== full(a) + 1) return all;
    if (end < 2000 || end > 2099) return all;
    const range = `${end - 1}-${String(end).slice(2)}`;
    switch (form) {
      case 'fiscal':
        return `Fiscal ${end}`;
      case 'fy':
        return `FY ${end}`;
      case 'fy-range':
        return `FY ${range}`;
      case 'fy-short':
        return `FY${String(end).slice(2)}`;
      case 'financial-year':
        return `Financial Year ${range}`;
    }
  });
}

/** Phrases that are written one way in every offer document, whichever of "Offer" and "Issue" it uses. */
const KEEP = /\b(fresh\s+issues?|offer\s+for\s+sale|offers?\s+for\s+sale|bonus\s+issues?|rights\s+issues?|preferential\s+issues?|initial\s+public\s+offer(?:ing)?s?|public\s+issues?|issue\s+of\s+(?:equity\s+)?(?:shares|debentures|securities|bonus|warrants)|offer\s+documents?|offer\s+letters?|issued|issuer|issuers|issuing|offered|offering|offerings|offeree)\b/gi;

/** "Offer" becomes "Issue" and "Issue" becomes "Offer", in the case each is written in. */
export function swapOfferIssue(text: string): string {
  const kept: string[] = [];
  const held = text.replace(KEEP, (m) => {
    kept.push(m);
    return `\u0001${kept.length - 1}\u0002`;
  });
  const like = (from: string, to: string) => (from === from.toUpperCase() ? to.toUpperCase() : from[0] === from[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to);
  const swapped = held.replace(/\b(offer|issue)\b/gi, (m) => like(m, m.toLowerCase() === 'offer' ? 'issue' : 'offer'));
  return swapped.replace(/\u0001(\d+)\u0002/g, (_m, i: string) => kept[+i]);
}

const FIGURE = /^[(\-−–]?\s*(?:₹|Rs\.?|INR|`)?\s*\d[\d,]*(?:\.\d+)?\s*%?\s*\)?$/;
const isFigure = (t: string) => FIGURE.test(t.trim()) || /^(?:-|–|—|nil|n\.?a\.?)$/i.test(t.trim());

/** "(1,234.56)" written "-1,234.56". */
export function bracketsToMinus(text: string): string {
  const m = /^\(\s*((?:₹|Rs\.?|INR)?\s*\d[\d,]*(?:\.\d+)?)\s*\)$/.exec(text.trim());
  // "(1)" and "(12)" are footnote and list marks, not figures
  return m && !/^\d{1,2}$/.test(m[1]) ? `-${m[1]}` : text;
}

/** The digits before the decimal point grouped the Indian way (12,34,567) or in thousands (1,234,567). */
export function regroup(text: string, to: 'indian' | 'thousands'): string {
  const m = /^(\(?-?)(\d{1,3}(?:,\d{2,3})+)(\.\d+)?(\)?)$/.exec(text.trim());
  if (!m) return text;
  const digits = m[2].replace(/,/g, '');
  if (digits.length < 6) return text;
  let grouped: string;
  if (to === 'thousands') grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  else {
    const last3 = digits.slice(-3);
    const rest = digits.slice(0, -3);
    grouped = `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
  }
  return `${m[1]}${grouped}${m[3] ?? ''}${m[4]}`;
}

const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])([a-z']*)/g, (_m, a: string, b: string) => a.toUpperCase() + b);
const sentenceCase = (s: string) => {
  const low = s.toLowerCase();
  return low.replace(/[a-z]/, (c) => c.toUpperCase());
};
/** a row label that is words, not a code or a figure */
const isLabel = (t: string) => /[A-Za-z]{3}/.test(t) && !isFigure(t);

export const PERTURBATIONS: Perturbation[] = [
  { id: 'dates-day-month-year', what: 'every date written "31 March 2026"', cell: (t) => rewriteDates(t, 'dmy') },
  { id: 'dates-ordinal', what: 'every date written "31st March, 2026"', cell: (t) => rewriteDates(t, 'dmy-ordinal') },
  { id: 'dates-month-day-year', what: 'every date written "March 31, 2026"', cell: (t) => rewriteDates(t, 'mdy') },
  { id: 'dates-dots', what: 'every date written "31.03.2026"', cell: (t) => rewriteDates(t, 'dots') },
  { id: 'dates-slashes', what: 'every date written "31/03/2026"', cell: (t) => rewriteDates(t, 'slashes') },
  { id: 'dates-short', what: 'every date written "31-Mar-26"', cell: (t) => rewriteDates(t, 'short') },
  { id: 'fiscal-word', what: 'every financial year written "Fiscal 2026"', cell: (t) => rewriteFiscal(t, 'fiscal') },
  { id: 'fiscal-fy', what: 'every financial year written "FY 2026"', cell: (t) => rewriteFiscal(t, 'fy') },
  { id: 'fiscal-range', what: 'every financial year written "FY 2025-26"', cell: (t) => rewriteFiscal(t, 'fy-range') },
  { id: 'fiscal-short', what: 'every financial year written "FY26"', cell: (t) => rewriteFiscal(t, 'fy-short') },
  { id: 'fiscal-financial-year', what: 'every financial year written "Financial Year 2025-26"', cell: (t) => rewriteFiscal(t, 'financial-year') },
  { id: 'offer-issue', what: '"Offer" and "Issue" exchanged (Offer Price and Issue Price, Bid/Offer and Bid/Issue)', cell: (t) => swapOfferIssue(t) },
  { id: 'rupee-rs', what: 'the rupee sign written "Rs."', cell: (t) => t.replace(/₹\s*/g, 'Rs. ') },
  { id: 'rupee-inr', what: 'the rupee sign written "INR"', cell: (t) => t.replace(/₹\s*/g, 'INR ') },
  { id: 'rupee-backtick', what: 'the rupee sign read as "`" (a font that prints the sign on the backtick key)', cell: (t) => t.replace(/₹/g, '`') },
  { id: 'rs-rupee', what: '"Rs." written with the rupee sign', cell: (t) => t.replace(/\bRs\.?\s*(?=[\d(in])/g, '₹ ') },
  { id: 'scale-plural', what: '"million", "lakhs" and "crore" in the other number ("millions", "lakh", "crores")', cell: (t) => t.replace(/\b(million|lakhs?|crores?)\b/gi, (m) => (/s$/i.test(m) ? m.slice(0, -1) : m === m.toUpperCase() ? `${m}S` : `${m}s`)) },
  { id: 'scale-lacs', what: '"lakh" written "lac"', cell: (t) => t.replace(/\blakh(s?)\b/gi, (m, s: string) => (m === m.toUpperCase() ? `LAC${s}` : m[0] === 'L' ? `Lac${s}` : `lac${s}`)) },
  { id: 'scale-short', what: '"million" written "mn" and "crore" written "cr"', cell: (t) => t.replace(/\bmillions?\b/gi, 'mn').replace(/\bcrores?\b/gi, 'cr') },
  { id: 'negatives-minus', what: 'a negative figure in brackets written with a minus sign', cell: (t) => bracketsToMinus(t) },
  { id: 'grouping-thousands', what: 'figures grouped in thousands (1,234,567) where they were grouped the Indian way', cell: (t) => regroup(t, 'thousands') },
  { id: 'grouping-indian', what: 'figures grouped the Indian way (12,34,567) where they were grouped in thousands', cell: (t) => regroup(t, 'indian') },
  { id: 'labels-upper', what: 'the label of every table row in capitals', cell: (t, r) => (r.figureRow && r.index === 0 && isLabel(t) ? t.toUpperCase() : t) },
  { id: 'labels-title', what: 'the label of every table row With Each Word Capitalised', cell: (t, r) => (r.figureRow && r.index === 0 && isLabel(t) ? titleCase(t) : t) },
  { id: 'labels-sentence', what: 'the label of every table row in lower case after its first letter', cell: (t, r) => (r.figureRow && r.index === 0 && isLabel(t) ? sentenceCase(t) : t) },
  { id: 'dashes-hyphen', what: 'every dash written as a hyphen', cell: (t) => t.replace(/[–—−]/g, '-') },
  { id: 'dashes-en', what: 'the hyphen inside a word written as an en dash (Pre–Offer, Non–current)', cell: (t) => t.replace(/([A-Za-z])-([A-Za-z])/g, '$1–$2') },
  { id: 'dashes-nonbreaking', what: 'the hyphen inside a word written as a non-breaking hyphen (U+2011)', cell: (t) => t.replace(/([A-Za-z])-([A-Za-z])/g, '$1\u2011$2') },
  { id: 'minus-sign', what: 'a negative figure in brackets written with a true minus sign (U+2212)', cell: (t) => (bracketsToMinus(t) === t ? t : bracketsToMinus(t).replace(/^-/, '\u2212')) },
  { id: 'negatives-en-dash', what: 'a negative figure in brackets written with an en dash before it', cell: (t) => (bracketsToMinus(t) === t ? t : bracketsToMinus(t).replace(/^-/, '–')) },
  { id: 'hyphen-space', what: 'the hyphen inside a word written as a space (Pre Offer, Non current)', cell: (t) => t.replace(/\b(pre|post|non|sub|anti|co|re)-([A-Za-z])/gi, '$1 $2') },
  { id: 'slash-spaced', what: 'a slash between words written with spaces (Bid / Offer, P / E)', cell: (t) => t.replace(/([A-Za-z])\/([A-Za-z])/g, '$1 / $2') },
  { id: 'colon-spaced', what: 'a colon written with a space before it', cell: (t) => t.replace(/([A-Za-z)])\s*:(?=\s|$)/g, '$1 :') },
  { id: 'ampersand', what: '"and" between two words of a heading written "&"', cell: (t) => t.replace(/\b([A-Z][A-Za-z]+) and ([A-Z][A-Za-z]+)\b/g, '$1 & $2').replace(/\b([A-Z]{2,}) AND ([A-Z]{2,})\b/g, '$1 & $2') },
  { id: 'ampersand-and', what: '"&" between two words written "and"', cell: (t) => t.replace(/\b([A-Z][a-z]+) & ([A-Z][a-z]+)\b/g, '$1 and $2').replace(/\b([A-Z]{2,}) & ([A-Z]{2,})\b/g, '$1 AND $2') },
  { id: 'quotes-straight', what: 'curly quotation marks written straight', cell: (t) => t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'") },
  { id: 'quotes-curly', what: 'straight quotation marks written curly', cell: (t) => t.replace(/"([^"]*)"/g, '“$1”').replace(/(\w)'(\w)/g, '$1’$2') },
  { id: 'limited-ltd', what: '"Limited" written "Ltd."', cell: (t) => t.replace(/\bLimited\b/g, 'Ltd.').replace(/\bLIMITED\b/g, 'LTD.') },
  { id: 'percent-word', what: 'the per cent sign after a figure written with a space before it', cell: (t) => t.replace(/(\d)%/g, '$1 %') },
];

function rewriteLines(lines: Line[], p: Perturbation): Line[] {
  return lines.map((ln) => {
    const figureRow = ln.cells.length >= 2 && ln.cells.slice(1).every((c) => isFigure(c.text));
    const cells: Cell[] = ln.cells.map((c, index) => {
      // what the rule writes goes through the loader's own typography rule, as the page would have
      const text = plainTypography(p.cell(c.text, { index, cells: ln.cells.length, figureRow }));
      return text === c.text ? c : { ...c, text };
    });
    return { ...ln, cells, text: cells.map((c) => c.text).join(' ') };
  });
}

/** The offer documents a rule is applied to: public documents the issuer or the exchange printed, not the bank's own files. */
const REWRITTEN = new Set(['RHP', 'DRHP', 'ABRIDGED_PROSPECTUS', 'PRICE_BAND_AD', 'ANCHOR_ALLOCATION', 'EXCHANGE_ISSUE_INFO']);

/**
 * Applies one rule to every page of a parsed document, in place: the cells are rewritten, the
 * line and page texts joined from them as the loader joins them, and the printed page numbers
 * and chapters found again from the rewritten lines. Returns how many cells changed.
 */
export function perturbDocument(doc: SourceDocument, parsed: ParsedDocument, p: Perturbation): number {
  if (!REWRITTEN.has(doc.docType)) return 0;
  let changed = 0;
  const count = (before: Line[], after: Line[]) => {
    for (let i = 0; i < before.length; i++) for (let j = 0; j < before[i].cells.length; j++) if (before[i].cells[j].text !== after[i].cells[j].text) changed++;
  };
  for (const page of parsed.pages as ParsedPage[]) {
    const lines = rewriteLines(page.lines, p);
    count(page.lines, lines);
    page.lines = lines;
    page.text = lines.map((l) => l.text).join('\n');
    if (page.ocrAlt) {
      const alt = rewriteLines(page.ocrAlt.lines, p);
      page.ocrAlt = { lines: alt, text: alt.map((l) => l.text).join('\n') };
    }
    if (page.ocrBlock) {
      const block = rewriteLines(page.ocrBlock.lines, p);
      page.ocrBlock = { lines: block, text: block.map((l) => l.text).join('\n') };
    }
    page.printedPage = detectPrintedPage(page.lines, page.height);
  }
  if (changed) Object.assign(parsed, assignSections(parsed.pages, sectionRoute(), parsed.outline ?? []));
  return changed;
}
