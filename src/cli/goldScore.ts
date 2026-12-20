// How a value of the engine is compared with the hand-checked value of an answer key. Shared by
// `npm run holdout` and by the robustness bench (scripts/robustness-bench.ts), so both count a
// value as right in exactly the same way.

import { FIELD_MAP, splitFieldId } from '../engine/catalog/fields';
import type { FieldRecord } from '../engine/types';
import type { GoldField, Outcome } from './holdoutAi';

export const IN_USE = new Set(['validated', 'single-source', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Company and agency names: case, spacing, punctuation, "Ltd" and "(formerly ...)" do not matter. */
export function normName(s: string): string {
  return norm(s.replace(/\((?:formerly|formely|fromerly)[^)]*\)?/gi, ' '))
    .replace(/\bltd\b\.?/g, 'limited')
    .replace(/\bpvt\b\.?/g, 'private')
    .replace(/[.,'’"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sameNumber(id: string, v: number, want: number): boolean {
  if (Math.abs(v - want) <= Math.max(1e-9, Math.abs(want) * 1e-9)) return true;
  const def = FIELD_MAP[splitFieldId(id).key];
  if (def?.absTolerance !== undefined && Math.abs(v - want) <= def.absTolerance + 1e-12) return true;
  if (def?.tolerance !== undefined && Math.abs(v - want) <= Math.abs(want) * def.tolerance) return true;
  return false;
}

export function matches(id: string, v: unknown, g: GoldField): boolean {
  const wants: (number | string | string[])[] = [g.value, ...(g.accept ?? [])];
  for (const want of wants) {
    if (typeof want === 'number') {
      if (typeof v === 'number' && sameNumber(id, v, want)) return true;
    } else if (Array.isArray(want)) {
      const have = Array.isArray(v) ? v.map((x) => normName(String(x))) : typeof v === 'string' ? v.split(/[;,]\s*/).map(normName) : [];
      // the same names both ways: nothing missing and nothing extra (a heading read as a name is wrong)
      const hit = (h: string, w: string) => h === normName(w) || h.startsWith(normName(w));
      if (want.every((w) => have.some((h) => hit(h, w))) && have.every((h) => want.some((w) => hit(h, w)))) return true;
    } else if (typeof v === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(want) ? v.slice(0, 10) === want : normName(v) === normName(want)) return true;
    } else if (Array.isArray(v)) {
      if (v.some((x) => normName(String(x)) === normName(want))) return true;
    }
  }
  return false;
}

export function outcome(f: FieldRecord | undefined, g: GoldField): Outcome {
  if (!f || f.value === null || f.value === undefined || f.status === 'missing' || f.status === 'not-applicable') return 'missing';
  if (f.status === 'conflict') return 'conflict';
  const ok = matches(g.id, f.value, g);
  if (ok) return IN_USE.has(f.status) || f.status === 'low-confidence' ? 'correct' : 'missing';
  return f.status === 'low-confidence' ? 'wrong-flagged' : 'wrong';
}
