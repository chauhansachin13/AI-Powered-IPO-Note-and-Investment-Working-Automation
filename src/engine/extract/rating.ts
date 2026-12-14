// Rating rationale: the press release a credit rating agency publishes when it assigns, reaffirms,
// upgrades or downgrades a rating. Each agency writes its symbols its own way: "CRISIL A/Stable",
// "[ICRA]A (Stable)", "CARE A-; Stable", "IND A/Stable", "ACUITE BBB" with the outlook in a cell or
// a sentence of its own, "IVR BBB+/ Stable", "BWR BBB-/Stable". The reader takes the current
// long-term rating and its outlook, the short-term rating, the rated instrument, the agency and the
// date of the release from the rating action table on the first pages, and leaves out the ratings
// the release gives as previous, withdrawn or "upgraded from".
//
// The rating is given as the prospectus reader gives it (the grade alone, "A+", with the outlook and
// the agency as separate fields), so that the two documents' readings can agree or, where the
// rating changed since the prospectus, stand as a conflict for a person to settle.

import type { Cell, Line, ParsedPage } from '../types';
import { findDates } from '../util/dates';
import { titleCase } from '../util/text';
import { add, lineBox, type ExtractContext } from './common';

interface Agency {
  short: string;
  /** the prefix of the agency's rating symbols */
  prefix: string;
  /** the agency's name as it signs its releases */
  full: RegExp;
}

const AGENCIES: Agency[] = [
  { short: 'CRISIL', prefix: 'CRISIL\\s+', full: /\bCRISIL Ratings Limited\b/i },
  { short: 'ICRA', prefix: '\\[ICRA\\]\\s*', full: /\bICRA Limited\b/i },
  { short: 'CARE', prefix: 'CARE\\s+', full: /\bCARE Ratings Limited\b/i },
  { short: 'India Ratings', prefix: 'IND\\s+', full: /\bIndia Ratings (?:and|&) Research(?: Private Limited| Pvt\.? Ltd\.?)?/i },
  { short: 'Acuité', prefix: 'ACUIT[EÉ]\\s+', full: /\bAcuit[eé] Ratings (?:and|&) Research Limited\b/i },
  { short: 'Infomerics', prefix: 'IVR\\s+', full: /\bInfomerics Valuation and Rating (?:Private |Pvt\.? )?(?:Limited|Ltd\.?)/i },
  { short: 'Brickwork', prefix: 'BWR\\s+', full: /\bBrickwork Ratings India (?:Private|Pvt\.?) (?:Limited|Ltd\.?)/i },
];

const OUTLOOK = '([Ss]table|STABLE|[Pp]ositive|POSITIVE|[Nn]egative|NEGATIVE|[Dd]eveloping|DEVELOPING|Rating Watch with (?:Positive|Negative|Developing) Implications)';
// the symbols are matched in capitals as the agencies print them: "Health Care A..." or "IND AS 37" is no rating
/**
 * A long-term grade; the suffix of a rating backed by another entity or by a structure ("A (CE)",
 * "A(SO)"); the sign of a rating watch some agencies print after the grade ("A+&"); the outlook where
 * printed right after it ("A/Stable", "A (Stable)", "A-; Stable").
 */
const longTerm = (a: Agency) =>
  new RegExp(`${a.prefix}(AAA|AA|A|BBB|BB|B|C|D)([+-]?)([&@#]?)(?:\\s*\\((CE|SO)\\))?([&@#]?)(?![0-9A-Za-z+-])(?:\\s*(?:\\/|;|\\(|\\|)?\\s*${OUTLOOK}\\)?)?`, 'g');
const shortTerm = (a: Agency) => new RegExp(`${a.prefix}(A[1-4]\\+?)(?![0-9])`, 'g');
/**
 * Words right before a rating that make it not the current one ("upgraded from", "revised from a
 * rating of", "from the level of", "earlier at", "earlier assigned", "previous rating of"): the
 * word, then only such linking words. In "from [ICRA]BBB to [ICRA]BBB+" the second is current, and
 * in "Term loan (enhanced from 100 crore) [ICRA]A" the rating is.
 */
const NOT_CURRENT_BEFORE = /\b(?:from|earlier|previously|previous|erstwhile|prior)(?:[\s'‘’"“”]+(?:a|an|the|its|rating|ratings|rated|grade|level|levels|assigned|at|of|was|were|is))*[\s'‘’"“”:([]{0,4}$/i;
const NOT_CURRENT_AFTER = /^\W{0,4}(?:\(\s*)?withdrawn\b/i;

interface Reading {
  grade: string;
  outlook: string | null;
  /** the sign of a rating watch printed with the grade */
  watch: string | null;
  /** CE (credit enhancement) or SO (structured obligation): a rating that rests on support, not the issuer alone */
  support: string | null;
  agency: Agency;
  page: ParsedPage;
  line: Line;
  /** what the row is for, from the cells before the rating */
  label: string;
}

const center = (c: Cell) => (c.x0 + c.x1) / 2;

/** The cell of a line that holds the character at `index` of the line's text (cells joined by spaces). */
function cellAt(line: Line, index: number): Cell | null {
  let start = 0;
  for (const c of line.cells) {
    if (index < start + c.text.length) return c;
    start += c.text.length + 1;
  }
  return null;
}

/** The cells of the headings "Previous ..." and "Current ..."/"Present ..." on a page, if it has both. */
function previousColumn(page: ParsedPage): { prev: number; cur: number } | null {
  for (const l of page.lines) {
    const p = l.cells.find((c) => /^(?:previous|earlier|existing)\b/i.test(c.text.trim()) && !/amount/i.test(c.text));
    const c = l.cells.find((x) => /^(?:current|present|revised|new)\b/i.test(x.text.trim()) && !/amount/i.test(x.text));
    if (p && c) return { prev: center(p), cur: center(c) };
  }
  return null;
}

/** The current long-term readings on the first pages of the release, and the short-term ones. */
function readings(pages: ParsedPage[]): { long: Reading[]; short: Reading[]; dropped: string[] } {
  const long: Reading[] = [];
  const short: Reading[] = [];
  const dropped: string[] = [];
  for (const page of pages) {
    const cols = previousColumn(page);
    for (const line of page.lines) {
      for (const a of AGENCIES) {
        for (const [re, into] of [[longTerm(a), long], [shortTerm(a), short]] as const) {
          let m: RegExpExecArray | null;
          while ((m = re.exec(line.text))) {
            const before = line.text.slice(0, m.index);
            const after = line.text.slice(m.index + m[0].length);
            const cell = cellAt(line, m.index);
            const support = into === long ? (m[4] ?? null) : null;
            const grade = into === long ? `${m[1].toUpperCase()}${m[2]}${support ? ` (${support})` : ''}` : m[1].toUpperCase();
            if (NOT_CURRENT_BEFORE.test(before) || NOT_CURRENT_AFTER.test(after)) {
              dropped.push(`${m[0].trim()} on page ${page.pageNo} (${NOT_CURRENT_AFTER.test(after) ? 'withdrawn' : 'a previous rating'})`);
              continue;
            }
            if (cols && cell && Math.abs(center(cell) - cols.prev) < Math.abs(center(cell) - cols.cur)) {
              dropped.push(`${m[0].trim()} on page ${page.pageNo} (in the column of previous ratings)`);
              continue;
            }
            // what the row rates: its first cell, where the rating stands in a later one
            const head = line.cells[0];
            const label = cell && head !== cell && !/^[\d,.\s]+$/.test(head.text) ? head.text.trim() : '';
            into.push({ grade, outlook: into === long ? (m[6] ?? null) : null, watch: into === long ? m[3] || m[5] || null : null, support, agency: a, page, line, label });
          }
        }
      }
    }
    if (long.length || short.length) break;
  }
  return { long, short, dropped };
}

/** The outlook said in a sentence of its own ("The outlook is 'Stable'", "The Outlook is Stable"). */
function outlookSentence(pages: ParsedPage[]): { outlook: string; page: ParsedPage; line: Line } | null {
  for (const page of pages)
    for (const line of page.lines) {
      const m = new RegExp(`\\boutlook\\s+(?:is|remains|has been revised to|revised to)\\s*['‘"“]?${OUTLOOK}`, 'i').exec(line.text);
      if (m) return { outlook: m[1], page, line };
    }
  return null;
}

/** What a sign of rating watch stands for, where the release prints its legend ("& - Rating Watch with Positive Implications"). */
function watchLegend(text: string, sign: string): string | null {
  const s = sign.replace(/[&@#]/g, (c) => `\\${c}`);
  const m = new RegExp(`(?:^|\\s)${s}\\s*[:=–-]?\\s*(Rating Watch with (?:Positive|Negative|Developing) Implications)`, 'im').exec(text);
  return m ? m[1] : null;
}

/** What is rated: the row's label, or the release's own words ("ratings on the bank facilities of"). */
function instrumentOf(r: Reading, pages: ParsedPage[]): string | null {
  const label = r.label.replace(/\s+/g, ' ').trim();
  if (label && !/^(?:long[- ]term|short[- ]term)?\s*ratings?$/i.test(label)) return label;
  for (const p of pages) {
    const m = /\bratings? on the ((?:long[- ]term |short[- ]term )?(?:bank (?:loan )?facilities|[a-z][^.]{2,60}?)) of\b/i.exec(p.text.replace(/\s+/g, ' '));
    if (m) return m[1];
  }
  return null;
}

export function extractRatingRationale(ctx: ExtractContext): void {
  const pages = ctx.parsed.pages.slice(0, 2);
  const { long, short, dropped } = readings(pages);
  const text = ctx.parsed.pages.map((p) => p.text).join('\n');
  if (!long.length && !short.length) {
    ctx.notes.push('No rating of CRISIL, ICRA, CARE, India Ratings, Acuité, Infomerics or Brickwork was found on the first pages of this rating rationale: nothing was read from it.');
    return;
  }
  const first = long[0] ?? short[0];
  const agency = first.agency;
  const at = (r: Reading) => ({ page: r.page, excerpt: r.line.text, bbox: lineBox([r.line]), locator: 'Rating rationale: rating action' });
  const notes = dropped.length ? [`Left out as not the current rating: ${dropped.join('; ')}`] : [];

  if (long.length) {
    // the reading of the rating action table (a row that names what it rates), else the first
    const r = long.find((x) => x.label) ?? long[0];
    // more than one current long-term grade (instruments rated differently): shown, never settled here
    const distinct = [...new Map(long.map((x) => [x.grade, x])).values()];
    const doubts = distinct.length > 1 ? [`The release gives ${distinct.length} current long-term ratings: ${distinct.map((x) => `${x.grade}${x.outlook ? ` (${titleCase(x.outlook)})` : ''} for ${x.label || 'the issuer'} on page ${x.page.pageNo}`).join('; ')}. Read here: the first in the rating action table. Check which one the note should carry.`] : [];
    // a rating watch printed as a sign: its meaning from the release's legend, else a doubt
    const watch = r.watch ? watchLegend(text, r.watch) : null;
    if (r.watch && !watch) doubts.push(`The grade carries the sign "${r.watch}", which marks a rating watch; the release's legend for it was not found: read the outlook from the release`);
    // a rating that rests on the support of another entity or on a structure is not the issuer's own
    const support = r.support
      ? [`A ${r.support === 'CE' ? 'credit enhancement (CE)' : 'structured obligation (SO)'} rating: it rests on ${r.support === 'CE' ? 'the support of another entity, such as a guarantee' : 'the structure of the instrument'}, not on the issuer alone; where the issuer's own rating is printed elsewhere, it is the one to compare`]
      : [];
    const conf = doubts.length ? 0.6 : support.length ? 0.7 : 0.9;
    add(ctx, 'rating.longTerm', r.grade, { raw: r.line.text, ...at(r), confidence: conf, method: 'table', notes: [...notes, ...support, ...doubts] });
    // the outlook printed with the grade (or its rating watch), else with the same grade elsewhere, else in a sentence of its own
    const withOutlook = r.outlook ? r : long.find((x) => x.grade === r.grade && x.outlook);
    const outlook = watch
      ? { outlook: watch, page: r.page, line: r.line }
      : withOutlook
        ? { outlook: withOutlook.outlook!, page: withOutlook.page, line: withOutlook.line }
        : r.watch
          ? null
          : outlookSentence(ctx.parsed.pages.slice(0, 3));
    if (outlook)
      add(ctx, 'rating.outlook', titleCase(outlook.outlook), {
        raw: outlook.line.text,
        page: outlook.page,
        excerpt: outlook.line.text,
        bbox: lineBox([outlook.line]),
        locator: r.outlook || watch ? 'Rating rationale: rating action' : 'Rating rationale: outlook',
        confidence: conf,
        method: 'pattern',
        notes: doubts,
      });
    const instrument = instrumentOf(r, pages);
    if (instrument) add(ctx, 'rating.instrument', instrument, { raw: instrument, ...at(r), confidence: 0.85, method: 'table' });
  } else ctx.notes.push('Only a short-term rating was found in this rating rationale.');

  if (short.length) {
    const s = short[0];
    add(ctx, 'rating.shortTerm', s.grade, { raw: s.line.text, ...at(s), confidence: 0.9, method: 'table' });
  }

  // the agency, by the name it signs with where the release prints it
  const full = agency.full.exec(text);
  add(ctx, 'rating.agency', full ? full[0] : agency.short, {
    raw: full ? full[0] : first.line.text,
    ...at(first),
    confidence: full ? 0.9 : 0.8,
    method: 'pattern',
    notes: full ? [] : [`Named by the prefix of its rating symbols ("${first.line.text.match(new RegExp(agency.prefix, 'i'))?.[0].trim() ?? agency.short}"): the release does not print the agency's full name`],
  });

  // the date of the release: the first date at the top of its first page
  const p1 = ctx.parsed.pages[0];
  for (const l of p1.lines.slice(0, 10)) {
    const d = findDates(l.text)[0];
    if (d) {
      add(ctx, 'rating.date', d.iso, { raw: d.raw, page: p1, excerpt: l.text, bbox: lineBox([l]), locator: 'Rating rationale: date of the release', confidence: 0.85, method: 'pattern' });
      break;
    }
  }
}
