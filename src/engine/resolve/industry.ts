// The issuer's industry in the bank's classification (WP5). The offer document names its own
// industry: in the title of the industry report it draws its market data from, and in the first
// sentence of its business chapter. (An exchange's own industry classification, where the case has
// one, stays a reading of its own and is compared with this one.) The bank's exposure book names its own industries. Both are
// read against one sector vocabulary (catalog/sectors.ts), on this machine, and the book industry
// they share is proposed as a low-confidence value for a person to confirm. Where the offer
// document's industry is in none of the book's industries, its own words are proposed instead,
// and the exposure lookup then finds no existing investment and says so (resolve/link.ts).

import type { Candidate, TableValue } from '../types';
import { sectorMentions, sectorsIn } from '../catalog/sectors';

/** Below the low-confidence threshold: a matched industry is a proposal until a person confirms it. */
export const INDUSTRY_CONFIDENCE = 0.72;

interface Evidence {
  c: Candidate;
  text: string;
  weight: number;
  what: string;
}

const byRank = (a: Candidate, b: Candidate) => a.hierarchyRank - b.hierarchyRank || b.confidence - a.confidence;

/** The industry in the title of an industry report: without "report on", "Indian", "market" and the like. */
export function industryWords(title: string): string {
  let t = title.replace(/\s+/g, ' ').trim();
  t = t.replace(/^.*?\b(?:report|assessment|study|chapter|analysis|overview)\s+(?:on|for|of)\s+(?:the\s+)?/i, '');
  t = t.replace(/^(?:industry|market)\s+(?:research\s+)?report\s+/i, '');
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t
      .replace(/^(?:global|indian?|the)\s+(?:and\s+)?/i, '')
      .replace(/\s+in\s+india$/i, '')
      .replace(/\s+(?:industry|market|sector)(?:\s+(?:research\s+)?report)?$/i, '')
      .replace(/\s+report$/i, '')
      .trim();
  }
  return t ? t[0].toUpperCase() + t.slice(1) : title.trim();
}

const quoteList = (xs: string[]) => xs.map((x) => `"${x}"`).join(', ');

/**
 * The candidates of a case with the issuer's industry proposed from the offer document and the
 * bank's industry book, from readings usable at the appraisal date. Earlier classifications made
 * by the engine are replaced; anything a document states for the field is kept. The proposal's id is fixed by the page it rests on, so a
 * person's confirmation of it holds on every run.
 */
export function deriveIndustry(candidates: Candidate[], usable: (c: Candidate) => boolean = () => true): Candidate[] {
  const rest = candidates.filter((c) => !(c.fieldKey === 'issuer.industry' && c.method === 'derived-in-source'));
  const best = (key: string) => rest.filter((c) => c.fieldKey === key && usable(c) && typeof c.value === 'string' && c.value.trim()).sort(byRank)[0] ?? null;
  const report = best('issuer.industryReport');
  const business = best('issuer.business');
  const evidence: Evidence[] = [];
  if (report) evidence.push({ c: report, text: String(report.value), weight: 2, what: 'the title of the industry report the offer document draws on' });
  if (business) evidence.push({ c: business, text: String(business.value), weight: 1, what: "the offer document's description of the business" });
  if (!evidence.length) return rest;

  // the sectors the offer document names: the report title counts twice, and of two sectors
  // named as often, the one named first leads. A sector whose word only qualifies another's
  // ("banking" in "banking software") counts for nothing, but is named where the book has it.
  const sectors = new Map<string, { name: string; score: number; order: number; words: string[]; from: Evidence[] }>();
  evidence.forEach((ev, k) => {
    const { main, minor } = sectorMentions(ev.text);
    for (const h of [...main.map((x) => ({ ...x, weight: ev.weight })), ...minor.map((x) => ({ ...x, weight: 0 }))]) {
      const cur = sectors.get(h.sector.id) ?? { name: h.sector.name, score: 0, order: Infinity, words: [], from: [] };
      cur.score += h.weight;
      cur.order = Math.min(cur.order, k * 1e6 + h.index);
      cur.words.push(...h.words.filter((x) => !cur.words.some((y) => y.toLowerCase() === x.toLowerCase())));
      cur.from.push(ev);
      sectors.set(h.sector.id, cur);
    }
  });
  const ranked = [...sectors.entries()].sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order);

  // the industries of the bank's book, each read against the same sectors
  const bookC = rest.filter((c) => c.fieldKey === 'exp.industryBook' && c.unit === 'TABLE' && usable(c)).sort(byRank)[0] ?? null;
  const rows = ((bookC?.value as TableValue | null)?.rows ?? []).map((r) => String(r[0] ?? '').trim()).filter(Boolean);
  const rowSectors = rows.map((name) => ({ name, sectors: new Set(sectorsIn(name).map((h) => h.sector.id)) }));
  const inBook = (id: string) => rowSectors.filter((r) => r.sectors.has(id)).map((r) => r.name);

  const top = ranked[0] ?? null;
  const lead = top?.[1].from[0] ?? evidence[0];
  const page = (ev: Evidence) => (ev.c.citation.page ? `page ${ev.c.citation.page}` : 'the offer document');
  const named = top ? `${quoteList(top[1].words)} in ${top[1].from.map((ev) => `${ev.what} (${page(ev)})`).join(' and ')}` : '';
  const others = ranked.slice(1).flatMap(([id, s]) => (inBook(id).length ? [`${quoteList(inBook(id))} (for ${quoteList(s.words)})`] : []));
  const also = others.length ? ` The book's ${others.join(' and ')} may also apply.` : '';

  let values: string[] = [];
  let note = '';
  if (top && inBook(top[0]).length) {
    values = inBook(top[0]);
    // several book industries in the sector: the ones whose own words the offer document uses;
    // the others of the sector are named, never dropped unseen
    let left: string[] = [];
    if (values.length > 1) {
      const text = evidence.map((e) => e.text.toLowerCase()).join(' ');
      const used = values.filter((v) => v.toLowerCase().split(/[^a-z]+/).some((x) => x.length > 3 && text.includes(x)));
      if (used.length) {
        left = values.filter((v) => !used.includes(v));
        values = used;
      }
    }
    const sameSector = left.length ? ` The book's ${quoteList(left)} ${left.length === 1 ? 'is' : 'are'} in the same sector; the words of the offer document are closer to the one${values.length > 1 ? 's' : ''} proposed.` : '';
    note = `Matched to ${quoteList(values)} in the bank's industry book (${top[1].name.toLowerCase()}): the offer document names ${named}.${sameSector}${also}${values.length > 1 ? ' More than one industry of the book fits: a person chooses.' : ''} A person confirms the classification; until then a policy check that uses it says it rests on an unconfirmed value.`;
  } else if (report) {
    values = [industryWords(String(report.value))];
    note = `The industry named in ${evidence[0].what} (${page(evidence[0])}). ${top ? `Its sector (${top[1].name.toLowerCase()}) is` : 'It is'} not one of the industries in the bank's book, so no existing investment is found for it.${also} A person confirms the classification with Mid Office.`;
  } else return rest;

  const src = top && inBook(top[0]).length ? lead.c : report!;
  const derived: Candidate[] = values.map((value, i) => ({
    id: `${src.citation.docId}/issuer.industry/book${values.length > 1 ? `-${i}` : ''}`,
    fieldKey: 'issuer.industry',
    period: null,
    value,
    unit: 'TEXT',
    rawText: String(src.value),
    citation: { ...src.citation },
    confidence: INDUSTRY_CONFIDENCE,
    method: 'derived-in-source',
    hierarchyRank: src.hierarchyRank,
    observedAt: src.observedAt ?? null,
    derivedFrom: [...evidence.map((e) => e.c.fieldKey), ...(bookC ? ['exp.industryBook'] : [])],
    notes: [note],
  }));
  return [...rest, ...derived];
}
