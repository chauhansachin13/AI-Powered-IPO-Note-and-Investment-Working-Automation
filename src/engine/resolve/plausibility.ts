// Plausibility flags. A reader that sees something on the page that makes a reading doubtful (a
// part of the offer read as its whole while a total row is printed, an amount converted at another
// scale than its table heading names, a column whose heading is not the period it is filed under)
// marks the reading with a doubt. A value is flagged when every reading behind it is doubted: it is
// kept as read, marked low-confidence, never confirmed by a cross-check, and raised as an
// "implausible value" exception until a person confirms or corrects it. One undoubted reading of the
// same value, from any source, stands behind it, and then nothing is flagged.

import type { Candidate, FieldFlag, FieldRecord, SourceDocument } from '../types';
import { FIELD_MAP } from '../catalog/fields';
import { valuesAgree } from './reconcile';

const FLAGGABLE = new Set(['validated', 'single-source', 'low-confidence']);

/** The readings in use (not set aside) that state the value the field holds. */
export function supportingReadings(f: FieldRecord): Candidate[] {
  const p = f.primary;
  if (!p) return [];
  const def = FIELD_MAP[f.fieldKey];
  const aside = new Set((f.setAside ?? []).map((s) => s.candidateId));
  return f.candidates.filter((c) => !aside.has(c.id) && (c.id === p.id || (def ? valuesAgree(def, p, c).agree : c.value === p.value)));
}

/** One flag for each distinct doubt, naming the readings that carry it. */
function flagsOf(readings: Candidate[]): FieldFlag[] {
  const out: FieldFlag[] = [];
  for (const c of readings)
    for (const d of c.doubts ?? []) {
      const f = out.find((x) => x.rule === d.rule && x.text === d.text);
      if (f) f.candidateIds.push(c.id);
      else out.push({ rule: d.rule, text: d.text, candidateIds: [c.id] });
    }
  return out;
}

/** Adds a flag to a field and marks its value low-confidence. */
export function addFlags(f: FieldRecord, flags: FieldFlag[]): void {
  if (!flags.length) return;
  const mine = f.flags ?? [];
  for (const fl of flags) if (!mine.some((x) => x.rule === fl.rule && x.text === fl.text)) mine.push(fl);
  f.flags = mine;
  f.status = 'low-confidence';
}

/**
 * Flags every value whose readings in use are all doubted. A value a person decided is never
 * flagged. A value in conflict is not flagged either (a person decides it anyway): the doubts of its
 * readings are added to the conflict's explanation.
 */
export function flagDoubtful(fields: Record<string, FieldRecord>): void {
  for (const f of Object.values(fields)) {
    if (f.override) continue;
    if (f.status === 'conflict' && f.conflict) {
      const ids = new Set(f.conflict.values.flatMap((v) => v.candidateIds));
      const fl = flagsOf(f.candidates.filter((c) => ids.has(c.id)));
      if (fl.length) {
        const words = fl.map((x) => x.text.replace(/[.\s]+$/, '')).join('. ');
        f.conflict.explanation = [f.conflict.explanation?.replace(/[.\s]+$/, ''), `Some readings are doubtful: ${words}`].filter(Boolean).join('. ') + '.';
      }
      continue;
    }
    if (!FLAGGABLE.has(f.status)) continue;
    const behind = supportingReadings(f);
    if (!behind.length || !behind.every((c) => c.doubts?.length)) continue;
    addFlags(f, flagsOf(behind));
  }
}

/** A line that states there is none: a printed 0, a dash, "Nil", "Not applicable", "0 (zero)", "no ...", "does not have". */
const STATES_NONE = /^\s*(?:0+|[-–—])\s*$|\b0\s*\(zero\)|\b(?:nil|none|not\s+applicable|n\.a\.|no\s+[a-z]+|does\s+not\s+have|is\s+not)\b/i;

/**
 * A share count of the offer, the capital or the anchor book that is 0 while no cited line of a
 * public document prints 0, Nil, Not applicable or a sentence saying there is none: it may be a
 * figure that could not be read. Flagged, not dropped. Exposure and policy figures are never
 * looked at, and readings of other documents are not counted either way.
 */
export function zeroWithoutPrint(fields: Record<string, FieldRecord>, docs: SourceDocument[]): void {
  const pub = new Set(docs.filter((d) => d.confidentiality === 'PUBLIC').map((d) => d.docId));
  for (const f of Object.values(fields)) {
    if (f.override || !FLAGGABLE.has(f.status) || f.unit !== 'SHARES' || f.value !== 0) continue;
    if (!/^(?:issue|cap|anchor)\./.test(f.fieldKey)) continue;
    const behind = supportingReadings(f).filter((c) => pub.has(c.citation.docId));
    if (!behind.length || behind.some((c) => STATES_NONE.test(c.rawText))) continue;
    addFlags(f, [
      {
        rule: 'zero-without-print',
        text: 'It is 0, but no cited line prints 0, Nil, Not applicable or a sentence saying there is none. It may be a figure that could not be read',
        candidateIds: behind.map((c) => c.id),
      },
    ]);
  }
}

/**
 * SEBI ICDR invariant: the Anchor Investor Allocation Price must lie within the offer price band
 * [priceBandLow, priceBandHigh]. An OCR misread of the leading rupee glyph ("₹110" -> "2110") can
 * produce a value far outside the band and propagate into a derived anchor.amount. Flag both as
 * low-confidence so a person checks the page image and a wrong OCR reading is never presented as
 * reliable.
 */
export function anchorPriceInBand(fields: Record<string, FieldRecord>): void {
  const ap = fields['anchor.price'];
  const lo = fields['issue.priceBandLow'];
  const hi = fields['issue.priceBandHigh'];
  if (!ap || ap.override || !FLAGGABLE.has(ap.status) || typeof ap.value !== 'number') return;
  if (!lo || !hi || typeof lo.value !== 'number' || typeof hi.value !== 'number' || lo.value <= 0 || hi.value < lo.value) return;
  if (ap.value >= lo.value - 0.01 && ap.value <= hi.value + 0.01) return;
  const behind = supportingReadings(ap);
  const text = `Anchor allocation price ${ap.value} lies outside the offer price band ${lo.value} to ${hi.value}. Check the page image (a rupee sign may have been misread as a leading digit)`;
  addFlags(ap, [{ rule: 'anchor-price-outside-band', text, candidateIds: behind.map((c) => c.id) }]);
  const am = fields['anchor.amount'];
  if (am && !am.override && FLAGGABLE.has(am.status) && am.primary?.method === 'derived-in-source' && am.primary.derivedFrom?.includes('anchor.price')) {
    addFlags(am, [
      {
        rule: 'anchor-price-outside-band',
        text: `Computed from anchor allocation price ${ap.value}, which lies outside the offer price band ${lo.value} to ${hi.value}`,
        candidateIds: supportingReadings(am).map((c) => c.id),
      },
    ]);
  }
}
