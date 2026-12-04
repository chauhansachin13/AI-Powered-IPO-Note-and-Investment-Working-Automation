// Role-based access by confidentiality. Every field has a confidentiality level (from the field
// catalogue, raised to the level of the document it was read from); a calculation takes the
// highest level of its inputs; a policy check is at least CONFIDENTIAL (it quotes the policy).
// A user sees values up to their role's clearance; anything above is masked in the screens and
// in every export, so a business viewer can read the public parts of a note without seeing the
// bank's policy thresholds or its book positions.

import type { Citation, Confidentiality, ExceptionRecord, FieldRecord, MetricRecord, NoteItem, NoteTable, Role, SourceDocument, ComplianceRecord } from '../types';
import type { IcNote } from '../note/build';
import { FIELD_MAP } from '../catalog/fields';

export const LEVELS: Confidentiality[] = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'];
const RANK: Record<Confidentiality, number> = { PUBLIC: 0, INTERNAL: 1, CONFIDENTIAL: 2, RESTRICTED: 3 };

/** Highest level each role may see unmasked. */
export const CLEARANCE: Record<Role, Confidentiality> = {
  analyst: 'RESTRICTED',
  reviewer: 'RESTRICTED',
  approver: 'RESTRICTED',
  auditor: 'RESTRICTED',
  viewer: 'INTERNAL',
};

export const ROLE_LABELS: Record<Role, string> = {
  analyst: 'DCM analyst (maker)',
  reviewer: 'DCM reviewer (checker)',
  approver: 'IC approver',
  auditor: 'Internal audit (read only)',
  viewer: 'Business viewer (read only, masked)',
};

export const maxLevel = (...ls: (Confidentiality | null | undefined)[]): Confidentiality =>
  ls.reduce<Confidentiality>((a, b) => (b && RANK[b] > RANK[a] ? b : a), 'PUBLIC');

export const canSee = (role: Role, level: Confidentiality): boolean => RANK[level] <= RANK[CLEARANCE[role]];

export const maskText = (level: Confidentiality) => `[masked: ${level.toLowerCase()}]`;

export interface AccessSource {
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  policy: { records: ComplianceRecord[] };
  docs: SourceDocument[];
}

/** Confidentiality of any field, metric, rule or document reference used in the case. */
export class AccessIndex {
  private memo = new Map<string, Confidentiality>();
  private docLevel = new Map<string, Confidentiality>();
  constructor(private src: AccessSource) {
    for (const d of src.docs) this.docLevel.set(d.docId, d.confidentiality);
  }

  doc(docId: string): Confidentiality {
    return this.docLevel.get(docId) ?? 'INTERNAL';
  }

  citation(c: Citation | null | undefined): Confidentiality {
    if (!c || c.docId === 'review') return 'PUBLIC';
    return this.doc(c.docId);
  }

  field(id: string): Confidentiality {
    const hit = this.memo.get(id);
    if (hit) return hit;
    const r = this.src.fields[id];
    const key = r?.fieldKey ?? id.split('@')[0];
    const def = FIELD_MAP[key];
    const lvl = maxLevel(def?.confidentiality ?? 'PUBLIC', this.citation(r?.primary?.citation));
    this.memo.set(id, lvl);
    return lvl;
  }

  metric(id: string, depth = 0): Confidentiality {
    const k = `metric:${id}`;
    const hit = this.memo.get(k);
    if (hit) return hit;
    const m = this.src.metrics[id];
    if (!m || depth > 20) return 'INTERNAL';
    let lvl: Confidentiality = 'PUBLIC';
    for (const i of m.inputs) {
      if (i.kind === 'field') lvl = maxLevel(lvl, this.field(i.ref));
      else if (i.kind === 'metric') lvl = maxLevel(lvl, this.metric(i.ref.replace(/^metric:/, ''), depth + 1));
      else lvl = maxLevel(lvl, 'INTERNAL'); // case parameters: the bank's own proposal
    }
    this.memo.set(k, lvl);
    return lvl;
  }

  rule(ruleId: string): Confidentiality {
    const k = `rule:${ruleId}`;
    const hit = this.memo.get(k);
    if (hit) return hit;
    const r = this.src.policy.records.find((x) => x.ruleId === ruleId);
    let lvl: Confidentiality = 'CONFIDENTIAL';
    for (const i of r?.inputs ?? []) lvl = maxLevel(lvl, i.kind === 'metric' ? this.metric(i.ref.replace(/^metric:/, '')) : i.kind === 'field' ? this.field(i.ref) : 'INTERNAL');
    this.memo.set(k, lvl);
    return lvl;
  }

  ref(ref: string): Confidentiality {
    if (ref.startsWith('metric:')) return this.metric(ref.slice(7));
    if (ref.startsWith('rule:')) return this.rule(ref.slice(5));
    if (ref.startsWith('doc:')) return this.doc(ref.slice(4));
    if (ref.startsWith('param:')) return 'INTERNAL';
    return this.field(ref);
  }

  refs(refs: (string | null | undefined)[], citations: Citation[] = []): Confidentiality {
    return maxLevel(...refs.filter((r): r is string => !!r).map((r) => this.ref(r)), ...citations.map((c) => this.citation(c)));
  }

  exception(e: ExceptionRecord): Confidentiality {
    return this.refs([e.fieldId, e.metricId ? `metric:${e.metricId}` : null, e.ruleId ? `rule:${e.ruleId}` : null], e.citations);
  }
}

function maskItem(it: NoteItem, idx: AccessIndex, role: Role): NoteItem {
  const lvl = maxLevel(idx.refs(it.refs, it.citations), it.label === 'policy-check' ? 'CONFIDENTIAL' : 'PUBLIC');
  if (canSee(role, lvl)) return it;
  if (it.label === 'extracted-fact' || it.label === 'analyst-input' || it.label === 'system-calculation') {
    const colon = it.text.indexOf(': ');
    const label = colon > 0 ? it.text.slice(0, colon) : 'Value';
    return { ...it, text: `${label}: ${maskText(lvl)}`, citations: it.citations.filter((c) => canSee(role, idx.citation(c))), parts: it.parts ? { ...it.parts, value: maskText(lvl), formula: it.parts.formula } : undefined };
  }
  return { ...it, text: `Sentence withheld ${maskText(lvl)}`, citations: [] };
}

function maskTable(t: NoteTable, idx: AccessIndex, role: Role): NoteTable {
  return {
    ...t,
    rows: t.rows.map((r) => {
      const lvl = maxLevel(idx.refs(r.refs ?? [], r.citations ?? []), r.label === 'policy-check' ? 'CONFIDENTIAL' : 'PUBLIC');
      if (canSee(role, lvl)) return r;
      const keepFirst = !(r.refs ?? []).some((x) => x.startsWith('doc:'));
      return { ...r, cells: r.cells.map((c, i) => (i === 0 && keepFirst ? c : maskText(lvl))), citations: [] };
    }),
    note: t.id === 'policy-checks' || t.id === 'policy-summary' ? (canSee(role, 'CONFIDENTIAL') ? t.note : maskText('CONFIDENTIAL')) : t.note,
  };
}

/** A copy of the note with everything above the role's clearance masked. */
export function maskNote(note: IcNote, idx: AccessIndex, role: Role): IcNote {
  if (CLEARANCE[role] === 'RESTRICTED') return note;
  return {
    ...note,
    sections: note.sections.map((s) => ({
      ...s,
      verifiedFacts: s.verifiedFacts.map((i) => maskItem(i, idx, role)),
      calculatedFacts: s.calculatedFacts.map((i) => maskItem(i, idx, role)),
      narrative: s.narrative.map((i) => maskItem(i, idx, role)),
      tables: s.tables.map((t) => maskTable(t, idx, role)),
      sources: s.sources.filter((c) => canSee(role, idx.citation(c))),
    })),
  };
}

/** Highest level present in what the role can see: printed as the document classification. */
export function classificationFor(role: Role, docs: SourceDocument[]): Confidentiality {
  const present = maxLevel(...docs.map((d) => d.confidentiality));
  return RANK[present] <= RANK[CLEARANCE[role]] ? present : CLEARANCE[role];
}
