// Linked lookups that need resolved values from other documents: the bank's existing exposure
// to the issuer's industry, business group and to the issuer itself is read from the exposure
// workbook's book tables once the industry, group and issuer name are resolved.

import type { Candidate, FieldRecord, TableValue } from '../types';
import { bookLookup } from '../extract/exposure';

const REVIEWED = new Set(['reviewer-corrected', 'reviewer-resolved', 'analyst-input']);
const OK = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

function tableOf(rec: FieldRecord | undefined): TableValue | null {
  const v = rec?.value;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as TableValue) : null;
}

function setDerived(target: FieldRecord, value: number, book: FieldRecord, row: (string | number | null)[] | null, basis: FieldRecord, note: string, lowConfidence: boolean) {
  if (target.override) return; // a reviewer value wins
  target.dependsOn = [book.id, basis.id];
  const cit = book.primary!.citation;
  const c: Candidate = {
    id: `${cit.docId}/${target.id}/lookup`,
    fieldKey: target.fieldKey,
    period: null,
    value,
    unit: target.unit,
    rawText: row ? row.map((x) => (x === null ? '' : String(x))).join(' | ') : note,
    citation: { ...cit, excerpt: note, locator: row ? String(row[3] ?? cit.locator ?? '') : cit.locator },
    confidence: Math.min(book.confidence, REVIEWED.has(basis.status) ? 1 : basis.confidence || 1),
    method: 'derived-in-source',
    hierarchyRank: book.primary!.hierarchyRank,
    observedAt: book.primary!.observedAt ?? null,
    notes: [note],
  };
  target.candidates = [...target.candidates.filter((x) => x.id !== c.id), c];
  target.primary = c;
  target.value = value;
  target.confidence = c.confidence;
  target.status = lowConfidence ? 'low-confidence' : 'single-source';
  target.notes = [...(target.notes ?? []), note, `Depends on ${basis.label.toLowerCase()} (${basis.status})`];
}

export function linkExposure(fields: Record<string, FieldRecord>): void {
  const industry = fields['issuer.industry'];
  const group = fields['issuer.group'];
  const name = fields['issuer.name'];
  const ib = fields['exp.industryBook'];
  const gb = fields['exp.groupBook'];
  const isb = fields['exp.issuerBook'];

  const resolved = (r: FieldRecord | undefined) => !!r && OK.has(r.status) && typeof r.value === 'string';

  if (fields['exp.industry'] && tableOf(ib) && ib.primary && resolved(industry)) {
    const hit = bookLookup(tableOf(ib), industry.value as string);
    if (hit && typeof hit.row[1] === 'number')
      setDerived(fields['exp.industry'], hit.row[1], ib, hit.row, industry, `Existing IPO investment in "${hit.row[0]}" from the industry book`, industry.status === 'low-confidence');
    else
      setDerived(fields['exp.industry'], 0, ib, null, industry, `"${industry.value}" is not in the industry book; treated as no existing investment (confirm with Mid Office)`, true);
  }
  if (fields['exp.group'] && resolved(group)) {
    const g = String(group.value);
    if (/no business group|individual promoters?|not part of any group/i.test(g)) {
      const rec = fields['exp.group'];
      if (!rec.override) {
        rec.dependsOn = [group.id];
        rec.status = 'not-applicable';
        rec.applicability = /no identifiable promoter/i.test(g)
          ? 'Issuer has no identifiable promoter and so no business group; group exposure is not aggregated (policy definition of group)'
          : 'Issuer has individual promoters and no business group; group exposure is not aggregated (policy definition of group)';
      }
    } else if (tableOf(gb) && gb.primary) {
      const hit = bookLookup(tableOf(gb), g);
      if (hit && typeof hit.row[1] === 'number') setDerived(fields['exp.group'], hit.row[1], gb, hit.row, group, `Existing IPO investment in "${hit.row[0]}" from the group book`, group.status === 'low-confidence');
      else setDerived(fields['exp.group'], 0, gb, null, group, `"${g}" is not in the group book; treated as no existing investment (confirm with Mid Office)`, true);
    }
  }
  if (tableOf(isb) && isb.primary && resolved(name)) {
    const hit = bookLookup(tableOf(isb), name.value as string);
    if (fields['exp.issuer']) {
      if (hit && typeof hit.row[1] === 'number') setDerived(fields['exp.issuer'], hit.row[1], isb, hit.row, name, `Existing investment in "${hit.row[0]}" from the issuer holdings sheet`, false);
      else setDerived(fields['exp.issuer'], 0, isb, null, name, `${name.value} is not in the issuer holdings sheet; no existing investment`, true);
    }
    if (fields['exp.issuerShares']) {
      if (hit && typeof hit.row[2] === 'number') setDerived(fields['exp.issuerShares'], hit.row[2], isb, hit.row, name, `Shares already held in "${hit.row[0]}" from the issuer holdings sheet`, false);
      else setDerived(fields['exp.issuerShares'], 0, isb, null, name, `${name.value} is not in the issuer holdings sheet; no shares held`, true);
    }
  }
}
