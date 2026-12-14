// Plausibility flags. A reader that sees something on the page that makes a reading doubtful (a
// part of the offer read as its whole while a total row is printed, an amount converted at another
// scale than its table heading names, a column whose heading is not the period it is filed under)
// marks the reading with a doubt. A value is flagged when every reading behind it is doubted: it is
// kept as read, marked low-confidence, never confirmed by a cross-check, and raised as an
// "implausible value" exception until a person confirms or corrects it. One undoubted reading of the
// same value, from any source, stands behind it, and then nothing is flagged.

import type { Candidate, FieldFlag, FieldRecord } from '../types';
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
