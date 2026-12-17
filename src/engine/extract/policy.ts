// Investment Policy (scanned, redacted): OCR lines are split into numbered clauses, and each policy
// parameter is located by what the clause says rather than by its number, so a policy numbered or
// worded another way still works. The clause reference is kept as printed ("4.1", "4.1.2", "4(a)",
// "5(b)(iii)", "Para 5", "Clause 7") and shown next to every check. A threshold is read only from
// a clause on its subject that states it with a limit word ("at least", "shall not exceed", "or
// above"); anything else is left unread, and its check goes to manual review.

import type { Candidate, Line, ParsedPage, TableValue } from '../types';
import { parseDate } from '../util/dates';
import { parseNumber, shiftDecimal } from '../util/numbers';
import { add, confidenceForPage, ExtractContext, firstFlat, lineBox, noteAbsent, noteUnread } from './common';
import { DEFAULT_PARAMS } from '../params';
import { FIELD_MAP } from '../catalog/fields';
import { BANK_PROFIT, cleanScan, NEEDS_APPROVAL, OF_A_LIMIT, SPECIAL_ENTITY, TRACK, namesOther, readPolicyHead, readPolicyRows, STATED_ONLY, STATUTORY, type RowRead } from './policyRows';
import { boardNamed, policyParts, type PolicyBoard } from './policyParts';

export interface PolicyClause {
  /** the reference as printed: "4.1", "4.1.2", "4(a)", "5(b)(iii)", "Para 5", "Clause 7(a)" */
  clause: string;
  heading: string | null;
  /** the clause's own text, its reference first */
  text: string;
  /** the text of the clauses it stands under (the section, the parent clause), for its subject */
  context: string;
  page: ParsedPage;
  /** its lines on its first page */
  lines: Line[];
}

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** OCR variants of the minus in ratings ("BBB–", "BBB—", "BBB _", "BBB(-)") become "-". */
export function normRating(s: string): string {
  return s.toUpperCase().replace(/\s+/g, '').replace(/\(([+\-–—−])\)/g, '$1').replace(/[–—−_~]/g, '-').trim();
}

// ------------------------------------------------------------------------------- clause numbering

const ROMAN = /^(?:i{1,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xv)$/;
const SUBS = String.raw`(?:\s?\((?:[a-z]{1,4}|\d{1,2})\))*`;
/** "Para 5", "Clause 7.1(a)", "Section 4", "Article 3", "Rule 2": the word is part of the reference */
const WORD_MARK = new RegExp(String.raw`^(Para(?:graph)?|PARA(?:GRAPH)?|Clause|CLAUSE|Section|SECTION|Article|ARTICLE|Rule|RULE)\s+(\d{1,2}(?:\.\d{1,2}){0,3})(${SUBS})\s*[.:)\-–—]?\s+(?=\S)`);
/** "4.1 Credit rating", "4.1.2 The", "4.1(a) the" */
const DECIMAL_MARK = new RegExp(String.raw`^(\d{1,2}(?:\.\d{1,2}){1,3})\.?(${SUBS})\s*[.:)]?\s+(?=\S)`);
/** "4. ELIGIBILITY", "5) The Bank", "4(a) the issuer", "4 (a) The" */
const SECTION_MARK = new RegExp(String.raw`^(\d{1,2})(?:[.)]|(?=\s?\((?:[a-z]{1,4}|\d{1,2})\)))(${SUBS})\s*[.:)]?\s+(?=\S)`);
/** "(a) the issuer", "(iii) ...", "(2) ...", "a) ...", "iii) ..." */
const ITEM_MARK = /^(?:\(([a-z]{1,4}|\d{1,2})\)|([a-z]{1,4})\))\s*[.:]?\s+(?=\S)/;

/** "(a)(iii)" -> ["a", "iii"] */
const subParts = (s: string) => [...s.matchAll(/\((\w+)\)/g)].map((m) => m[1]);

const runKey = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/[^a-z#]+/g, '');

/**
 * A line in the head or foot of most pages (the running title, "Page 3 of 6"). Only the first and
 * last lines of a page can be one, and never a line with a figure and its unit: "Rs. 25 crore." and
 * "Rs. 50 crore." wrapped onto lines of their own on two pages are the policy's text.
 */
function runningLines(pages: ParsedPage[]): Set<string> {
  const seen = new Map<string, Set<number>>();
  for (const p of pages) {
    const edge = p.lines.length <= 6 ? p.lines : [...p.lines.slice(0, 3), ...p.lines.slice(-3)];
    for (const l of edge) {
      if (FIGURE.test(l.text)) continue;
      const k = runKey(l.text);
      if (k.replace(/#/g, '').length < 8) continue;
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k)!.add(p.pageNo);
    }
  }
  const out = new Set<string>();
  if (pages.length < 2) return out;
  for (const [k, ps] of seen) if (ps.size >= 2 && ps.size >= Math.ceil(pages.length * 0.3)) out.add(k);
  return out;
}

function isRunning(text: string, running: Set<string>): boolean {
  const t = text.trim();
  // "|", "6": a stray mark or a page number; "25%." wrapped onto a line of its own is text
  if (!/[A-Za-z]{2}/.test(t) && !/\d\s*%/.test(t)) return true;
  if (/\bpage\s+[\divxl]+\s+of\s+[\divxl]+\b/i.test(t)) return true;
  return running.has(runKey(t));
}

/** "1. Purpose 2. Scope 3. Definitions 4. Eligibility ...": the contents, not a clause */
const isContents = (t: string) => (t.match(/\b\d{1,2}\.\s+[A-Z][a-z]+/g) ?? []).length >= 3;

/** an unnumbered heading in capitals ("ANNEX A - RATING SCALE", "EXPOSURE LIMITS"): it ends a clause */
const isBareHeading = (t: string) => {
  const letters = t.replace(/[^A-Za-z]/g, '');
  return t.length <= 70 && letters.length >= 6 && letters === letters.toUpperCase() && /\s/.test(t.trim());
};

interface Mark {
  /** the level of the number: 0 a section ("4."), 1 a decimal ("4.1", "4.1.2"), 2 a lettered item, 3 a roman one */
  level: number;
  /** the reference as printed, without its parents (for an item) */
  own: string;
  /** a word-led reference ("Para 5") keeps its word */
  word: string | null;
  number: string | null;
  subs: string[];
}

/** the roman numeral after an "(i)", "(v)" or "(x)" that could also be a letter, and the letter after it */
const ROMAN_NEXT: Record<string, string> = { i: 'ii', v: 'vi', x: 'xi' };
const LETTER_NEXT: Record<string, string> = { i: 'j', v: 'w', x: 'y' };

/**
 * The clause mark at the start of a line. "(i)" right after "(h)" (and "(v)" after "(u)", "(x)"
 * after "(w)") may be the next letter or the first roman item under "(h)": `romanAfter` decides.
 */
function markOf(t: string, lastLetter: string | null, romanAfter: (tok: string) => boolean): Mark | null {
  let m = WORD_MARK.exec(t);
  if (m) {
    const word = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
    return { level: m[2].includes('.') ? 1 : 0, own: `${word} ${m[2]}`, word, number: m[2], subs: subParts(m[3]) };
  }
  m = DECIMAL_MARK.exec(t);
  if (m && (/^["“'‘(A-Z]/.test(t.slice(m[0].length)) || m[2])) return { level: 1, own: m[1], word: null, number: m[1], subs: subParts(m[2]) };
  m = SECTION_MARK.exec(t);
  if (m && (/^["“'‘(A-Z]/.test(t.slice(m[0].length)) || m[2])) return { level: 0, own: m[1], word: null, number: m[1], subs: subParts(m[2]) };
  m = ITEM_MARK.exec(t);
  if (m) {
    const tok = m[1] ?? m[2];
    if (/^[a-z]{2,4}$/.test(tok) && !ROMAN.test(tok)) return null; // "(ab)" is not a clause mark
    const nextLetter = lastLetter && lastLetter.length === 1 ? String.fromCharCode(lastLetter.charCodeAt(0) + 1) : null;
    const roman = ROMAN.test(tok) && (tok !== nextLetter || romanAfter(tok));
    return { level: roman ? 3 : 2, own: `(${tok})`, word: null, number: null, subs: [] };
  }
  return null;
}

/**
 * The numbered clauses of the policy, in reading order. Each keeps its reference as printed, with
 * the references of the clauses it stands under ("(iii)" under "5(b)" is "5(b)(iii)"), its text
 * with continuation lines, and the text of those parents for its subject. Running heads and feet,
 * the contents line and stray marks are left out.
 */
export function readClauses(pages: ParsedPage[], partStarts?: Set<Line>): PolicyClause[] {
  const running = runningLines(pages);
  const out: PolicyClause[] = [];
  // the open clause at each level (section, decimal, letter, roman), for the references and the
  // subject of the clauses under it; a parent's text is complete when its first child starts
  type Open = { ref: string; text: () => string; letter?: string };
  const stack: (Open | null)[] = [null, null, null, null];
  let cur: PolicyClause | null = null;
  // the line before ended a sentence or was a heading: a reference with its word ("Section 2 of the
  // Act") at the start of a line that only continues a sentence is not a new clause
  let ended = true;
  const flat = pages.flatMap((page) => page.lines.map((line) => ({ page, line, t: line.text.replace(/^[|•·*>\s]+/, '').trim() })));
  // the next item mark ("(ii)") before the next numbered clause, for an "(i)" that may be a letter
  const nextItem = (from: number): string | null => {
    for (let j = from + 1; j < Math.min(flat.length, from + 40); j++) {
      const t = flat[j].t;
      if (!t || isRunning(t, running)) continue;
      if (WORD_MARK.test(t) || DECIMAL_MARK.test(t) || SECTION_MARK.test(t)) return null;
      const m = ITEM_MARK.exec(t);
      if (m) return m[1] ?? m[2];
    }
    return null;
  };
  const close = () => {
    if (cur) {
      const body = cur.text.replace(/^\S+(?:\s+\d[\d.]*)?(?:\s?\(\w+\))*\s*[.:)\-–—]?\s*/, '');
      // a heading on its own ("Para 4 Eligibility") is not a clause; a lead-in to items ("Limits:") is
      const headingOnly = isBareHeading(body) || (body.length < 25 && !/\d/.test(body) && !/[.;:]\s*$/.test(body));
      if (body.length >= 8 && !headingOnly) out.push(cur);
    }
    cur = null;
  };
  const opened = (clause: PolicyClause): (() => string) => () => clause.text;
  // the decimal clauses by reference, for the subject of a deeper one ("3.1" over "3.1.1")
  const decimals = new Map<string, () => string>();
  for (let i = 0; i < flat.length; i++) {
    {
      const { page, line, t } = flat[i];
      if (!t || isRunning(t, running) || isContents(t)) continue;
      // "(i)" after "(h)": a roman item under it when "(ii)" follows, the next letter when "(j)"
      // follows; otherwise a roman item when "(h)" leads into items ("Limits:")
      const romanAfter = (tok: string) => {
        const next = nextItem(i);
        if (next === ROMAN_NEXT[tok]) return true;
        if (next === LETTER_NEXT[tok]) return false;
        return /:\s*$/.test(stack[2]?.text() ?? '');
      };
      let mark = markOf(t, stack[2]?.letter ?? null, romanAfter);
      if (mark?.word && cur && !ended) mark = null;
      if (!mark) {
        // a heading that opens another part of the policy, a label on a line of its own ("Internal
        // limits:"), and a line that starts further left after a full stop all end a numbered item
        const outdent = cur !== null && ended && cur.page === page && line.x0 < cur.lines[0].x0 - 8 && /^[A-Z]/.test(t);
        const item = cur !== null && stack[0]?.ref !== undefined && cur.text.length >= 40;
        const label = item && ended && /^[A-Z][A-Za-z ,/&-]{2,40}:$/.test(t) && t.split(/\s+/).length <= 5;
        if (cur && (partStarts?.has(line) || outdent || label)) {
          close();
          ended = true;
          continue;
        }
        // a heading without a number (an annex) ends the clause before it; nothing under it is a
        // clause until a number comes. The heading of a section on a line of its own does not.
        const sectionHead = cur !== null && stack[0]?.ref === cur.clause && cur.text.length < 60 && !stack[1];
        if (isBareHeading(t) && !sectionHead) {
          close();
          stack.fill(null);
          ended = true;
          continue;
        }
        if (cur) {
          cur.text += ` ${t}`;
          if (cur.page === page) cur.lines.push(line);
        }
        ended = /[.:;]\s*$/.test(t) || isBareHeading(t);
        continue;
      }
      close();
      let ref: string;
      // the level the clause itself holds: "4(b)" and "4.1(a)" are lettered items under 4 and 4.1
      let at = mark.level;
      if (mark.level <= 1) {
        ref = `${mark.own}${mark.subs.map((s) => `(${s})`).join('')}`;
        if (mark.subs.length) {
          if (stack[mark.level]?.ref !== mark.own) {
            stack[mark.level] = { ref: mark.own, text: () => '' };
            for (let i = mark.level + 1; i < stack.length; i++) stack[i] = null;
          }
          at = mark.subs.length > 1 && ROMAN.test(mark.subs[mark.subs.length - 1]) ? 3 : 2;
        } else for (let i = mark.level + 1; i < stack.length; i++) stack[i] = null;
      } else {
        const parent = (mark.level === 3 ? stack[2] : null) ?? stack[1] ?? stack[0];
        ref = parent ? `${parent.ref}${mark.own}` : mark.own;
        if (mark.level === 2) stack[3] = null;
      }
      const parts = mark.level === 1 && mark.number ? mark.number.split('.') : [];
      const above = parts.slice(1, -1).map((_, i) => decimals.get(parts.slice(0, i + 2).join('.'))?.() ?? '');
      const context = [...stack.slice(0, Math.min(at, 1)).map((x) => x?.text() ?? ''), ...above, ...stack.slice(1, at).map((x) => x?.text() ?? '')]
        .filter(Boolean)
        .join(' ');
      const hd =
        /^\S+(?:\s+\d{1,2}(?:\.\d{1,2})*)?(?:\s?\(\w+\))*\s*[.:)\-–—]?\s+([A-Z][A-Za-z\- ]{2,50}?):\s/.exec(t) ??
        (mark.level === 0 && !mark.subs.length ? /^\S+(?:\s+\d{1,2})?\s*[.:)\-–—]?\s+([A-Z][A-Za-z\s\-&]{3,60})$/.exec(t) : null);
      cur = { clause: ref, heading: hd ? hd[1].trim() : null, text: t, context, page, lines: [line] };
      if (mark.level === 1 && mark.number && !mark.subs.length) decimals.set(mark.number, opened(cur));
      const lastSub = mark.subs[mark.subs.length - 1];
      stack[at] = { ref: at === mark.level ? (mark.level <= 1 ? mark.own : ref) : ref, text: opened(cur), ...(at === 2 ? { letter: mark.level <= 1 ? lastSub : mark.own.slice(1, -1) } : {}) };
      if (at === 2) stack[3] = null;
      ended = /[.:;]\s*$/.test(t) || !!hd;
    }
  }
  close();
  return out;
}

// ------------------------------------------------------------------------------- thresholds

interface Read {
  value: number | string;
  precision?: number;
  note?: string;
  /** where the words read start and end in the text given */
  at: number;
  end: number;
}
type Reader = (text: string) => Read | null;

interface Param {
  key: string;
  label: string;
  /** the subject of the clause (tested on the clause and the clauses it stands under) */
  where: RegExp;
  /** a part of a clause on another subject that also says these words: nothing is read from it */
  unless?: RegExp;
  /** the words that name this subject when it stands beside another of its kind (default: where) */
  rivalAs?: RegExp;
  read: Reader;
  /**
   * A VeriIPO check, not one of the problem statement's: a policy may have no clause on it. These
   * words, found nowhere in the policy, mean it has none.
   */
  own?: { topic: RegExp };
}

const UNIT_EXP: [RegExp, number, string][] = [
  [/^(?:crores?|cr\.?|crs\.?)$/i, 7, 'crore'],
  [/^(?:lakhs?|lacs?|lakh)$/i, 5, 'lakh'],
  [/^(?:millions?|mn)$/i, 6, 'million'],
  [/^(?:billions?|bn)$/i, 9, 'billion'],
];
const AMOUNT = String.raw`(?:(?:Rs\.?|₹|INR)\s*)?([\d,]+(?:\.\d+)?)\s*(crores?|cr\.?|crs\.?|lakhs?|lacs?|millions?|mn|billions?|bn)\b`;
const PCT = String.raw`(\d{1,3}(?:\.\d+)?)\s*(?:%|per\s?cent|percent)`;
/** a figure with its unit: never a running head or foot */
const FIGURE = new RegExp(`${AMOUNT}|${PCT}`, 'i');
const MAX_WORDS = String.raw`(?:not\s+(?:exceed|be\s+(?:more|greater|higher)\s+than|be\s+above|go\s+beyond)|exceed(?:ing)?\s+not|be\s+(?:capped|limited|restricted)\s+(?:at|to)|(?:is|are)\s+(?:capped|limited)\s+(?:at|to)|capped\s+at|limited\s+to|up\s?to|a\s+maximum\s+of|maximum(?:\s+of)?|ceiling\s+of|not\s+more\s+than|no\s+more\s+than|subject\s+to\s+(?:a\s+)?(?:maximum|ceiling|cap|limit)\s+of)`;
const MIN_WORDS = String.raw`(?:at\s+least|not\s+(?:be\s+)?(?:less|lower)\s+than|no\s+(?:less|lower)\s+than|a\s+minimum\s+of|minimum(?:\s+of)?|of\s+not\s+less\s+than)`;
const OR_MORE = String.raw`(?:or\s+(?:more|above|higher|greater)|and\s+above)`;
/** up to six words between the limit word and its figure: "shall not exceed an amount of Rs. 50 crore" */
const GAP = String.raw`(?:[\s,:]+[^\s\d%₹]+){0,6}?[\s,:]+`;

/** "80% of the stop-loss limit": an alert level on a limit, not the limit */
const ofALimit = (m: RegExpExecArray, i: number) => OF_A_LIMIT.test(m.input.slice(m.index + m[0].lastIndexOf(m[i]) + m[i].length).replace(/^\s*(?:%|per\s?cent|percent)/i, ''));

const span = (m: RegExpExecArray) => ({ at: m.index, end: m.index + m[0].length });

function amount(m: RegExpExecArray | null, i: number): Read | null {
  if (!m) return null;
  const p = parseNumber(m[i]);
  const u = UNIT_EXP.find(([re]) => re.test(m[i + 1]));
  if (p.value === null || !u) return null;
  return { value: shiftDecimal(p.value, u[1]), precision: shiftDecimal(Math.pow(10, -p.decimals), u[1]), note: `Stated as Rs. ${m[i]} ${u[2]}`, ...span(m) };
}

const pct = (m: RegExpExecArray | null, i = 1): Read | null => (m && !ofALimit(m, i) ? { value: Number(m[i]), precision: m[i].includes('.') ? Math.pow(10, -m[i].split('.')[1].length) : 1, ...span(m) } : null);

/** the reading that starts first in the text */
const earliest = (...rs: (Read | null)[]): Read | null => rs.reduce<Read | null>((a, r) => (r && (!a || r.at < a.at) ? r : a), null);

/** every reading in the text, in order */
function readAll(read: Reader, text: string): Read[] {
  const out: Read[] = [];
  let pos = 0;
  while (pos < text.length) {
    const r = read(text.slice(pos));
    if (!r) break;
    out.push({ ...r, at: r.at + pos, end: r.end + pos });
    pos += Math.max(r.end, 1);
  }
  return out;
}

const maxAmount: Reader = (t) => amount(new RegExp(MAX_WORDS + GAP + AMOUNT, 'i').exec(t), 1);
const minAmount: Reader = (t) => earliest(amount(new RegExp(MIN_WORDS + GAP + AMOUNT, 'i').exec(t), 1), amount(new RegExp(AMOUNT + String.raw`\s+` + OR_MORE, 'i').exec(t), 1));
const minPct: Reader = (t) => earliest(pct(new RegExp(MIN_WORDS + GAP + PCT, 'i').exec(t)), pct(new RegExp(PCT + String.raw`\s+` + OR_MORE, 'i').exec(t)));

/** a rating as printed: "BBB-", "BBB (-)", "[ICRA]A+", "BBB –"; capitals only, so "a rating of" is not "A" */
const RATING = String.raw`(?:\[?(?:CRISIL|ICRA|CARE|IND|BWR|ACUITE|Acuite|Infomerics|INFOMERICS)\]?\s*)?((?:AAA|AA|A|BBB|BB|B|C|D)\s?(?:\(\s?[+\-–—−]\s?\)|[+\-–—−_~](?![\w]))?)(?![A-Za-z])`;

function readRating(t: string): Read | null {
  const pats = [
    new RegExp(RATING + String.raw`\s*(?:or|and)\s+(?:above|better|higher)`, 'g'),
    new RegExp(String.raw`(?:[Nn]ot\s+(?:be\s+)?(?:below|lower\s+than|less\s+than)|[Nn]o\s+lower\s+than|[Aa]t\s+least|[Mm]inimum\b[^.;]{0,40}?\b(?:of|at|is)|[Mm]inimum(?:\s+(?:long[\s-]term\s+)?(?:credit\s+)?rating)?\s*:?|\b[Rr]ated)\s+` + RATING, 'g'),
  ];
  const found = pats.map((re) => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) if (m[1][0] === m[1][0].toUpperCase()) return { value: normRating(m[1]), ...span(m) };
    return null;
  });
  return earliest(...found);
}

function readOutlook(t: string): Read | null {
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1).toLowerCase();
  const of = (m: RegExpExecArray | null): Read | null => (m ? { value: cap(m[1]), note: m.slice(2).some((x) => x && /better|positive/i.test(x)) ? 'or better' : undefined, ...span(m) } : null);
  return earliest(
    of(/(?:with\s+an?\s+)?(Positive|Stable|Developing)\s+(or\s+(?:better|positive)\s+)?outlook(\s+or\s+better)?/i.exec(t)),
    of(/outlook\b[^.;]{0,40}?(?:\bof|\bbe|\bis|:)\s+(?:at\s+least\s+)?(Positive|Stable)(\s+or\s+(?:better|positive))?/i.exec(t)),
  );
}

function readYears(t: string): Read | null {
  const of = (m: RegExpExecArray | null): Read | null => {
    if (!m) return null;
    const n = WORD_NUM[m[1].toLowerCase()] ?? (/^\d{1,2}$/.test(m[1]) ? Number(m[1]) : NaN);
    return Number.isFinite(n) && n > 0 ? { value: n, ...span(m) } : null;
  };
  return earliest(
    of(/(?:each\s+of\s+the|preceding|previous|last|past|immediately\s+preceding)\s+(\w+)(?:\s*\(\d\))?\s+(?:consecutive\s+|completed\s+|full\s+|preceding\s+)?(?:financial\s+|fiscal\s+)?years/i.exec(t)),
    of(/(\w+)(?:\s*\(\d\))?\s+consecutive\s+(?:financial\s+|fiscal\s+)?years/i.exec(t)),
  );
}

/**
 * The bank's holding limit. "Less than 1%" is a limit only as a requirement ("shall be less than",
 * "to be kept below"): "where the holding is below 5%, no report is needed" sets none. "Shall not
 * exceed 1%" allows 1%. The note keeps which of the two the clause says.
 */
function readHolding(t: string): Read | null {
  // "shall be less than 1%", never "shall not be less than 10%" (a minimum)
  const strict = pct(new RegExp(String.raw`\b(?:shall|must|should|will|may|is\s+to|are\s+to|to)\s+(?:(?!not\b|no\b|never\b)\w+\s+){0,4}?(?:less\s+than|below|lower\s+than|under)` + GAP + PCT, 'i').exec(t));
  const max = pct(new RegExp(`(?:${MAX_WORDS}|${BANK_HOLDS})` + GAP + PCT, 'i').exec(t));
  const r = earliest(strict, max);
  return r ? { ...r, note: r === strict ? 'less than' : 'not above' } : null;
}

/** "The Bank shall not hold more than 1%" */
const BANK_HOLDS = String.raw`\b(?:shall|must|should|will|may)\s+not\s+(?:hold|acquire|own|have)\s+(?:a\s+(?:holding|stake)\s+of\s+)?(?:more|greater|higher)\s+than`;
/** the bank's own holding, named as such: what makes a clause on free float one on the bank's holding too */
const BANK_HOLDING = /\b(?:holding|shareholding|stake)\s+of\s+the\s+bank\b|\bbank'?s\s+(?:\w+\s+)?(?:holding|shareholding|stake)\b|\bthe\s+bank\s+(?:shall|must|should|will|may)\s+not\s+(?:hold|acquire|own)\b/i;

function readCme(t: string, which: 'direct' | 'aggregate'): Read | null {
  const head = which === 'direct' ? String.raw`direct` : String.raw`(?:aggregate|total|overall)`;
  const re = new RegExp(head + String.raw`\s+(?:capital\s+market\s+exposure|CME|exposure\s+to\s+(?:the\s+)?capital\s+markets?)\b[^%;]{0,70}?` + PCT + String.raw`\s+of\s+(?:the\s+)?(?:Bank'?s\s+)?net\s?worth`, 'i');
  return pct(re.exec(t));
}

function readStopLoss(t: string): Read | null {
  return earliest(
    pct(new RegExp(PCT + String.raw`\s*(?:or\s+more\s+)?(?:below|under|lower\s+than|from|of)\s+(?:the\s+)?(?:acquisition|purchase|allotment|issue|buying|cost)`, 'i').exec(t)),
    pct(new RegExp(String.raw`(?:falls?|declines?|drops?|decline|fall|drop)\s+(?:of\s+|by\s+)?(?:more\s+than\s+|at\s+least\s+)?` + PCT, 'i').exec(t)),
  );
}

/** the data whose age a rule limits */
const DATA_WORDS = String.raw`\b(?:exposures?|utili[sz]ation|positions?|summary|summaries|data|figures|mid[\s-]?office|reports?|statements?)\b`;
const DAYS = String.raw`(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+(?:calendar\s+)?(days?|weeks?)\b`;

/**
 * The age the exposure data may have, in days, only as an age: "not older than 45 days", "not more
 * than 30 days old", "within the last 30 days before the proposal", "dated within 30 days of the
 * proposal", "an age of at most two weeks", "as on a date not earlier than 15 days before". A
 * deadline ("made within 90 days of approval", "prepared within 7 days of the month end", "within
 * the last 7 days of each quarter") is not one; a month has no fixed number of days, so "within a
 * month" is left for a person. The clause is one on the exposure data by its words or its section.
 */
function readAge(t: string): Read | null {
  const of = (m: RegExpExecArray | null): Read | null => {
    if (!m) return null;
    const n = WORD_NUM[m[1].toLowerCase()] ?? (/^an?$/i.test(m[1]) ? 1 : Number(m[1]));
    if (!Number.isFinite(n) || n <= 0) return null;
    const weeks = /^week/i.test(m[2]);
    return { value: weeks ? n * 7 : n, note: weeks ? `Stated as ${m[1]} ${m[2]}` : undefined, ...span(m) };
  };
  return earliest(
    of(new RegExp(String.raw`(?:not\s+(?:be\s+)?older\s+than|no\s+older\s+than)\s+` + DAYS, 'i').exec(t)),
    of(new RegExp(String.raw`(?:not\s+(?:be\s+)?more\s+than|no\s+more\s+than|at\s+most|a\s+maximum\s+of|maximum\s+of|not\s+exceeding|up\s?to)\s+` + DAYS + String.raw`\s+old\b`, 'i').exec(t)),
    of(new RegExp(String.raw`within\s+the\s+(?:last|preceding|previous)\s+` + DAYS + String.raw`(?=\s+(?:before|prior\s+to|preceding)\b|\s*[.;,]|\s*$|\s+of\s+the\s+(?:proposal|appraisal|investment|application|date)\b)`, 'i').exec(t)),
    of(new RegExp(String.raw`\b(?:dated|as\s+(?:on|at|of))\b[^.;]{0,30}?\bwithin\s+` + DAYS, 'i').exec(t)),
    of(new RegExp(String.raw`\b(?:age|vintage)\b[^.;]{0,40}?(?:not\s+exceed|not\s+be\s+more\s+than|no\s+more\s+than|a\s+maximum\s+of|maximum\s+of|at\s+most|up\s?to)\s+` + DAYS, 'i').exec(t)),
    of(new RegExp(String.raw`not\s+earlier\s+than\s+` + DAYS + String.raw`\s+(?:before|prior\s+to)`, 'i').exec(t)),
  );
}

/**
 * Words that set or bear on the age of data: a number of days, weeks or months, "older", "latest",
 * "fortnightly", "as at the end of the preceding month". Any of them in a sentence on the exposure
 * data means the policy has something on its age, even where no number of days can be read.
 */
const AGE_WORDS = String.raw`(?:\b(?:\d{1,3}|one|two|three|four|five|six|seven|a|an)\s+(?:calendar\s+|working\s+|business\s+)?(?:days?|weeks?|months?|quarters?)\b|\b(?:older|old|age|aged|stale|recent|latest|current|fresh|dated|preceding|previous|prior|fortnight\w*|daily|weekly|monthly|quarterly|vintage)\b|\bas\s+(?:on|at|of)\b|\bnot\s+earlier\s+than\b|\bend\s+of\s+(?:the\s+)?(?:month|week|quarter|day)\b)`;

/**
 * Words on how recent data must be, anywhere in a policy: with any of them, VeriIPO does not say the
 * policy has no rule on the age of the exposure data (a person looks).
 */
const RECENCY = /\bolder\s+than\b|\bnot\s+earlier\s+than\b|\b(?:days?|weeks?|months?)\s+old\b|\bas\s+(?:on|at|of)\s+(?:a|the)\s+date\b|\bwithin\s+the\s+(?:last|preceding|previous)\b|\blatest\b|\bmost\s+recent\b|\bfortnight\w*|\bstale\b|\bvintage\b|\bage\s+of\b|\bupdated\b|\bup[\s-]to[\s-]date\b|\b(?:end|close)\s+of\s+the\s+(?:preceding|previous|last)\b|\bpreceding\s+(?:month|week|quarter)\b|\b(?:daily|weekly|monthly)\s+(?:exposure|position|report|statement|summary|MIS)\b/i;
/** a number of days, weeks or months, or a frequency: in a clause on the exposure data, it bears on its age */
const TIME_WORDS = /\b(?:\d{1,3}|one|two|three|four|five|six|seven|a|an)\s+(?:calendar\s+|working\s+|business\s+)?(?:days?|weeks?|months?)\b|\b(?:daily|weekly|fortnightly|monthly)\b/i;

const INDUSTRY_GROUP = /\bindustr(?:y|ies)\b[^.;]{0,60}\bgroups?\b|\bgroups?\b[^.;]{0,60}\bindustr(?:y|ies)\b|\bsector\b[^.;]{0,60}\bgroups?\b|concentration/i;
const SINGLE_ISSUER = /single\s+(?:issuer|\[?IPO|company|entity|investee)|any\s+one\s+(?:issuer|company)|per\s+issuer|each\s+issuer/i;
const ANNUAL = /\bannual\b|\bfinancial\s+year\b|\bper\s+annum\b|\bin\s+a\s+year\b|\bfiscal\s+year\b/i;
const IPO_BOOK = /IPO\s+book|outstanding\s+(?:book|investments?|portfolio)|IPO\s+portfolio|book\s+of\s+IPO|held\s+at\s+any\s+(?:time|point)/i;
const MCAP = /market\s+capitali[sz]ation|market\s+cap\b|\bm-?cap\b/i;
const FREE_FLOAT = /free[\s-]+float|public\s+(?:share)?holding|public\s+float|(?:share)?holding\s+of\s+the\s+public|(?:held|owned)\s+by\s+the\s+public|non-?\s?promoter\s+(?:share)?holding/i;
/** amounts that are not any limit of the policy checks: a figure next to one of these is about it */
const OTHER_AMOUNTS = /\b(?:issue|offer)\s+size\b|\bsize\s+of\s+the\s+(?:issue|offer)\b|\bturnover\b|\brevenues?\b|\bnet\s+worth\b|\bapplication\s+(?:size|amount)\b/i;

export const POLICY_PARAMS: Param[] = [
  { key: 'pol.minRating', label: 'Minimum long-term rating', where: /credit\s+rating|\brating\b|\brated\b/i, read: readRating },
  { key: 'pol.minOutlook', label: 'Minimum outlook', where: /credit\s+rating|\brating\b|\brated\b|outlook/i, read: readOutlook },
  { key: 'pol.minMcap', label: 'Minimum post-issue market capitalisation', where: MCAP, read: minAmount },
  { key: 'pol.profitYears', label: 'Profit track record', where: /profit/i, unless: new RegExp(`${BANK_PROFIT.source}|\\bdefault(?:ed|s)?\\b`, 'i'), read: readYears },
  { key: 'pol.minFreeFloat', label: 'Minimum free float', where: FREE_FLOAT, unless: /\bholding\s+of\s+the\s+bank|bank'?s\s+holding/i, read: minPct },
  // the bank's own holding: not the promoters', not shares pledged, not the public's
  {
    key: 'pol.maxBankHolding',
    label: 'Maximum holding',
    where: /holding|shareholding|stake|\bthe\s+bank\s+(?:shall|must|should|will|may)\s+not\s+(?:hold|acquire|own)\b/i,
    // the banking law's own limit on shareholdings is another, higher one: it has its own check
    unless: new RegExp(`${FREE_FLOAT.source}|promoter|pledg|${STATUTORY.source}|${NEEDS_APPROVAL.source}|${SPECIAL_ENTITY.source}`, 'i'),
    rivalAs: BANK_HOLDING,
    read: readHolding,
  },
  { key: 'pol.maxIndustryGroup', label: 'Industry / group limit', where: INDUSTRY_GROUP, unless: SINGLE_ISSUER, read: maxAmount },
  { key: 'pol.maxIssuer', label: 'Single issuer limit', where: SINGLE_ISSUER, read: maxAmount },
  { key: 'pol.annualLimit', label: 'Annual IPO limit', where: ANNUAL, unless: new RegExp(`${SINGLE_ISSUER.source}|${INDUSTRY_GROUP.source}`, 'i'), read: maxAmount },
  { key: 'pol.cmeDirectPct', label: 'Direct CME limit', where: /capital\s+market|\bCME\b/i, read: (t) => readCme(t, 'direct') },
  { key: 'pol.cmeAggregatePct', label: 'Aggregate CME limit', where: /capital\s+market|\bCME\b/i, read: (t) => readCme(t, 'aggregate') },
  { key: 'pol.ipoSubLimit', label: 'IPO book limit', where: IPO_BOOK, unless: new RegExp(`${SINGLE_ISSUER.source}|${ANNUAL.source}`, 'i'), read: maxAmount },
  {
    key: 'pol.exposureMaxAgeDays',
    label: 'Maximum age of exposure data',
    where: /exposure|utili[sz]ation/i,
    read: readAge,
    own: { topic: new RegExp(String.raw`${DATA_WORDS}[^.]*${AGE_WORDS}|${AGE_WORDS}[^.]*${DATA_WORDS}`, 'i') },
  },
  { key: 'pol.stopLossPct', label: 'Stop-loss', where: /stop[\s-]?loss|exit\s+trigger|loss\s+trigger|cut[\s-]?loss/i, read: readStopLoss },
];

/**
 * Limits that a clause could mix up: the amounts (market capitalisation and the four book limits)
 * and the shares of capital (free float and the bank's holding). A clause on one of them is not
 * read for another just because the clause above it names that one.
 */
const FAMILY: Record<string, 'amount' | 'share'> = {
  'pol.minMcap': 'amount',
  'pol.maxIndustryGroup': 'amount',
  'pol.maxIssuer': 'amount',
  'pol.annualLimit': 'amount',
  'pol.ipoSubLimit': 'amount',
  'pol.minFreeFloat': 'share',
  'pol.maxBankHolding': 'share',
};

/** the other subjects a figure in a clause on this parameter could belong to */
function rivalsOf(p: Param): RegExp[] {
  const fam = FAMILY[p.key];
  if (!fam) return [];
  return [...POLICY_PARAMS.filter((q) => q !== p && FAMILY[q.key] === fam).map((q) => q.rivalAs ?? q.where), ...(fam === 'amount' ? [OTHER_AMOUNTS] : [])];
}

/** a definition ("'Free float' means ...", a clause under "3. DEFINITIONS") states no limit; "which means" explains, it does not define */
const DEFINES = /(?<!\b(?:by|which|that|this|it)\s)\bmeans\b|\bshall\s+mean\b|\bis\s+defined\s+as\b|\bhas\s+the\s+meaning\b/i;
const DEFINITIONS_HEAD = /(?:^|\s)(?:\d{1,2}(?:\.\d{1,2})*\.?|(?:Para(?:graph)?|Clause|Section|Article)\s+\d{1,2})\s+(?:definitions?|interpretation)\b/i;
const isDefinition = (c: PolicyClause) => DEFINES.test(c.text) || DEFINITIONS_HEAD.test(c.context);

/**
 * The parts of a clause that each state one thing: split at ";", at the end of a sentence (not at
 * "Rs." or "No."), and before ", and", "and the" or "and shall" that start another statement.
 */
function segmentsOf(text: string): string[] {
  return text
    .split(/;\s*|(?<=[a-z0-9%)\]"”])(?<!\b(?:Rs|No|Nos|Cl|Sr|Mr|Ms|Dr|viz|etc|approx|Ltd|Pvt|Co|i\.e|e\.g))\.\s+(?=[A-Z(“"])|,\s+(?=(?:and|but|while|whereas|provided|with)\s)|\s+(?=and\s+(?:(?:a|an|the|its|any)\s|(?:shall|must|may|should|will|is|are|not)\b))/)
    .map((s) => s.replace(AMOUNT_IN_WORDS, '$1').trim())
    .filter(Boolean);
}

/** "Rs. Two thousand one hundred crore (Rs. 2,100 crore)": the figure in brackets is the one read */
const AMOUNT_IN_WORDS = /(?:Rs\.?|Rupees|₹|INR)\s*[A-Za-z][A-Za-z\s,-]{2,90}?\s(?:crores?|lakhs?)\s*\(\s*((?:Rs\.?|₹|INR)?\s*[\d,]+(?:\.\d+)?\s*(?:crores?|cr\.?|lakhs?))\s*\)/gi;

const globalOf = (re: RegExp) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);

interface Mention {
  at: number;
  end: number;
  self: boolean;
}

/**
 * Where a text names the parameter's subject and the other subjects. A name inside a longer one of
 * the other side is part of it: "holding" in "public holding" names free float, not the bank's
 * holding; "shareholding" in "public shareholding" names free float.
 */
function mentionsIn(text: string, where: RegExp, rivals: RegExp[]): Mention[] {
  const all: Mention[] = [
    ...[...text.matchAll(globalOf(where))].map((m) => ({ at: m.index!, end: m.index! + m[0].length, self: true })),
    ...rivals.flatMap((re) => [...text.matchAll(globalOf(re))].map((m) => ({ at: m.index!, end: m.index! + m[0].length, self: false }))),
  ];
  return all.filter((a) => !all.some((b) => b.self !== a.self && b.at <= a.at && b.end >= a.end && b.end - b.at > a.end - a.at));
}

/**
 * Whose figure this is: the subject named last before it (or within the words read: "shall not
 * exceed, for any single issuer, Rs. 25 crore"); where none is named before it, the first named
 * after it ("shall not exceed Rs. 25 crore per issuer"). So "the investment in any one issuer shall
 * be capped at Rs. 20 crore in a financial year" is an issuer limit. A tie goes to the parameter's
 * own subject.
 */
function ownerOf(ms: Mention[], r: Read): 'self' | 'other' | null {
  const before = ms.filter((m) => m.at < r.end);
  const pick = before.length ? before.reduce((a, m) => (m.at > a.at || (m.at === a.at && m.self) ? m : a)) : ms.filter((m) => m.at >= r.end).reduce<Mention | null>((a, m) => (!a || m.at < a.at || (m.at === a.at && m.self) ? m : a), null);
  return pick ? (pick.self ? 'self' : 'other') : null;
}

/**
 * What a clause states for a parameter. The clause must be on its subject: by its own words, or by
 * the clause it stands under when its own words name no other limit of the same kind. A figure is
 * read from a part of the clause that names the subject, or that names no other subject (the
 * subject is then in the heading or the clause above). A figure named after another subject ("a
 * minimum issue size of Rs. 250 crore") is that subject's. Every figure read is kept, so two of
 * them go to a person rather than the first being taken.
 */
function readsIn(p: Param, c: PolicyClause): Read[] {
  if (isDefinition(c)) return [];
  const rivals = rivalsOf(p);
  const names = (t: string) => mentionsIn(t, p.where, rivals);
  const inText = names(c.text);
  const own = inText.some((m) => m.self);
  if (!own && !(names(c.context).some((m) => m.self) && !inText.some((m) => !m.self))) return [];
  const out: Read[] = [];
  for (const s of segmentsOf(c.text)) {
    if (p.unless?.test(s)) continue;
    // "a good track record of 5 years" is no rule on profit, unless the words speak of profit
    if (p.key === 'pol.profitYears' && TRACK.test(s) && !/profit/i.test(s)) continue;
    const ms = names(s);
    if (!ms.some((m) => m.self) && ms.some((m) => !m.self)) continue;
    for (const r of readAll(p.read, s)) if (ownerOf(ms, r) !== 'other') out.push(r);
  }
  return out;
}

/** The reference shown with a check: "Clause 4.1"; a reference printed with its word stays as printed ("Para 5(a)"). */
export function clauseLocator(ref: string): string {
  return /^[A-Za-z]/.test(ref) ? ref : `Clause ${ref}`;
}

/** a page read well enough to say what it does not contain */
const wellRead = (page: ParsedPage) => confidenceForPage(page, 0.95) >= DEFAULT_PARAMS.lowConfidenceThreshold && (page.text.match(/[A-Za-z]/g) ?? []).length >= 20;

export function extractPolicy(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const conf = (page: ParsedPage) => confidenceForPage(page, 0.95);
  let h = firstFlat(P, /(?:Policy\s+)?Version(?:\s+No\.?|\s+number)?[:;.\s]+v?(\d+(?:\.\d+)*)\b/i);
  if (h) {
    add(ctx, 'pol.version', h.match[1], { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf(h.page), method: 'ocr' });
    ctx.doc.versionLabel = `v${h.match[1]}`;
  }
  h = firstFlat(P, /(?:Effective\s+(?:date|from)|w\.?\s?e\.?\s?f\.?|with\s+effect\s+from)[:\s]+(\d{1,2}[\s\-/.]+[A-Za-z]{3,9}[\s\-/.,]+\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
  const eff = h ? parseDate(h.match[1].replace(/[.]/g, '-')) : null;
  if (h && eff) {
    add(ctx, 'pol.effectiveDate', eff, { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf(h.page), method: 'ocr' });
    ctx.doc.versionDate = eff;
  }
  const head = readPolicyHead(P.pages);
  if (!ctx.out.some((c) => c.fieldKey === 'pol.version') && head.version) {
    const { value, line, page } = head.version;
    add(ctx, 'pol.version', value, { raw: line.text, page, excerpt: line.text, bbox: lineBox([line]), confidence: conf(page), method: 'ocr' });
    ctx.doc.versionLabel = `v${value}`;
  }
  if (!ctx.out.some((c) => c.fieldKey === 'pol.effectiveDate') && head.effective) {
    const { value, line, page } = head.effective;
    add(ctx, 'pol.effectiveDate', value, { raw: line.text, page, excerpt: line.text, bbox: lineBox([line]), confidence: conf(page), method: 'ocr' });
    ctx.doc.versionDate = value;
  }

  // the second reader: table rows and loose statements; and the lines under headings on other asset
  // classes, whose limits give way to those stated elsewhere
  const parts = policyParts(P.pages);
  const rows = readPolicyRows(P, parts);
  const clauses = readClauses(P.pages, parts.starts);
  /** the board a clause is for: by its own words, or by the part it stands in */
  const boardOf = (c: PolicyClause): PolicyBoard | null => {
    const b = boardNamed(c.text) ?? parts.boards.get(c.lines[0]) ?? null;
    return b === 'both' ? null : b;
  };
  const mark = (c: Candidate | null, board: PolicyBoard | null) => {
    if (!c || !board) return;
    c.board = board;
    c.notes = [...(c.notes ?? []), `Stated for ${board === 'SME' ? 'SME' : 'mainboard'} issues`];
  };
  /** two values a person has to choose between: not one for each board */
  const rivals = (all: { value: unknown; board: PolicyBoard | null }[], mine: PolicyBoard | null) => new Set(all.filter((x) => x.board === mine || !x.board || !mine).map((x) => String(x.value))).size;
  const table: TableValue = { columns: ['Clause', 'Heading', 'Text', 'Page'], rows: clauses.map((c) => [c.clause, c.heading, c.text, c.page.pageNo]) };
  if (clauses.length) {
    add(ctx, 'pol.clauses', table, {
      raw: `${clauses.length} clauses`,
      page: clauses[0].page,
      excerpt: `${clauses.length} numbered clauses read by OCR`,
      confidence: Math.min(...clauses.map((c) => conf(c.page))),
      method: 'ocr',
    });
  }
  // Limits only the second reader reads: those stated as a share of the bank's funds, and the checks
  // made only where the policy states them. The clause a line belongs to is its reference.
  const addRows = (key: string): RowRead[] => {
    const all = rows.reads.filter((r) => r.key === key);
    const use = all.some((r) => !r.other) ? all.filter((r) => !r.other) : all;
    const seen = new Map<string, RowRead>();
    for (const r of use) if (!seen.has(`${r.board}|${r.value}`)) seen.set(`${r.board}|${r.value}`, r);
    for (const r of seen.values()) {
      const c = clauses.find((x) => x.lines.includes(r.lines[0]));
      const locator = c && !r.locator.startsWith('Row') ? clauseLocator(c.clause) : r.locator;
      const weak = r.joined || use.every((x) => x.outside);
      const n = rivals([...seen.values()], r.board);
      mark(add(ctx, key, r.value, {
        raw: r.raw,
        page: r.page,
        excerpt: r.raw,
        bbox: lineBox(r.lines),
        locator,
        confidence: weak ? Math.min(conf(r.page), DEFAULT_PARAMS.lowConfidenceThreshold - 0.05) : conf(r.page),
        method: 'ocr',
        notes: [locator, ...(r.notes ?? []), ...(n > 1 ? [`The policy text gives ${n} different values for this. A person picks the one that applies`] : [])],
        precision: r.precision ?? null,
      }), r.board);
    }
    return [...seen.values()];
  };
  const missing: string[] = [];
  const allText = P.pages.map((p) => p.text).join('\n').replace(/\s+/g, ' ');
  const poorPages = P.pages.filter((pg) => !wellRead(pg)).map((pg) => pg.pageNo);
  for (const p of POLICY_PARAMS) {
    // every value the policy states for it, each with the first clause that states it
    const byValue = new Map<string, { c: PolicyClause; r: Read; also: string[]; board: PolicyBoard | null }>();
    const isOut = (c: PolicyClause) => rows.outside.has(c.lines[0]);
    const mine = clauses.map((c) => ({ c, reads: readsIn(p, c) }));
    const mineRows = rows.reads.filter((r) => r.key === p.key);
    // a statement that names another kind of investment ("bonds rated AA- or better") gives way to
    // one that does not; a heading alone hides nothing, so a person sees every value
    const isOther = (c: PolicyClause) => namesOther(c.text);
    const plain = mine.some((x) => x.reads.length && !isOther(x.c)) || mineRows.some((r) => !r.other);
    const onlyOutside = !mine.some((x) => x.reads.length && !isOut(x.c) && !isOther(x.c)) && !mineRows.some((r) => !r.outside && !r.other);
    const OUT_NOTE = 'Stated under a heading on another kind of investment, and nowhere else. A person confirms that it applies to IPOs';
    const sure = (page: ParsedPage, joined = false) => (onlyOutside || joined ? Math.min(conf(page), DEFAULT_PARAMS.lowConfidenceThreshold - 0.05) : conf(page));
    for (const { c, reads } of mine)
      for (const r of plain && isOther(c) ? [] : reads) {
        const board = boardOf(c);
        const k = `${board}|${r.value}`;
        const e = byValue.get(k);
        if (!e) byValue.set(k, { c, r, also: [], board });
        else if (c.clause !== e.c.clause && !e.also.includes(c.clause)) e.also.push(c.clause);
      }
    const values = [...byValue.values()];
    // What the second reader read for it. The same value confirms the clause; another one is kept
    // beside it, so a person picks; alone, it is the reading.
    const others = new Map<string, RowRead>();
    for (const r of mineRows) {
      const k = `${r.board}|${r.value}`;
      if (!(plain && r.other) && !byValue.has(k) && !others.has(k)) others.set(k, r);
    }
    const stated = [...values.map((v) => ({ value: v.r.value, board: v.board })), ...others.values()];
    const unread = rows.notes.filter((n) => n.keys.includes(p.key));
    for (const n of unread) noteUnread(ctx, [p.key], n.text);
    for (const r of others.values()) {
      const n = rivals(stated, r.board);
      mark(add(ctx, p.key, r.value, {
        raw: r.raw,
        page: r.page,
        excerpt: r.raw,
        bbox: lineBox(r.lines),
        locator: r.locator,
        confidence: sure(r.page, r.joined),
        method: 'ocr',
        notes: [r.locator, ...(onlyOutside ? [OUT_NOTE] : []), ...(r.joined ? ['The label stands on the line below the figure. A person confirms that they belong together'] : []), ...(n > 1 ? [`The policy text gives ${n} different values for this. A person picks the one that applies`] : [])],
        precision: r.precision ?? null,
      }), r.board);
    }
    // Two values are both kept: the field is then a conflict, and a person picks the one that
    // applies (never the first one found)
    for (const { c, r, also, board } of values) {
      const locator = clauseLocator(c.clause);
      const notes = [`${locator}${c.heading ? ` (${c.heading})` : ''}`];
      if (r.note) notes.push(r.note);
      if (also.length) notes.push(`Also stated in ${also.map(clauseLocator).join(', ')}`);
      const same = values.filter((v) => v.board === board || !v.board || !board);
      if (same.length > 1) notes.push(`The policy states ${same.length} different values for this: ${same.map((v) => `${v.r.note?.replace(/^Stated as /, '') ?? v.r.value} in ${clauseLocator(v.c.clause)}`).join('; ')}. A person picks the one that applies`);
      mark(add(ctx, p.key, r.value, {
        raw: c.text,
        page: c.page,
        excerpt: c.text,
        bbox: lineBox(c.lines),
        locator,
        confidence: sure(c.page),
        method: 'ocr',
        notes: onlyOutside ? [...notes, OUT_NOTE] : notes,
        precision: r.precision ?? null,
      }), board);
    }
    const asShare = `${p.key}Pct` in FIELD_MAP ? addRows(`${p.key}Pct`) : [];
    if (values.length || others.size) continue;
    if (asShare.length) {
      noteAbsent(ctx, [p.key], `The policy states this limit as a share of the bank's funds (${asShare.map((r) => `${r.value}%`).join(', ')}), not as a rupee amount`);
      continue;
    }
    // A check of VeriIPO's own that the policy says nothing about: the policy has no such rule.
    // Said only when every page was read well and nothing in the text bears on the subject;
    // otherwise a person looks (and can record it as not in this policy).
    const timeInClause = clauses.some((c) => !isDefinition(c) && (p.where.test(c.text) || p.where.test(c.context)) && TIME_WORDS.test(c.text));
    if (p.own && clauses.length && !p.own.topic.test(allText) && !RECENCY.test(allText) && !timeInClause) {
      if (!poorPages.length) {
        noteAbsent(ctx, [p.key], `Not in this policy: VeriIPO read ${clauses.length} clauses on ${P.pages.length} pages and found none on the ${p.label.toLowerCase()}. If the policy has one, enter it with its clause and page`);
        continue;
      }
      ctx.notes.push(`No clause on the ${p.label.toLowerCase()} was found, but page${poorPages.length > 1 ? 's' : ''} ${poorPages.join(', ')} of the policy ${poorPages.length > 1 ? 'were' : 'was'} not read well enough to say the policy has none.`);
    }
    missing.push(p.label);
  }
  addRows('pol.techProfitRule');
  // The checks made only where the policy states them. Named without a limit that could be read, or
  // with pages too poor to say, a person looks; "not in this policy" is said only of a policy read well.
  const clean = cleanScan(allText);
  for (const s of STATED_ONLY) {
    const seen = rows.notes.filter((n) => n.seen && n.keys.includes(s.key));
    for (const n of seen) noteUnread(ctx, [s.key], n.text, n.board ?? undefined);
    if (addRows(s.key).length || seen.length) continue;
    const at = P.pages.find((pg) => s.topic.test(cleanScan(pg.text.replace(/\s+/g, ' '))));
    if (at || s.topic.test(clean)) noteUnread(ctx, [s.key], `The policy names a ${s.label}${at ? ` on page ${at.pageNo}` : ''}, but no figure was read for it`);
    else if (poorPages.length || allText.length < 200) noteUnread(ctx, [s.key], `No ${s.label} was found, but the policy was not read well enough to say it has none${poorPages.length ? ` (pages ${poorPages.join(', ')})` : ''}`);
    else noteAbsent(ctx, [s.key], `Not in this policy: no ${s.label} was found on its ${P.pages.length} page${P.pages.length > 1 ? 's' : ''}. If the policy has one, enter it with its clause and page`);
  }
  if (missing.length) ctx.notes.push(`Policy parameters not found in the document: ${missing.join(', ')}. The rules that need them go to manual review.`);
  if (/synthetic sample/i.test(P.pages.map((p) => p.text).join(' '))) ctx.notes.push('Document is marked as a synthetic sample.');
}
