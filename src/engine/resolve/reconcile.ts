// Reconciliation: one record per field (and period) from every candidate reading.
//
// Rules, in order:
//  1. Point in time. A reading published after the appraisal reference time is set aside
//     ("post-dated"); so are readings from snapshots that are not approved and from documents
//     the reviewer excluded. Nothing is dropped silently: each set-aside reading stays on the
//     field with its reason.
//  2. Agreement. Two readings agree when they match within the precision both sources
//     disclose (half a unit of the last digit each), or within the field's tolerance.
//     Descriptive text and tables are not compared.
//  3. OCR outliers. A group of readings made only by OCR with confidence below 0.9 is set
//     aside when a stronger reading of equal or higher source rank disagrees with it.
//  4. One group left: the value of the highest-ranked source is used. It is "validated" when
//     two independent source families agree (or two sections of one document agree), and
//     otherwise "single-source" or "low-confidence".
//  5. Two or more groups left: status "conflict". The value proposed by the source hierarchy
//     is shown, but the field stays unresolved until a reviewer selects a value with a
//     rationale. Calculations and policy checks that need it are held.
//  6. Reviewer corrections, selections and analyst inputs override all of the above and keep
//     the original readings for the audit trail.

import type {
  Board,
  CaseParameters,
  Candidate,
  FieldDef,
  FieldRecord,
  FieldValue,
  Override,
  SetAsideCandidate,
  SourceDocument,
  StalenessInfo,
  FieldNote,
} from '../types';
import { FIELDS, FIELD_MAP, fieldId } from '../catalog/fields';
import { DEFAULT_CONFIDENTIALITY } from '../catalog/sources';
import { fmtDate, fmtDateTime, hoursBetween, toTime } from '../util/dates';
import { relDiff } from '../util/numbers';
import { valueKey } from '../util/hash';
import { normName } from '../extract/exposure';

export interface ResolveInput {
  docs: SourceDocument[];
  candidates: Candidate[];
  params: CaseParameters;
  overrides?: Record<string, Override>;
  excludedDocIds?: string[];
  /** notes of the extractors by document; those marked `absent` make a field with no value not applicable */
  fieldNotes?: Record<string, FieldNote[]>;
}

export interface CasePeriods {
  annual: string[]; // oldest first, e.g. FY2024, FY2025, FY2026
  stub: string[]; // e.g. 3M2026-06
  latestAnnual: string | null;
}

export interface ResolveOutput {
  fields: Record<string, FieldRecord>;
  periods: CasePeriods;
  referenceTime: string;
  docUse: Record<string, { used: number; setAside: Partial<Record<SetAsideCandidate['reason'], number>> }>;
}

const WEAK_CONF = 0.9;

export function referenceTimeOf(appraisalDate: string): string {
  return /T/.test(appraisalDate) ? appraisalDate : `${appraisalDate}T23:59:59+05:30`;
}

/** Source family: readings from the same family are not independent corroboration. */
export function sourceFamily(doc: SourceDocument | undefined): string {
  if (!doc) return 'unknown';
  if (doc.docType === 'PRICE_BAND_AD') return 'price-band-advertisement';
  if (doc.docType === 'EXCHANGE_ISSUE_INFO') return `exchange-circular:${doc.sourceOwner}`;
  if (doc.docType === 'RHP' || doc.docType === 'DRHP' || doc.docType === 'ABRIDGED_PROSPECTUS') return 'offer-document';
  return doc.docId;
}

/**
 * Two documents of one kind are read by the same readers from the same tables: two copies of an
 * advertisement, or the draft and the final prospectus. A figure they both print is read twice the
 * same way, which says nothing more about the reading. The abridged prospectus is another kind
 * than the prospectus: other tables, and another reader.
 */
function sameMake(a: SourceDocument | undefined, b: SourceDocument | undefined): boolean {
  if (!a || !b) return true;
  const kind = (d: SourceDocument) => (d.docType === 'DRHP' ? 'RHP' : d.docType);
  return kind(a) === kind(b);
}

/** When a reading became available: snapshot data time, else the document's version date. */
export function publishedAt(c: Candidate, doc: SourceDocument | undefined): string | null {
  if (!doc) return null;
  if (doc.docType === 'PUBLIC_SNAPSHOT') return c.observedAt ?? doc.dataAsOf ?? doc.retrievedAt ?? null;
  return doc.versionDate ?? null;
}

export function normText(s: string): string {
  return normName(s)
    .replace(/\b(the|of)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function listAgree(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const nb = b.map(normText);
  return a.map(normText).every((x) => nb.some((y) => x === y || x.startsWith(y) || y.startsWith(x)));
}

export function valuesAgree(def: FieldDef, a: Candidate, b: Candidate): { agree: boolean; exact: boolean } {
  const va = a.value;
  const vb = b.value;
  if (def.compare === 'none' || def.unit === 'TABLE') return { agree: true, exact: false };
  if (typeof va === 'number' && typeof vb === 'number') {
    const d = Math.abs(va - vb);
    // room for the rounding of the arithmetic only (scale x figure): far below any printed digit
    const exact = d <= 1e-13 * Math.max(1, Math.abs(va), Math.abs(vb));
    if (exact) return { agree: true, exact };
    const tolPrec = 0.5 * (a.precision ?? 0) + 0.5 * (b.precision ?? 0);
    const tolAbs = Math.max(def.absTolerance ?? 0, tolPrec);
    if (d <= tolAbs + 1e-13 * Math.max(1, Math.abs(va))) return { agree: true, exact: false };
    if (def.tolerance && relDiff(va, vb) <= def.tolerance) return { agree: true, exact: false };
    return { agree: false, exact: false };
  }
  if (Array.isArray(va) && Array.isArray(vb)) {
    const ok = listAgree(va, vb);
    return { agree: ok, exact: ok && JSON.stringify(va) === JSON.stringify(vb) };
  }
  if (typeof va === 'string' && typeof vb === 'string') {
    if (def.unit === 'DATE') return { agree: va === vb, exact: va === vb };
    if (def.compare === 'symbol') {
      const ok = va.replace(/\s+/g, '').toUpperCase() === vb.replace(/\s+/g, '').toUpperCase();
      return { agree: ok, exact: va === vb };
    }
    const ok = normText(va) === normText(vb);
    return { agree: ok, exact: va === vb };
  }
  return { agree: JSON.stringify(va) === JSON.stringify(vb), exact: true };
}

/**
 * Whether a reading still gives the value a person selected from it: the same figure (within the
 * field's tolerance), the same date or symbol, the same words. Unlike the agreement of sources,
 * descriptive text is compared too, since a person chose those words.
 */
function sameSelected(def: FieldDef, now: FieldValue, then: FieldValue): boolean {
  // the figure the person saw, to the rounding of the arithmetic: not one within the field's tolerance
  if (typeof now === 'number' && typeof then === 'number') return Math.abs(now - then) <= 1e-9 * Math.max(1, Math.abs(then));
  if (typeof now === 'string' && typeof then === 'string') {
    if (def.unit === 'DATE') return now === then;
    if (def.compare === 'symbol') return now.replace(/\s+/g, '').toUpperCase() === then.replace(/\s+/g, '').toUpperCase();
    return normText(now) === normText(then);
  }
  return JSON.stringify(now) === JSON.stringify(then);
}

function byAuthority(a: Candidate, b: Candidate): number {
  if (a.hierarchyRank !== b.hierarchyRank) return a.hierarchyRank - b.hierarchyRank;
  if (Math.abs(a.confidence - b.confidence) > 1e-9) return b.confidence - a.confidence;
  const pa = a.precision ?? Number.MAX_VALUE;
  const pb = b.precision ?? Number.MAX_VALUE;
  if (pa !== pb) return pa - pb;
  return a.id < b.id ? -1 : 1;
}

/** Two figures whose digits differ by one changed, missing or extra digit (7,153.46 and 7,143.46; 81.62 and 8.62). */
export function oneDigitApart(a: FieldValue, b: FieldValue): boolean {
  if (typeof a !== 'number' || typeof b !== 'number' || a === b || Math.sign(a) !== Math.sign(b)) return false;
  const x = String(Math.abs(a));
  const y = String(Math.abs(b));
  if (x.length === y.length) return [...x].filter((ch, i) => ch !== y[i]).length === 1;
  if (Math.abs(x.length - y.length) !== 1) return false;
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  return [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

/** An OCR reading of low confidence: a figure may be misread. */
function isWeakOcr(c: Candidate): boolean {
  return c.method === 'ocr' && c.confidence < WEAK_CONF;
}

/**
 * A reading that does not stand against a better one: a low-confidence OCR reading, or one made
 * without its chapter (the chapter map of the document does not have it, and the reader took the
 * pages under a heading of that name or searched the whole document).
 */
function isWeak(c: Candidate): boolean {
  return isWeakOcr(c) || !!c.chapterNotFound;
}

export function fmtValue(v: FieldValue, unit: string): string {
  if (v === null || v === undefined) return 'n/a';
  if (Array.isArray(v)) return v.join('; ');
  if (typeof v === 'object') return `table (${(v as any).rows?.length ?? 0} rows)`;
  if (typeof v === 'number') {
    if (unit === 'INR') return `${v < 0 ? '-' : ''}₹${(Math.abs(v) / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 4 })} cr`;
    // a computed ratio can carry many decimals; four keep every figure the sources state
    if (unit === 'PCT') return `${v.toLocaleString('en-IN', { maximumFractionDigits: 4 })}%`;
    if (unit === 'TIMES') return `${v.toLocaleString('en-IN', { maximumFractionDigits: 4 })}x`;
    return v.toLocaleString('en-IN', { maximumFractionDigits: 6 });
  }
  return String(v);
}

export function detectPeriods(candidates: Candidate[]): CasePeriods {
  const counts = new Map<string, number>();
  for (const c of candidates) {
    if (!c.period || !c.fieldKey.startsWith('fin.')) continue;
    counts.set(c.period, (counts.get(c.period) ?? 0) + 1);
  }
  const good = [...counts.entries()].filter(([, n]) => n >= 5).map(([p]) => p);
  const annual = good.filter((p) => /^FY\d{4}$/.test(p)).sort();
  const stub = good.filter((p) => !/^FY\d{4}$/.test(p)).sort();
  return { annual, stub, latestAnnual: annual.length ? annual[annual.length - 1] : null };
}

interface Cluster {
  members: Candidate[];
  rep: Candidate;
  families: Set<string>;
  weak: boolean;
}

/**
 * Why a reading cannot be used at the appraisal date, or null when it can: its document is
 * excluded, it is a public-data snapshot no reviewer has approved, or it was published after the
 * appraisal reference time.
 */
export function setAsideReason(c: Candidate, doc: SourceDocument | undefined, excluded: ReadonlySet<string>, refTime: string): SetAsideCandidate | null {
  if (excluded.has(c.citation.docId)) return { candidateId: c.id, reason: 'excluded', detail: 'Document excluded by the reviewer' };
  if (doc?.docType === 'PUBLIC_SNAPSHOT' && doc.approvalStatus !== 'approved') return { candidateId: c.id, reason: 'not-approved', detail: `Snapshot ${doc.approvalStatus === 'rejected' ? 'rejected' : 'awaiting approval'}` };
  const pub = publishedAt(c, doc);
  if (pub && toTime(pub) > toTime(refTime)) return { candidateId: c.id, reason: 'post-dated', detail: `Available ${/T/.test(pub) ? fmtDateTime(pub) : fmtDate(pub)}, after the appraisal reference time ${fmtDateTime(refTime)}` };
  return null;
}

const boardWords = (b: Board) => (b === 'SME' ? 'SME' : 'mainboard');

export function resolveFields(input: ResolveInput): ResolveOutput {
  const { docs, params } = input;
  const docMap = new Map(docs.map((d) => [d.docId, d]));
  const excluded = new Set(input.excludedDocIds ?? []);
  const overrides = input.overrides ?? {};
  const refTime = referenceTimeOf(params.appraisalDate);
  const refMs = toTime(refTime);
  const periods = detectPeriods(input.candidates);
  const docUse: ResolveOutput['docUse'] = {};
  for (const d of docs) docUse[d.docId] = { used: 0, setAside: {} };

  // group candidates by field id
  const byId = new Map<string, Candidate[]>();
  for (const c of input.candidates) {
    const id = fieldId(c.fieldKey, c.period ?? null);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id)!.push(c);
  }

  // every catalogue field (and period) gets a record, found or not
  const ids: { id: string; def: FieldDef; period: string | null }[] = [];
  for (const def of FIELDS) {
    if (def.periodic) {
      const ps = def.periods === 'annual' ? periods.annual : [...periods.annual, ...periods.stub];
      for (const p of ps) ids.push({ id: fieldId(def.key, p), def, period: p });
      // periods found only in other sources are still shown
      for (const [id, cs] of byId) {
        if (cs[0].fieldKey === def.key && cs[0].period && !ps.includes(cs[0].period)) ids.push({ id, def, period: cs[0].period });
      }
    } else ids.push({ id: def.key, def, period: null });
  }

  const fields: Record<string, FieldRecord> = {};
  for (const { id, def, period } of ids) {
    const all = (byId.get(id) ?? []).slice().sort(byAuthority);
    const setAside: SetAsideCandidate[] = [];
    const usable: Candidate[] = [];
    // a limit the policy states for this board goes before a general one; one for the other board is never used
    const ownBoard = all.some((c) => c.board === params.board && !excluded.has(c.citation.docId));
    for (const c of all) {
      const aside = setAsideReason(c, docMap.get(c.citation.docId), excluded, refTime);
      if (aside) setAside.push(aside);
      else if (c.board ? c.board !== params.board : ownBoard && c.citation.docType === 'INVESTMENT_POLICY')
        setAside.push({
          candidateId: c.id,
          reason: 'other-board',
          detail: c.board ? `The policy states ${fmtValue(c.value, def.unit)} for ${boardWords(c.board)} issues (${c.citation.locator ?? 'the policy'}${c.citation.page ? `, page ${c.citation.page}` : ''}); this is ${params.board === 'SME' ? 'an SME' : 'a mainboard'} issue` : `General limit of the policy; it states another one for ${boardWords(params.board)} issues, which is used`,
        });
      else usable.push(c);
    }

    // cluster usable readings by agreement
    const clusters: Cluster[] = [];
    for (const c of usable) {
      const fam = sourceFamily(docMap.get(c.citation.docId));
      const k = clusters.find((cl) => valuesAgree(def, cl.rep, c).agree);
      if (k) {
        k.members.push(c);
        k.families.add(fam);
        k.weak = k.weak && isWeak(c);
      } else clusters.push({ members: [c], rep: c, families: new Set([fam]), weak: isWeak(c) });
    }
    // Weak readings against a better one of the same or a higher authority: an OCR outlier, or a
    // reading made without its chapter where the chapter of another reading was found. Each is set
    // aside by name (shown with the field and in an exception), not dropped.
    if (clusters.length > 1) {
      for (const k of [...clusters]) {
        if (!k.weak) continue;
        const kRank = Math.min(...k.members.map((m) => m.hierarchyRank));
        // Two clauses of the Investment Policy are two statements, not one figure read twice: a
        // disagreement between them is never a misread. (An offer document prints one figure in
        // many places; there a weak reading still gives way.)
        const twoStatements = (m: Candidate) => m.citation.docType === 'INVESTMENT_POLICY' && k.members.every((x) => x.citation.docId === m.citation.docId && !!x.citation.locator && !!m.citation.locator && x.citation.locator !== m.citation.locator);
        const stronger = clusters.find((o) => o !== k && o.members.some((m) => !isWeak(m) && m.hierarchyRank <= kRank && !twoStatements(m)));
        if (stronger) {
          clusters.splice(clusters.indexOf(k), 1);
          const better = stronger.members.find((m) => !isWeak(m) && m.hierarchyRank <= kRank)!;
          for (const m of k.members)
            setAside.push(
              m.chapterNotFound
                ? {
                    candidateId: m.id,
                    reason: 'chapter-not-found',
                    detail: `Read without its chapter ("${m.chapterNotFound}" is not in the chapter map of ${m.citation.fileName}): ${fmtValue(m.value, def.unit)}${m.citation.page ? ` on page ${m.citation.page}` : ''} disagrees with ${fmtValue(better.value, def.unit)} from ${better.citation.fileName}${better.citation.page ? ` page ${better.citation.page}` : ''}, read where it belongs; set aside`,
                  }
                : {
                    candidateId: m.id,
                    reason: 'ocr-outlier',
                    detail: `OCR reading ${fmtValue(m.value, def.unit)} (confidence ${m.confidence.toFixed(2)}) disagrees with ${fmtValue(stronger.rep.value, def.unit)} from ${stronger.rep.citation.fileName}; treated as a misread`,
                  },
            );
        }
      }
    }
    // Only OCR readings of a figure (the same advertisement in several newspapers): two or more
    // documents that read it the same outvote a single reading one digit away from theirs, the way
    // OCR misreads a figure. Readings further apart stay a conflict for the reviewer.
    if (clusters.length > 1) {
      for (const k of [...clusters]) {
        if (!k.weak || k.members.length !== 1) continue;
        const m = k.members[0];
        // the way OCR misreads a figure: this rule is for OCR readings only
        if (!isWeakOcr(m)) continue;
        const majority = clusters.find(
          (o) => o !== k && new Set(o.members.map((x) => x.citation.docId)).size >= 2 && o.members.every((x) => x.hierarchyRank <= m.hierarchyRank) && oneDigitApart(o.rep.value, m.value),
        );
        if (!majority) continue;
        clusters.splice(clusters.indexOf(k), 1);
        const n = new Set(majority.members.map((x) => x.citation.docId)).size;
        setAside.push({
          candidateId: m.id,
          reason: 'ocr-outlier',
          detail: `OCR reading ${fmtValue(m.value, def.unit)} (confidence ${m.confidence.toFixed(2)}) is one digit away from ${fmtValue(majority.rep.value, def.unit)}, read the same in ${n} other documents; treated as a misread`,
        });
      }
    }
    for (const s of setAside) {
      const docId = all.find((c) => c.id === s.candidateId)?.citation.docId;
      if (docId && docUse[docId]) docUse[docId].setAside[s.reason] = (docUse[docId].setAside[s.reason] ?? 0) + 1;
    }

    const conf = def.confidentiality ?? 'PUBLIC';
    const rec: FieldRecord = {
      id,
      fieldKey: def.key,
      label: def.label,
      group: def.group,
      period,
      value: null,
      unit: def.unit,
      status: 'missing',
      validation: { status: 'pass', messages: [] },
      confidence: 0,
      mandatory: def.mandatory,
      primary: null,
      candidates: all,
      conflict: null,
      override: null,
      stale: null,
      changeable: def.changeable,
      confidentiality: conf,
      setAside,
      notes: [],
      applicability: null,
    };

    if (clusters.length === 1) {
      const k = clusters[0];
      const primary = k.members[0];
      rec.primary = primary;
      rec.value = primary.value;
      rec.confidence = primary.confidence;
      const docsInCluster = new Set(k.members.map((m) => m.citation.docId));
      const sectionsInDoc = new Set(k.members.filter((m) => m.citation.docId === primary.citation.docId).map((m) => `${m.citation.page}`));
      // The same figure in another document of the family, of another kind (the abridged prospectus
      // beside the prospectus): one more place of the issuer's own documents where it is printed.
      // It is the same issuer saying it twice, so it is internal consistency and never an
      // independent source; copies of one kind do not count at all (see sameMake).
      const primaryDoc = docMap.get(primary.citation.docId);
      const otherMakes = new Map<string, Candidate>();
      for (const m of sourceFamily(primaryDoc) === 'offer-document' ? k.members : []) {
        const d = docMap.get(m.citation.docId);
        if (!d || d.docId === primary.citation.docId || sameMake(d, primaryDoc) || sourceFamily(d) !== 'offer-document') continue;
        if (!otherMakes.has(d.docId)) otherMakes.set(d.docId, m);
      }
      const otherKinds = new Set([...otherMakes.keys()].map((id) => docMap.get(id)!.docType));
      const compared = def.compare !== 'none' && def.unit !== 'TABLE';
      // Two readings confirm each other only when they were made in two ways. The summary-table
      // reader knows a row by its label, so the same table printed twice is read twice the same
      // way, a misreading included: two of its readings are one reading (see Candidate.reader).
      const twoWays = (a: Candidate, b: Candidate) => !(a.reader && a.reader === b.reader);
      const inPrimaryDoc = k.members.filter((m) => m.citation.docId === primary.citation.docId);
      const inOtherMakes = k.members.filter((m) => otherMakes.has(m.citation.docId));
      const acrossTwoWays = inPrimaryDoc.some((a) => inOtherMakes.some((b) => twoWays(a, b)));
      const pagesTwoWays = inPrimaryDoc.some((a) => inPrimaryDoc.some((b) => a.citation.page !== b.citation.page && twoWays(a, b)));
      // A reading made without its chapter may have been taken from the wrong place. Only a reading
      // made where it belongs (in a chapter that was found, or in another document) that states the
      // same value confirms it: a second reading made the same way does not, and neither does any
      // reading of a field whose readings are not compared with each other.
      if (primary.chapterNotFound && !(compared && k.members.some((m) => !m.chapterNotFound))) {
        rec.status = 'low-confidence';
        rec.notes!.push(`Read without its chapter ("${primary.chapterNotFound}" is not in the chapter map of ${primary.citation.fileName}), and no reading made where it belongs states the same value: to be checked on the page`);
      } else if (k.families.size >= 2) {
        rec.status = 'validated';
        rec.agreement = 'independent';
        rec.notes!.push(`Agrees across ${k.families.size} independent sources (${[...docsInCluster].map((d) => docMap.get(d)?.fileName ?? d).join(', ')})`);
      } else if (otherKinds.size >= 1 && compared && acrossTwoWays) {
        rec.status = 'validated';
        rec.agreement = 'internal';
        const places = [...otherMakes.values()].map((m) => `${m.citation.fileName}${m.citation.page ? ` p.${m.citation.page}` : ''}`);
        // a place that prints a figure a little off (a rounding) is said to agree within tolerance, not to be the same
        const exact = k.members.every((m) => valuesAgree(def, primary, m).exact);
        rec.notes!.push(
          `${exact ? 'Consistent' : 'Consistent within tolerance'} in ${sectionsInDoc.size + otherMakes.size} places of the issuer's own documents: ${primary.citation.fileName}${primary.citation.page ? ` p.${[...sectionsInDoc].join(', ')}` : ''} and ${places.join(', ')} (internal consistency, not an independent source)`,
        );
      } else if (sectionsInDoc.size >= 2 && compared && pagesTwoWays) {
        rec.status = 'validated';
        rec.agreement = 'internal';
        rec.notes!.push(`Consistent on ${sectionsInDoc.size} pages of ${primary.citation.fileName} (internal consistency)`);
      } else {
        rec.status = primary.confidence < params.lowConfidenceThreshold ? 'low-confidence' : 'single-source';
        if (compared && (otherKinds.size >= 1 || sectionsInDoc.size >= 2)) {
          const places = [...new Set(k.members.map((m) => `${m.citation.fileName}${m.citation.page ? ` p.${m.citation.page}` : ''}`))];
          rec.notes!.push(`Printed in ${places.length} places (${places.join(', ')}), all read by the reader of summary tables, which knows a row by its label: one reading made ${places.length} times, not a confirmation`);
        }
      }
      if (rec.status === 'validated' && primary.confidence < params.lowConfidenceThreshold) {
        rec.notes!.push(`Primary reading has low confidence (${primary.confidence.toFixed(2)}) but is corroborated`);
      }
      for (const m of k.members.slice(1)) {
        const ag = valuesAgree(def, primary, m);
        if (!ag.exact && def.compare !== 'none' && def.unit !== 'TABLE')
          rec.notes!.push(`Within tolerance: ${fmtValue(m.value, def.unit)} in ${m.citation.fileName} vs ${fmtValue(primary.value, def.unit)} (difference not material)`);
      }
    } else if (clusters.length > 1) {
      clusters.sort((a, b) => byAuthority(a.members[0], b.members[0]) || b.families.size - a.families.size);
      const proposed = clusters[0].members[0];
      rec.status = 'conflict';
      rec.primary = proposed;
      rec.value = proposed.value;
      rec.confidence = proposed.confidence;
      rec.conflict = {
        values: clusters.map((k) => ({
          value: k.rep.value,
          candidateIds: k.members.map((m) => m.id),
          sources: [...new Set(k.members.map((m) => `${m.citation.fileName}${m.citation.page ? ` p.${m.citation.page}` : ''}`))],
        })),
        proposedCandidateId: proposed.id,
        material: true,
        explanation: `${clusters.length} different values beyond tolerance. Proposed by source hierarchy: ${fmtValue(proposed.value, def.unit)} (${proposed.citation.fileName}, rank ${proposed.hierarchyRank}). Not applied until a reviewer confirms.`,
      };
    }
    for (const c of usable) if (docUse[c.citation.docId]) docUse[c.citation.docId].used++;

    // reviewer / analyst overrides
    const ov = overrides[id];
    if (ov) {
      const selection = ov.kind === 'selection' && !!ov.candidateId;
      const sel = selection ? all.find((c) => c.id === ov.candidateId) : undefined;
      // A person selected a reading's value. Should that reading be gone, or now give another value
      // (a new version of a document, a changed book, a table read again), the selection was not
      // made for it: it does not carry over, and the field stays as its readings leave it until a
      // person selects again. A table is compared by the fingerprint kept with the selection; a
      // selection of a table recorded without one holds while its reading is there.
      const what = ov.value !== null ? fmtValue(ov.value, def.unit) : 'a reading';
      // a reading whose document is no longer in use (removed, a snapshot rejected, dated after the
      // appraisal) is gone for the selection too
      const asideSel = sel ? setAside.find((a) => a.candidateId === sel.id && (a.reason === 'excluded' || a.reason === 'not-approved' || a.reason === 'post-dated')) : undefined;
      const changed = sel && (ov.value !== null ? !sameSelected(def, sel.value, ov.value) : !!ov.valueKey && valueKey(sel.value) !== ov.valueKey);
      if (selection && !sel) {
        rec.notes!.push(`${ov.by} selected ${what} on ${fmtDateTime(ov.at)}; that reading is no longer among the readings of this value, so the selection no longer applies. Select a value again.`);
      } else if (asideSel) {
        rec.notes!.push(`${ov.by} selected ${what} on ${fmtDateTime(ov.at)}; that reading is now set aside (${asideSel.detail ?? asideSel.reason}), so the selection no longer applies. Select a value again.`);
      } else if (changed) {
        rec.notes!.push(`${ov.by} selected ${what} on ${fmtDateTime(ov.at)}; the reading selected now gives ${ov.value !== null ? fmtValue(sel!.value, def.unit) : 'another table'}, so the selection no longer applies. Select a value again.`);
      } else if (selection && sel) {
        rec.override = ov;
        rec.primary = sel;
        rec.value = sel.value;
        rec.confidence = sel.confidence;
        rec.status = 'reviewer-resolved';
      } else {
        rec.override = ov;
        rec.value = ov.value;
        rec.confidence = 1;
        rec.status = ov.kind === 'analyst-input' ? 'analyst-input' : 'reviewer-corrected';
      }
    }
    fields[id] = rec;
  }

  // an anchor allocation filing in the case (and not set aside) means there is an anchor portion
  const anchorFiled = docs.some((d) => d.docType === 'ANCHOR_ALLOCATION' && !excluded.has(d.docId));
  // what a document in use states not to exist
  const absent = docs.filter((d) => !excluded.has(d.docId)).flatMap((d) => (input.fieldNotes?.[d.docId] ?? []).filter((n) => n.absent));
  const seen = docs.filter((d) => !excluded.has(d.docId)).flatMap((d) => (input.fieldNotes?.[d.docId] ?? []).filter((n) => !n.absent && n.board === params.board));
  applyApplicability(fields, params.board, refMs, anchorFiled, absent, seen);
  applyStaleness(fields, docMap, refTime);
  return { fields, periods, referenceTime: refTime, docUse };
}

// ---------------------------------------------------------------------------
// Applicability (conditions that depend on other resolved values)
// ---------------------------------------------------------------------------

function num(fields: Record<string, FieldRecord>, id: string): number | null {
  const v = fields[id]?.value;
  return typeof v === 'number' ? v : null;
}

function applyApplicability(fields: Record<string, FieldRecord>, board: Board, refMs: number, anchorFiled: boolean, absent: FieldNote[] = [], seen: FieldNote[] = []) {
  const openDate = fields['issue.openDate']?.value as string | null;
  const listing = fields['mkt.listingDate'];
  const listed = listing && typeof listing.value === 'string' && toTime(listing.value) <= refMs && listing.status !== 'missing';
  const anchorUsable = (fields['anchor.shares']?.value ?? null) !== null || (fields['anchor.amount']?.value ?? null) !== null;
  for (const rec of Object.values(fields)) {
    const def = FIELD_MAP[rec.fieldKey];
    let na: string | null = null;
    if (!def.applicableTo.includes(board)) na = `Not applicable to ${board === 'SME' ? 'SME' : 'Mainboard'} issues`;
    else if (def.periodic && def.periods === 'annual' && rec.period && !/^FY/.test(rec.period)) na = 'Annual figure only';
    else
      switch (def.condition) {
        case 'freshIssue':
          if (num(fields, 'issue.freshIssueShares') === 0) na = 'Offer is an offer for sale only (no fresh issue)';
          break;
        case 'ofs':
          if (num(fields, 'issue.ofsShares') === 0) na = 'No offer for sale component';
          break;
        case 'employeeReservation':
          if (num(fields, 'issue.employeeReservationShares') === 0) na = 'No employee reservation';
          break;
        case 'anchor':
          if (!anchorUsable) {
            const anchorDate = fields['issue.anchorBidDate']?.value as string | null;
            if (anchorDate && toTime(anchorDate) > refMs) na = `Anchor allocation on ${fmtDate(anchorDate)}, after the appraisal date`;
            // SME issues may have no anchor portion; with an allocation filing in the case, values not
            // read are gaps to report, not "not applicable"
            else if (board === 'SME' && !anchorFiled) na = 'No anchor portion';
          }
          break;
        case 'postListing':
          if (!listed) na = 'Not yet listed at the appraisal date';
          break;
        case 'afterOpen':
          if (openDate && Date.parse(`${openDate}T10:00:00+05:30`) > refMs) na = `Bidding opens ${fmtDate(openDate)}, after the appraisal date`;
          break;
      }
    // no source gives a value, and one states that there is nothing to give (including format-level
    // absences such as Schedule III Division III NBFC balance sheets on periodic fields)
    if (!na && rec.status === 'missing') {
      const stated = absent.find((n) => n.keys.includes(rec.fieldKey));
      if (stated) {
        na = stated.text;
        rec.statedAbsent = true;
      }
    }
    // the policy states it, for issues on the other board only: for this one it has no such limit
    if (!na && rec.status === 'missing' && rec.setAside?.length && rec.setAside.every((s) => s.reason === 'other-board') && !seen.some((n) => n.keys.includes(rec.fieldKey))) {
      na = `Not in this policy for ${boardWords(board)} issues: it is stated for ${boardWords(board === 'SME' ? 'MAINBOARD' : 'SME')} issues only`;
      rec.statedAbsent = true;
    }
    if (na) {
      rec.applicability = na;
      if (rec.status === 'missing' || rec.status === 'single-source' || rec.status === 'conflict' || rec.status === 'low-confidence' || rec.status === 'validated') {
        if (!(def.condition === 'freshIssue' && rec.fieldKey === 'issue.freshIssueShares')) {
          if (rec.status !== 'missing') rec.notes!.push(`Value kept for reference: ${na.toLowerCase()}`);
          rec.status = 'not-applicable';
          if (rec.conflict) rec.conflict = { ...rec.conflict, material: false };
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Staleness of changeable market data
// ---------------------------------------------------------------------------

function applyStaleness(fields: Record<string, FieldRecord>, docMap: Map<string, SourceDocument>, refTime: string) {
  for (const rec of Object.values(fields)) {
    const def = FIELD_MAP[rec.fieldKey];
    if (!def.changeable || !rec.primary || rec.status === 'not-applicable') continue;
    const doc = docMap.get(rec.primary.citation.docId);
    const asOf = rec.primary.observedAt ?? doc?.dataAsOf ?? doc?.versionDate ?? null;
    let info: StalenessInfo;
    if (!asOf) info = { dataAsOf: null, retrievedAt: doc?.retrievedAt ?? null, ageHours: null, status: 'unknown', message: 'Data time not recorded' };
    else {
      const age = hoursBetween(asOf, refTime);
      const finalDate = def.finalAfter ? (fields[def.finalAfter]?.value as string | null) : null;
      const isFinal = finalDate ? toTime(asOf) >= Date.parse(`${finalDate}T17:00:00+05:30`) : false;
      if (isFinal) info = { dataAsOf: asOf, retrievedAt: doc?.retrievedAt ?? null, ageHours: age, status: 'fresh', message: `Final figure (captured ${fmtDateTime(asOf)}, after bidding closed on ${fmtDate(finalDate)})` };
      else if (age > (def.freshnessHours ?? 24))
        info = { dataAsOf: asOf, retrievedAt: doc?.retrievedAt ?? null, ageHours: age, status: 'stale', message: `Data as of ${fmtDateTime(asOf)} is ${age < 72 ? `${Math.round(age)} hours` : `${Math.round(age / 24)} days`} old at the appraisal reference time (limit ${def.freshnessHours ?? 24} hours)` };
      else info = { dataAsOf: asOf, retrievedAt: doc?.retrievedAt ?? null, ageHours: age, status: 'fresh', message: `Data as of ${fmtDateTime(asOf)} (${Math.round(age)} hours before the appraisal reference time)` };
    }
    rec.stale = info;
  }
}

export function confidentialityOf(rec: FieldRecord, doc?: SourceDocument): string {
  return rec.confidentiality ?? (doc ? DEFAULT_CONFIDENTIALITY[doc.docType] : 'PUBLIC');
}
