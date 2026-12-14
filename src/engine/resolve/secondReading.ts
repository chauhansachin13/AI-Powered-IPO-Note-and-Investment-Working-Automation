// The second reading's selection and comparison (WP4 part 2), with no language model in it: which
// values are read again, how a reading compares with the engine's value, and how the pipeline
// applies the readings recorded for a case on every run (applySecondReadings). The requests
// themselves are made by src/engine/ai/second.ts.

import type { Candidate, FieldRecord, FieldValue, SecondReading, SecondReadingResult, SourceDocument, Unit } from '../types';
import { FIELD_MAP } from '../catalog/fields';
import { aiReadable } from '../ai/corpus';
import { type CasePeriods, fmtValue, oneDigitApart, valuesAgree } from './reconcile';
import { type CrossCheckResult, runCrossChecks } from './crossChecks';
/** "full": every eligible value (the default); "narrow": single-source, low-confidence and check-validated values only. */
export type SecondSet = 'full' | 'narrow';

/** What the selection needs of a case. */
export interface SecondCase {
  fields: Record<string, FieldRecord>;
  docs: SourceDocument[];
}

/** The page the value in use is cited on, when it is a page of a document. */
export function citedPage(f: Pick<FieldRecord, 'primary'>): { docId: string; page: number } | null {
  const c = f.primary?.citation;
  return c && typeof c.page === 'number' && c.page >= 1 ? { docId: c.docId, page: c.page } : null;
}

/**
 * A value read again: critical; on one source family (single-source, low-confidence, or validated
 * with the agreement of one party's documents or by a check, never by independent sources); no
 * override; a single value that can be compared; its reading in use cites a page of a public
 * document and is a figure, date or words printed there. Policy and exposure values are never
 * read again. Nor is a value no page prints as such: a class assigned to what is printed (an issue
 * type, an industry bucket), or a figure the engine worked out from printed parts (a sum of rows,
 * shares x price), whose parts are read again where they are critical.
 */
export function secondEligible(f: FieldRecord, docs: SourceDocument[], set: SecondSet = 'full'): boolean {
  if (f.mandatory !== 'critical' || /^(?:pol|exp)\./.test(f.fieldKey) || f.override) return false;
  if (f.unit === 'TABLE' || f.unit === 'LIST' || f.value === null || f.value === undefined) return false;
  const def = FIELD_MAP[f.fieldKey];
  if (!def || def.compare === 'none' || def.classified || f.confidentiality !== 'PUBLIC') return false;
  const p = f.primary;
  if (!p || p.method === 'derived-in-source' || p.method === 'manual' || p.derivedFrom?.length) return false;
  const oneFamily =
    f.status === 'single-source' ||
    f.status === 'low-confidence' ||
    (f.status === 'validated' && (set === 'full' ? f.agreement === 'internal' || f.agreement === undefined : f.agreement === undefined));
  if (!oneFamily) return false;
  const at = citedPage(f);
  const doc = at ? docs.find((d) => d.docId === at.docId) : undefined;
  return !!doc && aiReadable(doc);
}

/** The values to read again, in the order of the case's fields. */
export function secondFields(c: SecondCase, set: SecondSet = 'full'): FieldRecord[] {
  return Object.values(c.fields).filter((f) => secondEligible(f, c.docs, set));
}

// ---------------------------------------------------------------------------------------------
// The comparison
// ---------------------------------------------------------------------------------------------

export interface SecondComparison {
  /** agrees: the same printed figure; fewer-digits: the reading prints fewer digits and does not contradict; disagrees: otherwise */
  result: 'agrees' | 'fewer-digits' | 'disagrees';
  oneDigitApart: boolean;
}

/** The precision of a figure as printed: its last decimal place, times the scale it is stated in (an amount in ₹ million, a count in lakhs). */
export function printedPrecision(printed: string | null | undefined, scale: number | null | undefined): number | null {
  if (!printed) return null;
  const m = /\d[\d,]*(?:\.(\d+))?/.exec(printed);
  if (!m) return null;
  return Math.pow(10, -(m[1]?.length ?? 0)) * (scale ?? 1);
}

const AGENCY = /\b(?:CRISIL|ICRA|CARE(?:\s+Ratings)?|India\s+Ratings(?:\s+(?:&|and)\s+Research)?|IND[-\s]?RA|IND|Brickwork(?:\s+Ratings)?|BWR|Acuit[eé](?:\s+Ratings)?|Infomerics(?:\s+Valuation(?:\s+and\s+Rating)?)?|IVR|Fitch|Moody'?s|S\s*&\s*P)(?:\s+Ratings?)?\b/gi;

/**
 * A grade or a short text as compared: the agency's name and brackets taken out, spaces collapsed,
 * capitals. The grade's letters and signs stay, so "A-" and "A" differ (a looser text compare would
 * drop the signs).
 */
export function gradeText(s: string): string {
  return s.replace(AGENCY, ' ').replace(/[()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

/** A long-term grade in a rating text ("CRISIL A+/Stable" gives "A+"); a short-term grade such as "A1+" is not one. */
const GRADE = /(?:^|[^A-Z0-9])(AAA|AA|A|BBB|BB|B|C|D)\s*([+-]?)(?![A-Z0-9])/;
/** The outlook in a rating text. */
const OUTLOOK = /\b(STABLE|POSITIVE|NEGATIVE|DEVELOPING)\b/;

/**
 * A text value as a second reading compares it. A rating grade is the grade itself, with its sign,
 * and an outlook the outlook word, wherever the text prints them ("CRISIL A-/Stable" is grade "A-"
 * and outlook "STABLE"). Any other text (a name) is its letters and figures in capitals, with "Ltd"
 * and "Pvt" or "(P)" read as Limited and Private, so spacing, dots and brackets do not count.
 */
export function comparableText(fieldKey: string, s: string): string {
  const t = gradeText(s);
  if (fieldKey === 'rating.longTerm' || fieldKey === 'rating.shortTerm') {
    // grades are printed in capitals: read in the text's own case, "a rating of A+" gives "A+", not the article
    const g = GRADE.exec(s.replace(AGENCY, ' ').replace(/[()[\]{}]/g, ' '));
    return g ? g[1] + g[2] : t;
  }
  if (fieldKey === 'rating.outlook') return OUTLOOK.exec(t)?.[1] ?? t;
  return s
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/\bLTD\b\.?/g, 'LIMITED')
    .replace(/\bPVT\b\.?|\(P\)/g, 'PRIVATE')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Compare a checked second reading with the engine's value, strictly: two readings of the same page
 * must give the same printed figure, so neither the field's tolerance nor another document's
 * rounding applies.
 * - A figure printed to the engine reading's precision or finer agrees when it is within half the
 *   engine's last place; one printed with fewer digits disagrees only when it is more than half its
 *   own last place away, and otherwise is consistent, not an agreement.
 * - A value with no printed precision (a share count) must be equal. A date must be the same date;
 *   a grade or a text the same words (gradeText).
 */
export function secondReadingCompare(engine: { value: FieldValue; precision?: number | null }, ai: { value: FieldValue; printed?: string | null; scale?: number | null }, unit: Unit, fieldKey = ''): SecondComparison {
  const e = engine.value;
  const a = ai.value;
  if (typeof e === 'number' && typeof a === 'number') {
    const pe = engine.precision ?? null;
    const pa = printedPrecision(ai.printed, ai.scale);
    const d = Math.abs(e - a);
    // room for the rounding of the arithmetic only (scale x figure): far below any printed digit,
    // even of an amount of lakhs of crores printed to the rupee
    const eps = 1e-13 * Math.max(1, Math.abs(e));
    const apart = oneDigitApart(e, a);
    if (pe === null || pe <= 0) return { result: d <= eps ? 'agrees' : 'disagrees', oneDigitApart: apart };
    if (pa === null || pa <= pe * (1 + 1e-9)) return { result: d <= 0.5 * pe + eps ? 'agrees' : 'disagrees', oneDigitApart: apart };
    return { result: d > 0.5 * pa + eps ? 'disagrees' : 'fewer-digits', oneDigitApart: apart };
  }
  if (unit === 'DATE') return { result: e === a ? 'agrees' : 'disagrees', oneDigitApart: false };
  if (typeof e === 'string' && typeof a === 'string') return { result: comparableText(fieldKey, e) === comparableText(fieldKey, a) ? 'agrees' : 'disagrees', oneDigitApart: false };
  return { result: 'disagrees', oneDigitApart: false };
}

// ---------------------------------------------------------------------------------------------
// How the pipeline applies the readings
// ---------------------------------------------------------------------------------------------

const src = (c: Candidate) => `${c.citation.fileName}${c.citation.page ? ` p.${c.citation.page}` : ''}`;
const clip = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * Compare each field's recorded second reading with its value on this run (pipeline step 3, after
 * the fields are resolved and before the flags and the checks). The comparison is made again on
 * every run and never stored, so a new engine version compares again. A field a person set, one
 * no longer read again (secondEligible), and a reading of a document no longer public or in use
 * are left alone.
 * - Agrees: a single-source value becomes validated by the second reading; a validated value
 *   gains the note; a low-confidence value stays low-confidence (a person confirms it: an AI
 *   agreement never lifts it, as a low-confidence policy input keeps its rule conditional).
 * - Consistent with fewer digits: a note only.
 * - Disagrees: a conflict with the engine's value proposed and the AI value beside it, its page
 *   and quote named in the explanation only; nothing is applied until a person decides. A reading
 *   of a page image (no passage to check it against) is weighed by the cross-checks first, with
 *   every disagreeing image reading of its page put in at once, counting only the equalities that
 *   may confirm a value: a conflict when such a check passes with the AI's value and fails with the
 *   engine's (and no check fails with the AI's); a note only when such a check backs the engine's
 *   value; otherwise 'unconfirmed': no status change, an exception, and no check may confirm it.
 * - No value (not found, a failed check): kept on the field for the record, nothing changes.
 */
export function applySecondReadings(fields: Record<string, FieldRecord>, readings: Record<string, SecondReading>, docs: SourceDocument[], excludedDocIds: string[] = [], periods?: CasePeriods): void {
  // disagreeing readings of page images, by page: weighed by the checks once the rest is applied
  const pending = new Map<string, { f: FieldRecord; rd: SecondReading; doc: SourceDocument; by: string; read: string; oneDigitApart: boolean }[]>();
  for (const rd of Object.values(readings)) {
    const f = fields[rd.fieldId];
    if (!f || f.override) continue;
    const doc = docs.find((d) => d.docId === rd.page.docId);
    if (!doc || !aiReadable(doc) || excludedDocIds.includes(doc.docId)) continue;
    if (!secondEligible(f, docs)) continue;
    const image = rd.mode === 'image';
    const by = `A second reading${rd.model ? ` by ${rd.model}` : ''} on ${rd.at.slice(0, 10)} (${doc.fileName} p.${rd.page.page}${image ? ', page image' : ''})`;
    const put = (r: SecondReadingResult) => {
      f.secondReading = r;
      if (r.effect !== 'none') (f.notes ??= []).push(r.text);
    };
    if (rd.outcome !== 'read' || rd.value === null || rd.value === undefined) {
      put({ reading: rd, result: null, oneDigitApart: false, effect: 'none', text: `${by} ${rd.outcome === 'not-found' ? 'found no value' : 'gave an answer that failed a check'}` });
      continue;
    }
    const cmp = secondReadingCompare({ value: f.value, precision: f.primary?.precision ?? null }, rd, f.unit, f.fieldKey);
    const read = fmtValue(rd.value, f.unit);
    if (cmp.result === 'agrees') {
      const confirms = f.status === 'single-source';
      if (confirms) {
        f.status = 'validated';
        f.agreement = 'second-reading';
      }
      put({ reading: rd, result: 'agrees', oneDigitApart: false, effect: confirms ? 'confirmed' : 'noted', text: `${by} agrees: ${read}${f.status === 'low-confidence' ? '. The value stays low-confidence until a person confirms it' : ''}` });
      continue;
    }
    if (cmp.result === 'fewer-digits') {
      put({ reading: rd, result: 'fewer-digits', oneDigitApart: false, effect: 'noted', text: `${by} reads ${read}${rd.printed ? ` (printed "${rd.printed}")` : ''}, with fewer digits than the value in use: consistent with it, not a confirmation` });
      continue;
    }
    // a page image gives no passage to check the figure against: the checks weigh it first, with
    // every disagreeing image reading of the same page at once
    if (image) {
      const k = `${rd.page.docId}:${rd.page.page}`;
      (pending.get(k) ?? pending.set(k, []).get(k)!).push({ f, rd, doc, by, read, oneDigitApart: cmp.oneDigitApart });
      continue;
    }
    conflictWith(f, rd, doc, cmp.oneDigitApart, null);
    put({ reading: rd, result: 'disagrees', oneDigitApart: cmp.oneDigitApart, effect: 'conflict', text: `${by} disagrees: ${read}` });
  }

  for (const group of pending.values()) {
    // the checks with the engine's values, and with the AI's values put in their place together
    // (a band misread on both sides is substituted as a pair)
    const asRead = periods ? runCrossChecks(structuredClone(fields), periods) : [];
    const swapped = structuredClone(fields);
    for (const x of group) {
      const r = swapped[x.f.id];
      r.value = x.rd.value;
      if (r.primary) r.primary = { ...r.primary, value: x.rd.value, precision: printedPrecision(x.rd.printed, x.rd.scale) ?? r.primary.precision, atFloor: undefined };
    }
    const withAi = periods ? runCrossChecks(swapped, periods) : [];
    for (const x of group) {
      const uses = (rs: CrossCheckResult[]) => rs.filter((c) => c.fieldIds.includes(x.f.id) && c.status !== 'skipped');
      const before = new Map(uses(asRead).map((c) => [c.id, c.status]));
      const after = uses(withAi);
      const forAi = after.filter((c) => c.confirms && c.status === 'pass' && before.get(c.id) === 'fail');
      const forEngine = after.filter((c) => c.confirms && c.status === 'fail' && before.get(c.id) === 'pass');
      const labels = (cs: CrossCheckResult[]) => cs.map((c) => c.label).join('; ');
      const f = x.f;
      const put = (r: SecondReadingResult) => {
        f.secondReading = r;
        (f.notes ??= []).push(r.text);
      };
      if (forAi.length && !after.some((c) => c.status === 'fail')) {
        conflictWith(f, x.rd, x.doc, x.oneDigitApart, `The check "${labels(forAi)}" passes with the AI's value and fails with the engine's`);
        put({ reading: x.rd, result: 'disagrees', oneDigitApart: x.oneDigitApart, effect: 'conflict', text: `${x.by} disagrees: ${x.read}, and the checks agree with it (${labels(forAi)})` });
      } else if (forEngine.length) {
        put({ reading: x.rd, result: 'disagrees', oneDigitApart: x.oneDigitApart, effect: 'backed', text: `${x.by} reads ${x.read}; not counted: the checks agree with the engine's value (${labels(forEngine)})` });
      } else {
        put({ reading: x.rd, result: 'disagrees', oneDigitApart: x.oneDigitApart, effect: 'unconfirmed', text: `${x.by} reads ${x.read}; no check could confirm either value` });
      }
    }
  }
}

/**
 * Make a field a conflict between the engine's value (proposed, with the readings that agree with
 * it) and a second reading's value (no reading of the engine, so nothing a person did not accept
 * is cited). The AI's page and quote are named in the explanation only.
 */
function conflictWith(f: FieldRecord, rd: SecondReading, doc: SourceDocument, apart: boolean, arithmetic: string | null): void {
  const image = rd.mode === 'image';
  const quote = rd.citation?.excerpt ?? rd.quote ?? null;
  const what = `The engine read ${fmtValue(f.value, f.unit)} and a second AI reading of the same page${image ? ' (from the page image)' : ''} read ${fmtValue(rd.value, f.unit)}${rd.printed ? ` (printed "${rd.printed}")` : ''}${quote ? `, quoting "${clip(quote)}"` : ''}${apart ? '. The two are one digit apart' : ''}${arithmetic ? `. ${arithmetic}` : ''}`;
  const def = FIELD_MAP[f.fieldKey];
  const p = f.primary!;
  const cluster = f.candidates.filter((c) => c.id === p.id || (def && valuesAgree(def, p, c).agree));
  f.status = 'conflict';
  delete f.agreement;
  f.conflict = {
    values: [
      { value: f.value, candidateIds: cluster.map((c) => c.id), sources: [...new Set(cluster.map(src))] },
      { value: rd.value, candidateIds: [], sources: [`${doc.fileName} p.${rd.page.page} (AI reading${image ? ' of the page image' : ''}, not accepted)`] },
    ],
    proposedCandidateId: p.id,
    material: true,
    explanation: `${what}. The engine's value is proposed and not applied until a person decides.`,
  };
}
