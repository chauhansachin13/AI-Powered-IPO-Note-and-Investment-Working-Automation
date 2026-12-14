// The three things the language model does in VeriIPO, each followed by deterministic checks:
//   askDocuments    answers a question from the public pages, citing passages; every quote must be
//                   on its page and every figure in the answer must appear in a quote
//   findFieldValue  looks for a value the extractors did not find; the value must sit in a quote
//                   that is on its page, and it is only ever proposed: a person records it
//   draftNarrative  writes a section's narrative from the section's facts; every figure in the
//                   draft must be one of those facts
// Nothing here changes the case. Results go to a person, who decides what to keep.

import type { Citation, Confidentiality, FieldRecord, FieldValue, NoteSection, SourceDocument, Unit } from '../types';
import { FIELDS, FIELD_MAP } from '../catalog/fields';
import { type AccessIndex, maxLevel } from '../security/access';
import { DOC_TYPE_LABELS } from '../catalog/sources';
import { periodFromKey } from '../catalog/periods';
import { MONTH_NAMES } from '../util/dates';
import { CH } from '../extract/rhp';
import { type CorpusPage, spanBox } from './corpus';
import { checkPeriod } from './periodCheck';
import { type Hit, PageIndex, fuseRanks } from './search';
import { type AiCall, type AiCitation, type AiContent, type AiReply, SITE_TASKS } from './claude';
import { type FigureCheck, type Span, canonicalFigure, checkFigures, datesIn, figuresIn, findSpan, moneyScale, parseDate, quoteHasDate, supportedFigures } from './text';

// ---------------------------------------------------------------------------------------------
// Pages and citations
// ---------------------------------------------------------------------------------------------

export interface PageHit {
  docId: string;
  page: number;
  score: number;
}

/** Terms the documents use for the same thing: the prospectus and advertisements say "price band", the exchange notice "price range". */
const SAME_AS: [RegExp, string][] = [
  [/\bprice band\b/i, 'price range'],
  [/\bprice range\b/i, 'price band'],
  [/\blot size\b/i, 'bid lot'],
  [/\bbid lot\b/i, 'lot size'],
  [/\bgmp\b/i, 'grey market premium'],
  [/\bgrey market premium\b/i, 'gmp'],
];

/** The query with the other usual names of what it mentions. */
export function expandQuery(q: string): string {
  const extra = SAME_AS.filter(([re]) => re.test(q)).map(([, w]) => w);
  return extra.length ? `${q} ${extra.join(' ')}` : q;
}

/** The searchable public pages of a case with their BM25 index. Build once per case. */
export class CaseCorpus {
  readonly index: PageIndex;
  private keys: Map<string, string>;
  constructor(
    readonly pages: CorpusPage[],
    readonly docs: SourceDocument[],
  ) {
    this.index = new PageIndex(pages.map((p) => p.text));
    this.keys = new Map(docs.map((d, i) => [d.docId, `S${i + 1}`]));
  }
  key(docId: string): string {
    return this.keys.get(docId) ?? docId;
  }
  doc(docId: string): SourceDocument | undefined {
    return this.docs.find((d) => d.docId === docId);
  }
  /** Top pages for a query; `first` pages are placed ahead of the search results. */
  search(query: string, k: number, first: CorpusPage[] = []): { pages: CorpusPage[]; hits: PageHit[] } {
    return this.select(this.index.search(expandQuery(query), k * 4), k, first);
  }
  /** The pages to send for a ranked list of pages (best first); `first` pages are placed ahead of them. */
  select(scored: Hit[], k: number, first: CorpusPage[] = []): { pages: CorpusPage[]; hits: PageHit[] } {
    const pages: CorpusPage[] = [];
    const hits: PageHit[] = [];
    const add = (p: CorpusPage, score: number, room = k) => {
      if (pages.length >= room || pages.includes(p)) return;
      pages.push(p);
      // BM25 scores run to tens; fused scores are small fractions and keep more places
      hits.push({ docId: p.docId, page: p.page, score: Math.abs(score) < 1 ? Math.round(score * 1e4) / 1e4 : Math.round(score * 100) / 100 });
    };
    for (const p of first) add(p, Infinity);
    const top = scored[0]?.score ?? 0;
    const scoreOf = new Map(scored.map((h) => [this.pages[h.i], h.score]));
    // The prospectus has hundreds of pages and would otherwise take every place, so up to three places
    // go to other kinds of document that match nearly as well (exchange notice, advertisement, anchor
    // filing): they often state what the prospectus leaves as [●]. A short one (three pages or fewer)
    // comes whole, since BM25 cannot tell which of its pages holds the answer, even when that takes
    // up to two places more than k (otherwise the last one in could arrive without its key page).
    const main = k - Math.min(3, Math.max(0, k - pages.length - 2));
    for (const h of scored) {
      if (pages.length >= main) break;
      add(this.pages[h.i], h.score);
    }
    const kinds = new Set(pages.map((p) => this.doc(p.docId)?.docType));
    for (const h of scored) {
      const p = this.pages[h.i];
      const kind = this.doc(p.docId)?.docType;
      if (pages.length >= k || kinds.has(kind) || h.score < top * 0.3) continue;
      kinds.add(kind);
      const all = this.pages.filter((x) => x.docId === p.docId);
      const room = all.length <= 3 ? k + 2 : k;
      add(p, h.score, room);
      if (all.length <= 3) for (const x of all) add(x, scoreOf.get(x) ?? 0, room);
    }
    for (const h of scored) add(this.pages[h.i], h.score);
    return { pages, hits };
  }
  page(docId: string, page: number): CorpusPage | undefined {
    return this.pages.find((p) => p.docId === docId && p.page === page);
  }
  /**
   * What the model is told about the document a page comes from, besides the page text: only what
   * no one typed, that is the source key, the kind of document, its rank in the source hierarchy and
   * the page number. The title, version label and version date of a document are given or edited by
   * the analyst who adds it, and nothing an analyst typed goes to a model (CLAUDE.md rule 5); the
   * model reads a document's date from its pages.
   */
  /** How a page is named to the model: its source key, the kind of document and the page (no title, version or date). */
  title(docId: string, page: number): string {
    const d = this.doc(docId);
    return `${this.key(docId)} ${d ? DOC_TYPE_LABELS[d.docType] : 'Document'}, page ${page}`;
  }
  private about(p: CorpusPage): { title: string; context?: string } {
    const d = this.doc(p.docId);
    const title = this.title(p.docId, p.page);
    const context = d ? `rank ${d.hierarchyRank} in the source hierarchy (1 is the most authoritative)` : undefined;
    return context ? { title, context } : { title };
  }
  /** The documents the model reads: one plain-text document per page, with citations on. */
  documents(pages: CorpusPage[]): AiContent[] {
    return pages.map((p) => ({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: p.text }, ...this.about(p), citations: { enabled: true } }));
  }
  /** Characters a page sends as a document: its text, and its title and context lines. */
  size(p: CorpusPage): number {
    const a = this.about(p);
    return p.text.length + a.title.length + (a.context?.length ?? 0);
  }
  /**
   * The pages that fit in `room` characters (at least one), with their hits: a request keeps within
   * its task's limit on text sent (SITE_TASKS), however long the pages of a case are. The pages are
   * kept in the order of `keep` (indices into the pages; by default the order they come in, which
   * for search and findPages is their rank) until the next one does not fit, and are returned in the
   * order they came, with their hits.
   */
  fit<T>(found: { pages: CorpusPage[]; hits: T[] }, room: number, keep?: number[]): { pages: CorpusPage[]; hits: T[] } {
    const order = keep ?? found.pages.map((_, i) => i);
    const kept = new Set<number>();
    let used = 0;
    for (const i of order) {
      if (i < 0 || i >= found.pages.length || kept.has(i)) continue;
      used += this.size(found.pages[i]);
      if (kept.size && used > room) break;
      kept.add(i);
    }
    // a page the order leaves out is kept too when everything fits
    if (kept.size === found.pages.length) return found;
    const at = found.pages.map((_, i) => i).filter((i) => kept.has(i));
    return { pages: at.map((i) => found.pages[i]), hits: at.map((i) => found.hits[i]) };
  }
  /** The title and context lines sent with these pages: an answer may give a source key, page or rank from them. */
  described(pages: CorpusPage[]): string[] {
    return pages.flatMap((p) => {
      const a = this.about(p);
      return a.context ? [a.title, a.context] : [a.title];
    });
  }
}

export interface CheckedCitation {
  /** number shown next to the statement, from 1 */
  n: number;
  docId: string;
  page: number;
  quote: string;
  /** the quoted passage is on the cited page */
  found: boolean;
  span: Span | null;
  bbox: [number, number, number, number] | null;
}

class CitationChecker {
  readonly sources: CheckedCitation[] = [];
  private byKey = new Map<string, number>();
  constructor(private pages: CorpusPage[]) {}
  check(c: AiCitation): CheckedCitation {
    const k = `${c.documentIndex}:${c.start}:${c.end}:${c.citedText.length}`;
    const known = this.byKey.get(k);
    if (known !== undefined) return this.sources[known - 1];
    const page = this.pages[c.documentIndex];
    const span = page ? findSpan(page.text, c.citedText, { start: c.start, end: c.end }) : null;
    const out: CheckedCitation = { n: this.sources.length + 1, docId: page?.docId ?? '', page: page?.page ?? 0, quote: c.citedText, found: !!span, span, bbox: page && span ? spanBox(page, span) : null };
    this.sources.push(out);
    this.byKey.set(k, out.n);
    return out;
  }
}

interface ReplyMeta {
  at: string;
  model: string;
  fallback: boolean;
  usage: AiReply['usage'];
  pages: PageHit[];
}

export const meta = (reply: AiReply, hits: PageHit[]): ReplyMeta => ({ at: new Date().toISOString(), model: reply.model, fallback: reply.fallback, usage: reply.usage, pages: hits });

const READER =
  'You help an analyst on the debt capital markets desk of an Indian bank read the public offer documents of an IPO: the red herring prospectus, exchange notices, the anchor allocation filing and newspaper advertisements. The relevant pages are attached as documents; each title names the source key, the kind of document and the page.';

// ---------------------------------------------------------------------------------------------
// Ask the documents
// ---------------------------------------------------------------------------------------------

export const ASK_SYSTEM = `${READER}

Answer only from the attached pages and cite the passages that support each statement. Copy every figure exactly as printed, with its unit and period. Do not convert units, round, or calculate new figures: VeriIPO computes ratios separately with fixed formulas. If the pages do not answer the question, say so and say what is missing. Do not give an investment view or a recommendation. Keep the answer short: a few sentences or a short list.`;

export interface AskResult extends ReplyMeta {
  question: string;
  blocks: { text: string; refs: number[] }[];
  sources: CheckedCitation[];
  figures: FigureCheck[];
  /** at least one citation, every quote on its page, every figure in a quote */
  verified: boolean;
}

export async function askDocuments(corpus: CaseCorpus, question: string, call: AiCall, opts: { onText?: (d: string) => void; signal?: AbortSignal; k?: number } = {}): Promise<AskResult> {
  const q = question.trim();
  const { pages, hits } = corpus.fit(corpus.search(q, opts.k ?? 10), SITE_TASKS.ask.inputChars - ASK_SYSTEM.length - q.length);
  if (!pages.length) throw new Error('No page of the public documents shares words with the question. Try other words, for example the terms the prospectus uses.');
  const reply = await call({ task: 'ask', system: ASK_SYSTEM, content: [...corpus.documents(pages), { type: 'text', text: q }], onText: opts.onText, signal: opts.signal });
  const checker = new CitationChecker(pages);
  const blocks = reply.blocks.map((b) => ({ text: b.text, refs: [...new Set(b.citations.map((c) => checker.check(c).n))] }));
  const sources = checker.sources;
  // a figure may come from a quote (read with its page, see supportedFigures), the question, or what
  // the model was told about each document (its date, its rank)
  const support = [q, ...sources.filter((s) => s.found).map((s) => ({ quote: s.quote, page: corpus.page(s.docId, s.page)?.text })), ...pages.map((p) => `${corpus.key(p.docId)} page ${p.page}`), ...corpus.described(pages)];
  const figures = checkFigures(reply.text, support);
  return {
    ...meta(reply, hits),
    question: q,
    blocks,
    sources,
    figures,
    verified: sources.length > 0 && sources.every((s) => s.found) && figures.every((f) => f.found),
  };
}

// ---------------------------------------------------------------------------------------------
// Find a value the extractors did not find
// ---------------------------------------------------------------------------------------------

const UNIT_HINT: Record<Unit, string> = {
  INR: 'an amount of money (state the scale printed with it, such as ₹ million or ₹ crore)',
  INR_PER_SHARE: 'rupees per share',
  SHARES: 'a number of shares',
  PCT: 'a percentage',
  TIMES: 'a multiple (times)',
  DAYS: 'a number of days',
  COUNT: 'a count',
  DATE: 'a date',
  TEXT: 'a short text of one or two sentences that keeps the printed figures',
  LIST: 'a list',
  TABLE: 'a table',
};

/** Fields the finder can propose a value for (lists and tables are entered by hand). */
export function findable(f: Pick<FieldRecord, 'unit' | 'status'>): boolean {
  return f.unit !== 'TABLE' && f.unit !== 'LIST' && (f.status === 'missing' || f.status === 'conflict');
}

export function periodWords(key: string | null | undefined): string {
  if (!key) return '';
  const p = periodFromKey(key);
  if (!p) return key;
  const [y, m, d] = p.endDate.split('-').map(Number);
  if (p.kind === 'FY') return `the fiscal year ended March 31, ${y} (Fiscal ${y}, FY${String(y).slice(2)})`;
  return `the ${p.months} months ended ${MONTH_NAMES[m - 1]} ${d}, ${y}`;
}

export const FIND_SYSTEM = `${READER}

You look for one value at a time and answer in a fixed three-line form. Never calculate a value from other figures, and never take a figure for another period, entity or class of shares: if the pages do not state the value asked for, the answer is NOT FOUND.`;

export function findPrompt(f: Pick<FieldRecord, 'label' | 'period' | 'unit' | 'fieldKey'>): string {
  const def = FIELD_MAP[f.fieldKey];
  return [
    `Find this value in the attached pages: ${f.label}${f.period ? `, for ${periodWords(f.period)}` : ''}.`,
    def?.description ? `What it means: ${def.description}` : null,
    `Expected kind of value: ${UNIT_HINT[f.unit]}.`,
    '',
    'Answer with exactly these three lines:',
    'value: the value exactly as printed, or NOT FOUND',
    'unit: the unit or scale as printed (for example ₹ million, ₹ crore, %, ₹ per share, equity shares), or none',
    'where: the source key and page, and in a few words what the figure refers to',
    '',
    'After "value:" write only the value as printed ("value: <the figure as printed>"), with the citation of the passage that states it. Do not copy the passage onto the value line, and do not explain there. If the page prints a range, give only the end that is asked for.',
  ]
    .filter((x) => x !== null)
    .join('\n');
}

interface AnswerLine {
  name: string;
  value: string;
  citations: AiCitation[];
  /** the part of the value the model wrote in its own words, outside the text it attached citations to */
  own: string;
  /** the part of the value the model attached citations to */
  cited: string;
}

const tidy = (s: string) => s.replace(/^[\s*_`]+|[\s*_`]+$/g, '').trim();

/** Split a cited reply into "name: value" lines; each line keeps the citations of the text in it. */
export function answerLines(reply: Pick<AiReply, 'blocks'>): AnswerLine[] {
  const lines: { parts: { text: string; cited: boolean }[]; citations: AiCitation[] }[] = [{ parts: [], citations: [] }];
  for (const b of reply.blocks) {
    const parts = b.text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) lines.push({ parts: [], citations: [] });
      const cur = lines[lines.length - 1];
      cur.parts.push({ text: part, cited: b.citations.length > 0 });
      if (part.trim() || parts.length === 1) for (const c of b.citations) if (!cur.citations.includes(c)) cur.citations.push(c);
    });
  }
  const out: AnswerLine[] = [];
  for (const l of lines) {
    const text = l.parts.map((p) => p.text).join('');
    const i = text.indexOf(':');
    if (i < 0) continue;
    const name = text.slice(0, i).replace(/[*_`#>-]/g, '').trim().toLowerCase();
    if (!name) continue;
    // what follows the colon, split by whether the model attached citations to it
    let own = '';
    let cited = '';
    let at = 0;
    for (const p of l.parts) {
      const piece = p.text.slice(Math.max(0, i + 1 - at));
      at += p.text.length;
      if (p.cited) cited += piece;
      else own += piece;
    }
    out.push({ name, value: tidy(text.slice(i + 1)), citations: l.citations, own: tidy(own), cited: tidy(cited) });
  }
  return out;
}

/**
 * The text of a value line to read the value from. A model sometimes copies the cited passage onto
 * the value line and then names the value ("Price Range Rs. 665 to Rs. 700 per Equity Share → 700"),
 * so a figure it wrote in its own words comes first, then the text it cited, then the whole line.
 */
function valueText(line: AnswerLine): string {
  if (figuresIn(line.own).length) return line.own;
  if (figuresIn(line.cited).length) return line.cited;
  return line.value;
}

/** "665 to Rs. 700": the first figure of the text followed by another, so the text gives a range, not one value. */
export function rangeAt(text: string, first: string): string | null {
  const t = text.normalize('NFKC');
  const at = t.indexOf(first);
  if (at < 0) return null;
  const m = /^\d[\d,]*(?:\.\d+)?\s*%?\s*(?:to|-|–|—|−)\s*(?:₹|Rs\.?|INR)?\s*\d[\d,]*(?:\.\d+)?%?/i.exec(t.slice(at));
  return m ? m[0].trim() : null;
}

export const NOT_FOUND = /^(not\s*found|not\s*stated|not\s*available|n\/?a|none)\b/i;

/** The first figure of an answer as a number; brackets or a minus sign make it negative. */
export function numberIn(text: string): { n: number; raw: string } | null {
  const f = figuresIn(text)[0];
  if (!f) return null;
  const at = text.indexOf(f.raw);
  const negative = /[-−(]\s*[₹$]?\s*$/.test(text.slice(Math.max(0, at - 4), at)) || /^\(.*\)$/.test(text.trim());
  const n = Number(f.canon);
  return Number.isFinite(n) ? { n: negative ? -n : n, raw: f.raw } : null;
}

export interface FindCheck {
  ok: boolean;
  text: string;
  /** set on the check that a value asked for one period is printed for that period */
  kind?: 'period';
}

export interface FindResult extends ReplyMeta {
  fieldId: string;
  /** the three answer lines as written */
  answer: { value: string | null; unit: string | null; where: string | null };
  found: boolean;
  /** the value in the field's unit (money in rupees), ready for a person to record */
  value: FieldValue;
  /** the figure as printed and the scale used (money only) */
  printed: string | null;
  scale: number | null;
  sources: CheckedCitation[];
  checks: FindCheck[];
  /** found, cited, every quote on its page, value in a quote, scale stated on the page */
  verified: boolean;
  /** for a value read from a page image (no citations): the words the model says are printed next to the figure */
  quote?: string | null;
}

const SCALE_WORD: Record<number, RegExp> = { 1e7: /crore/i, 1e6: /million/i, 1e5: /lakh|lac/i, 1e9: /billion/i };
const SCALE_NAME: Record<number, string> = { 1e7: '₹ crore', 1e6: '₹ million', 1e5: '₹ lakh', 1e9: '₹ billion', 1: '₹' };
/** A scale other than rupees printed on a page, as a word (the abbreviations moneyScale reads included). */
const PRINTED_SCALE = /\b(?:crores?|millions?|lakhs?|lacs?|billions?|cr|mn|bn)\b/i;
/** A unit line that names the currency and nothing else: "₹", "INR", "Rs.", "rupees", "Indian Rupees". */
const BARE_CURRENCY = /^\s*(?:₹|rs\.?|inr|(?:indian\s+)?rupees?)\s*\.?\s*$/i;

// A financial statement prints its lines together on one page, under the statement's name. Each
// family is the fields of one statement, in catalogue order (first key to last key), with the names
// the statement goes by.
const STATEMENTS: { from: string; to: string; names: string }[] = [
  { from: 'fin.revenue', to: 'fin.epsDiluted', names: 'statement of profit and loss' },
  { from: 'fin.ppe', to: 'fin.totalEquityAndLiabilities', names: 'statement of assets and liabilities balance sheet' },
  { from: 'fin.cfo', to: 'fin.closingCash', names: 'statement of cash flows' },
];
/** Values printed in tables with others of their kind: statements, key indicators and the basis for the offer price. */
const TABLE_GROUPS = new Set(['financial', 'kpi', 'valuation']);
const FAMILY_WORDS = new Map<string, string>();
/** The fields printed in the same table as a field: the lines of its statement, or the values of its group. */
const FAMILY_KEYS = new Map<string, Set<string>>();
{
  const keys = FIELDS.map((d) => d.key);
  for (const st of STATEMENTS) {
    const members = FIELDS.slice(keys.indexOf(st.from), keys.indexOf(st.to) + 1);
    const words = `${st.names} ${members.map((d) => d.label).join(' ')}`;
    const set = new Set(members.map((d) => d.key));
    for (const d of members) {
      FAMILY_WORDS.set(d.key, words);
      FAMILY_KEYS.set(d.key, set);
    }
  }
  for (const d of FIELDS) {
    if (FAMILY_WORDS.has(d.key) || !TABLE_GROUPS.has(d.group)) continue;
    const members = FIELDS.filter((x) => x.group === d.group);
    FAMILY_WORDS.set(d.key, members.map((x) => x.label).join(' '));
    FAMILY_KEYS.set(d.key, new Set(members.map((x) => x.key)));
  }
}

/** The words of the table a field's value is printed in (its statement, or its group); null for a value that is not in such a table. */
export function familyWords(fieldKey: string): string | null {
  return FAMILY_WORDS.get(fieldKey) ?? null;
}

/**
 * The pages sent to the model for one field. Research on extraction from long financial documents
 * finds that getting the right page in front of the model matters more than anything after it (Han
 * et al. 2026; Kobeissi and Langlais 2026), and one search often misses it: asked for "Total
 * assets for the fiscal year ended March 31, 2026", BM25 prefers the running text that uses those
 * words to the balance sheet, which prints the period as a column date. So up to three searches are
 * made and merged by reciprocal rank fusion:
 *   1. the field's label and meaning with the period in words;
 *   2. the same without the period;
 *   3. for a value printed in a table with others of its kind, the words of that table (the
 *      statement's name and line names), counted twice: the page carrying most of them is the
 *      statement itself.
 * On the ten cases the page that states the value was among the six sent for 701 of 727 gold
 * values (96.4%) when no page was known beforehand, against 646 (88.9%) with the first search
 * alone (docs/EVALUATION.md, section 12).
 *
 * Before the search of the whole case come the pages already known for the field (where it was
 * read for another period, two at most). Where the field has a place of its own (sectionFor: a
 * chapter of the offer document, or a short document such as the anchor filing), the best pages of
 * that place by the same ranking are sent as well, up to half of k more: they are added to what
 * the search picked, never put in its place, so the pages sent with a place are always the pages
 * sent without one and some more.
 */
export function findPages(
  corpus: CaseCorpus,
  f: Pick<FieldRecord, 'fieldKey' | 'label' | 'period'>,
  siblings: Pick<FieldRecord, 'candidates'>[],
  k = 6,
  section: SectionRef | null = null,
): { pages: CorpusPage[]; hits: PageHit[] } {
  // Pages where the same field was read for another period come first: the value for this period is often on the same page.
  const known: CorpusPage[] = [];
  for (const s of siblings)
    for (const c of s.candidates) {
      const p = c.citation.page ? corpus.page(c.citation.docId, c.citation.page) : undefined;
      if (p && !known.includes(p) && known.length < 2) known.push(p);
    }
  const depth = Math.max(80, k * 12);
  const base = corpus.select(rankPages(corpus, f, depth).slice(0, k * 4), k, known);
  if (!section) return base;
  // the best pages of the field's place, on top of what the search picked: nothing the search found is given up for them
  const room = Math.max(1, Math.floor(k / 2));
  const extra: { page: CorpusPage; hit: PageHit }[] = [];
  for (const h of rankPages(corpus, f, depth, inPlace(section))) {
    if (extra.length >= room) break;
    const page = corpus.pages[h.i];
    if (!base.pages.includes(page)) extra.push({ page, hit: { docId: page.docId, page: page.page, score: Math.round(h.score * 1e4) / 1e4 } });
  }
  const n = base.pages.findIndex((p) => !known.includes(p));
  const cut = n < 0 ? base.pages.length : n;
  return {
    pages: [...base.pages.slice(0, cut), ...extra.map((x) => x.page), ...base.pages.slice(cut)],
    hits: [...base.hits.slice(0, cut), ...extra.map((x) => x.hit), ...base.hits.slice(cut)],
  };
}

/** The pages of the case ranked for one field: the searches of findPages, fused. `keep` limits the ranking to some pages. */
export function rankPages(corpus: CaseCorpus, f: Pick<FieldRecord, 'fieldKey' | 'label' | 'period'>, depth = 80, keep?: (p: CorpusPage) => boolean): Hit[] {
  const def = FIELD_MAP[f.fieldKey];
  const own = `${f.label} ${def?.description ?? ''}`;
  const only = keep ? (i: number) => keep(corpus.pages[i]) : undefined;
  const rank = (q: string) => corpus.index.search(expandQuery(q), depth, only);
  const rankings = [rank(`${own} ${periodWords(f.period)}`), rank(own)];
  const weights = [1, 1];
  const family = familyWords(f.fieldKey);
  if (family) {
    rankings.push(rank(family));
    weights.push(2);
  }
  return fuseRanks(rankings, weights);
}

/**
 * A place of the case where a kind of value is printed: a chapter of an offer document (by the
 * document's chapter map), or a whole document that has no chapters (`section` null), such as the
 * anchor allocation filing or an exchange notice.
 */
export interface SectionRef {
  docId: string;
  section: string | null;
}

/** The pages of a place. */
export const inPlace = (s: SectionRef) => (p: CorpusPage): boolean => p.docId === s.docId && (s.section === null || p.section === s.section);

/** The chapter SEBI's format puts a kind of value in, for a field nothing has been read near yet. */
const GROUP_CHAPTER: Partial<Record<FieldRecord['group'], RegExp[]>> = {
  financial: [CH.restated.section],
  kpi: [CH.basisForPrice.section],
  valuation: [CH.basisForPrice.section],
  capital: [CH.capitalStructure.section],
  objects: [CH.objects.section],
};
/** The kind of document a kind of value is filed in, where it is not a chapter of the offer document. */
const GROUP_DOCUMENT: Partial<Record<FieldRecord['group'], SourceDocument['docType']>> = { anchor: 'ANCHOR_ALLOCATION' };
/** Groups whose values are read from one place together, besides the tables of FAMILY_KEYS. */
const PLACE_GROUPS = new Set<FieldRecord['group']>(['anchor', 'issue', 'capital', 'objects', 'rating']);
/** A document with no chapter map counts as one place when it is this short. */
const SHORT_DOCUMENT = 12;

/**
 * The place a field's value is printed in: where the same field was read for another period; else
 * where the other lines of its statement, or the other values of its kind, were read (the place
 * most of them cite); else the chapter the format prescribes for that kind of value in the most
 * authoritative offer document that has it, or the document that kind of value is filed in. Null
 * for a value with no place of its own: it is found by the search alone.
 */
export function sectionFor(corpus: CaseCorpus, f: Pick<FieldRecord, 'id' | 'fieldKey' | 'group'>, fields: Record<string, FieldRecord>): SectionRef | null {
  const chapters = new Set(corpus.pages.filter((p) => p.section).map((p) => `${p.docId}|${p.section}`));
  const pagesOf = new Map<string, number>();
  const mapped = new Set<string>();
  for (const p of corpus.pages) {
    pagesOf.set(p.docId, (pagesOf.get(p.docId) ?? 0) + 1);
    if (p.section) mapped.add(p.docId);
  }
  // a short document without chapters is one place
  const whole = (docId: string) => !mapped.has(docId) && (pagesOf.get(docId) ?? 0) > 0 && (pagesOf.get(docId) ?? 0) <= SHORT_DOCUMENT;
  const mostCited = (list: FieldRecord[], every: boolean): SectionRef | null => {
    const n = new Map<string, { ref: SectionRef; n: number }>();
    for (const x of list)
      for (const c of every ? x.candidates : x.primary ? [x.primary] : []) {
        const docId = c.citation.docId;
        const section = c.citation.section && chapters.has(`${docId}|${c.citation.section}`) ? c.citation.section : null;
        if (!section && !whole(docId)) continue;
        const key = `${docId}|${section ?? ''}`;
        const e = n.get(key) ?? { ref: { docId, section }, n: 0 };
        e.n++;
        n.set(key, e);
      }
    return [...n.values()].sort((x, y) => y.n - x.n)[0]?.ref ?? null;
  };
  const all = Object.values(fields);
  const same = mostCited(all.filter((x) => x.fieldKey === f.fieldKey && x.id !== f.id), true);
  if (same) return same;
  const family = FAMILY_KEYS.get(f.fieldKey);
  const kin = family ? all.filter((x) => x.id !== f.id && family.has(x.fieldKey)) : PLACE_GROUPS.has(f.group) ? all.filter((x) => x.id !== f.id && x.group === f.group) : [];
  const near = mostCited(kin, false);
  if (near) return near;
  const offer = corpus.docs.filter((d) => d.docType === 'RHP' || d.docType === 'DRHP').sort((x, y) => x.hierarchyRank - y.hierarchyRank);
  for (const d of offer)
    for (const re of GROUP_CHAPTER[f.group] ?? []) {
      const p = corpus.pages.find((x) => x.docId === d.docId && !!x.section && re.test(x.section));
      if (p) return { docId: d.docId, section: p.section! };
    }
  const filed = GROUP_DOCUMENT[f.group];
  const doc = filed ? corpus.docs.find((d) => d.docType === filed && whole(d.docId)) : undefined;
  return doc ? { docId: doc.docId, section: null } : null;
}

/** The answer lines for one value, and every passage the answer cites for it. */
interface Answered {
  value?: AnswerLine;
  unit?: AnswerLine;
  where?: AnswerLine;
  citations: AiCitation[];
}

type Checked = Pick<FindResult, 'answer' | 'found' | 'value' | 'printed' | 'scale' | 'sources' | 'checks' | 'verified'>;

/**
 * The checks every answer goes through, asked alone or with others: the answer cites a passage,
 * every quoted passage is on its page, the value is in one of them, a scale is stated on the page,
 * and a value asked for one period is printed for that period.
 */
function checkAnswer(corpus: CaseCorpus, pages: CorpusPage[], f: Pick<FieldRecord, 'unit' | 'period'>, a: Answered): Checked {
  const vLine = a.value;
  const answer = { value: vLine?.value ?? null, unit: a.unit?.value ?? null, where: a.where?.value ?? null };
  if (!vLine || !vLine.value || NOT_FOUND.test(vLine.value)) return { answer, found: false, value: null, printed: null, scale: null, sources: [], checks: [], verified: false };

  const checker = new CitationChecker(pages);
  // The value line is asked to carry the citation of the passage that states the value, but a model
  // sometimes attaches it to the "where" line instead ("where: S7 page 1, the cap price: [passage]").
  // Every passage the answer cites is checked the same way, the value line's first; each must be on
  // its page, and the value must be in one of them.
  const own = vLine.citations.map((c) => checker.check(c));
  let sources = [...own];
  for (const c of a.citations) {
    const s = checker.check(c);
    if (!sources.includes(s)) sources.push(s);
  }
  const quoted = sources.filter((s) => s.found).map((s) => ({ quote: s.quote, page: corpus.page(s.docId, s.page)?.text }));
  const elsewhere = sources.length - own.length;
  const passages = (n: number) => (n === 1 ? 'a passage' : `${n} passages`);
  const checks: FindCheck[] = [];
  checks.push(
    !sources.length
      ? { ok: false, text: 'The answer cites no passage, so the value cannot be traced to a page' }
      : own.length
        ? { ok: true, text: `The value line cites ${passages(own.length)}${elsewhere ? `; the rest of the answer cites ${elsewhere} more` : ''}` }
        : { ok: true, text: `The value line cites no passage; the rest of the answer cites ${passages(elsewhere)}` },
  );
  for (const s of sources) checks.push({ ok: s.found, text: s.found ? `Quoted passage found on ${corpus.key(s.docId)} page ${s.page}` : `Quoted passage not found on ${corpus.key(s.docId)} page ${s.page}` });
  // the passage the value is traced to comes first: the app records its document and page with the value
  const traced = (supports: (s: CheckedCitation) => boolean): CheckedCitation | null => sources.find((s) => s.found && supports(s)) ?? null;
  const tracedTo = (s: CheckedCitation) => (own.includes(s) ? 'the quoted passage' : 'a passage the answer cites outside the value line');
  let first: CheckedCitation | null = null;

  let value: FieldValue = null;
  let printed: string | null = null;
  let scale: number | null = null;
  const v = vLine.value;
  const t = valueText(vLine);
  if (f.unit === 'DATE') {
    const dates = datesIn(t);
    if (dates.length > 1) {
      printed = t;
      checks.push({ ok: false, text: `The value line gives more than one date (${dates.map((d) => d.raw).join(', ')}), not one value` });
    } else {
      const iso = dates[0]?.iso ?? parseDate(t);
      printed = dates[0]?.raw ?? t;
      if (!iso) checks.push({ ok: false, text: `"${v}" is not a date VeriIPO can read` });
      else {
        value = iso;
        first = traced((s) => quoteHasDate(s.quote, iso));
        checks.push(first ? { ok: true, text: `The date ${printed} is in ${tracedTo(first)}` } : { ok: false, text: `The date ${printed} is not in the quoted passage` });
      }
    }
  } else if (f.unit === 'TEXT') {
    value = v;
    printed = v;
    const figs = checkFigures(v, quoted);
    const missing = figs.filter((x) => !x.found).map((x) => x.figure);
    checks.push(missing.length ? { ok: false, text: `Figures not in the quoted passages: ${missing.join(', ')}` } : { ok: true, text: figs.length ? `All ${figs.length} figures in the text are in the quoted passages` : 'The text contains no figures to check' });
  } else {
    const num = numberIn(t);
    const range = num ? rangeAt(t, num.raw) : null;
    if (!num) checks.push({ ok: false, text: `"${v}" contains no figure` });
    else if (range) {
      printed = range;
      checks.push({ ok: false, text: `The value line gives a range (${range}), not one value` });
    } else {
      printed = num.raw;
      first = traced((s) => supportedFigures(s.quote, corpus.page(s.docId, s.page)?.text).has(canonicalFigure(num.raw)));
      checks.push(first ? { ok: true, text: `The figure ${num.raw} is in ${tracedTo(first)}` } : { ok: false, text: `The figure ${num.raw} is not in the quoted passage` });
      // a value asked for one period must be printed for that period: the heading of the figure's column, or the passage, has to name it
      if (first && first.span && f.period) {
        const page = corpus.page(first.docId, first.page);
        const period = page ? checkPeriod(page, first.span, num.raw, f.period) : null;
        if (period) checks.push({ ok: period.ok, text: period.text, kind: 'period' });
      }
      // the scale is read from the pages of the value line's passages and of the passage the figure
      // is in, never from another page the rest of the answer happens to cite
      const scaleFrom = first && !own.includes(first) ? [...own, first] : own.length ? own : sources;
      if (f.unit === 'INR') {
        // the scale is what the unit line says, or a scale word on the value line ("6,143.27 million").
        // A currency alone, on either line ("₹", "INR", "Rs."), is not a scale: it says what the money
        // is, not whether the page prints it in millions, so an answer that gives only that states none
        const bare = !!answer.unit && BARE_CURRENCY.test(answer.unit);
        const inValue = moneyScale(v);
        const stated = (bare ? null : moneyScale(answer.unit)) ?? (inValue === 1 ? null : inValue);
        scale = stated ?? 1;
        const word = SCALE_WORD[scale];
        // an answer that states no scale is read as rupees only where the page prints no other scale:
        // on a page in ₹ million it would be a million times too small
        const printedScale = stated === null ? scaleFrom.map((s) => (s.found ? PRINTED_SCALE.exec(corpus.page(s.docId, s.page)?.text ?? '')?.[0] : undefined)).find((x) => x) : undefined;
        const onPage = !word || scaleFrom.some((s) => s.found && word.test(corpus.page(s.docId, s.page)?.text ?? ''));
        checks.push(
          printedScale
            ? { ok: false, text: `The answer gives no scale${bare ? ` (only the currency, "${answer.unit!.trim()}")` : ''}, but the page prints amounts in "${printedScale}"` }
            : onPage
              ? { ok: true, text: `Scale: ${SCALE_NAME[scale] ?? scale}${word ? ', stated on the page' : ''}` }
              : { ok: false, text: `The answer gives the scale as ${SCALE_NAME[scale] ?? scale}, but the page does not mention it` },
        );
        value = Math.round(num.n * scale * 100) / 100;
      } else if (f.unit === 'SHARES' || f.unit === 'COUNT') {
        // a count printed in lakhs or crores ("27.50 lakh Equity Shares"): the scale is what the unit
        // line or the value line says, and the page must print it, as for an amount
        const stated = [answer.unit, v].map((x) => moneyScale(x)).find((x): x is number => x !== null && x > 1) ?? null;
        if (stated !== null) {
          scale = stated;
          const word = SCALE_WORD[stated];
          const onPage = !!word && scaleFrom.some((s) => s.found && word.test(corpus.page(s.docId, s.page)?.text ?? ''));
          const name = SCALE_NAME[stated]?.replace('₹ ', '') ?? String(stated);
          checks.push(onPage ? { ok: true, text: `Scale: ${name}, stated on the page` } : { ok: false, text: `The answer gives the count in ${name}, but the page does not mention it` });
        }
        value = Math.round(num.n * (stated ?? 1));
      } else value = num.n;
    }
  }
  if (first && sources[0] !== first) sources = [first, ...sources.filter((s) => s !== first)].map((s, i) => ({ ...s, n: i + 1 }));
  const verified = sources.length > 0 && checks.every((c) => c.ok) && value !== null;
  return { answer, found: true, value, printed, scale, sources, checks, verified };
}

export interface FindOptions {
  signal?: AbortSignal;
  k?: number;
  /** the field's chapter, whose best pages are sent ahead of the search (sectionFor) */
  section?: SectionRef | null;
}

export async function findFieldValue(corpus: CaseCorpus, f: FieldRecord, siblings: FieldRecord[], call: AiCall, opts: FindOptions = {}): Promise<FindResult> {
  const { pages, hits } = findPages(corpus, f, siblings, opts.k ?? 6, opts.section ?? null);
  if (!pages.length) throw new Error('No public page matches this field. Enter the value by hand with its source.');
  return (await findValues(corpus, pages, hits, [f], call, opts))[0];
}

export const FIND_MANY_SYSTEM = `${READER}

You look for several values in the same pages and answer each one on its own, in a fixed numbered form. Never calculate a value from other figures, and never take a figure for another period, entity or class of shares: if the pages do not state a value asked for, its answer is NOT FOUND. That one value is on the pages says nothing about the next.`;

/** One value of a list of values to find, as the question words it. */
export function findItem(f: Pick<FieldRecord, 'label' | 'period' | 'unit' | 'fieldKey'>): string {
  const def = FIELD_MAP[f.fieldKey];
  return `${f.label}${f.period ? `, for ${periodWords(f.period)}` : ''}.${def?.description ? ` What it means: ${def.description}` : ''} Expected kind of value: ${UNIT_HINT[f.unit]}.`;
}

export function findManyPrompt(fields: Pick<FieldRecord, 'label' | 'period' | 'unit' | 'fieldKey'>[]): string {
  return [
    `Find each of these ${fields.length} values in the attached pages.`,
    '',
    ...fields.map((f, i) => `${i + 1}. ${findItem(f)}`),
    '',
    'Answer every number of the list with exactly these three lines, in the order of the list, and write nothing else:',
    'N. value: the value exactly as printed, or NOT FOUND',
    'N. unit: the unit or scale as printed (for example ₹ million, ₹ crore, %, ₹ per share, equity shares), or none',
    'N. where: the source key and page, and in a few words what the figure refers to',
    '',
    'N is the number of the value in the list, so the first three lines begin "1. value:", "1. unit:" and "1. where:". After "value:" write only the value as printed ("1. value: <the figure as printed>"), with the citation of the passage that states it. Do not copy the passage onto the value line, and do not explain there. If the page prints a range, give only the end that is asked for.',
  ].join('\n');
}

const NUMBERED = /^(\d{1,2})\s*[.):]?\s*(value|unit|where)\b/;
const UNNUMBERED = /^(value|unit|where)\b/;

/**
 * Look for several values in the same pages with one request. One value is asked in the one-value
 * form (FIND_SYSTEM); several are asked as a numbered list, and each answer is taken by its number
 * (a line written without its number going with the numbered answer above it), or by its place
 * when the reply leaves the numbers out and gives three lines for every value.
 * A value the reply says nothing readable about comes back as not found. Every answer goes through
 * checkAnswer, with only the passages cited on its own lines.
 */
/** The task, system prompt and question of a request for these values (findValues). */
export function findShape(fields: Pick<FieldRecord, 'id' | 'fieldKey' | 'label' | 'period' | 'unit'>[]): { task: 'find' | 'find-many'; system: string; prompt: string } {
  const one = fields.length === 1;
  return { task: one ? 'find' : 'find-many', system: one ? FIND_SYSTEM : FIND_MANY_SYSTEM, prompt: one ? findPrompt(fields[0]) : findManyPrompt(fields) };
}

/** The characters of page text a request for these values may send (its task's limit, less its prompts). */
export function findRoom(fields: Pick<FieldRecord, 'id' | 'fieldKey' | 'label' | 'period' | 'unit'>[]): number {
  const { task, system, prompt } = findShape(fields);
  return SITE_TASKS[task].inputChars - system.length - prompt.length;
}

export async function findValues(corpus: CaseCorpus, ranked: CorpusPage[], rankedHits: PageHit[], fields: Pick<FieldRecord, 'id' | 'fieldKey' | 'label' | 'period' | 'unit'>[], call: AiCall, opts: { signal?: AbortSignal } = {}): Promise<FindResult[]> {
  const one = fields.length === 1;
  const { task, system, prompt } = findShape(fields);
  // the runner of gap filling and second readings fits its requests before it sends them
  // (fitRequest), so that what it records is what was sent; this keeps any other caller within the limit too
  const { pages, hits } = corpus.fit({ pages: ranked, hits: rankedHits }, findRoom(fields));
  const reply = await call({ task, system, content: [...corpus.documents(pages), { type: 'text', text: prompt }], signal: opts.signal });
  const lines = answerLines(reply);
  const base = meta(reply, hits);
  const answered: Answered[] = fields.map(() => ({ citations: [] }));
  const put = (a: Answered, part: 'value' | 'unit' | 'where', l: AnswerLine) => {
    if (!a[part]) a[part] = l;
    for (const c of l.citations) if (!a.citations.includes(c)) a.citations.push(c);
  };
  if (one) {
    const line = (n: string) => lines.find((l) => l.name === n || l.name.startsWith(n));
    answered[0] = { value: line('value'), unit: line('unit'), where: line('where'), citations: reply.blocks.flatMap((b) => b.citations).filter((c, i, all) => all.indexOf(c) === i) };
  } else {
    let numbered = 0;
    // the answer of the last numbered line: a line written without its number ("1. value: ..." and
    // then "   unit: ₹ million") belongs to the answer above it; dropped, it would lose the scale
    let last: Answered | undefined;
    for (const l of lines) {
      const m = NUMBERED.exec(l.name);
      if (m) {
        last = answered[+m[1] - 1];
        if (!last) continue;
        numbered++;
        put(last, m[2] as 'value' | 'unit' | 'where', l);
        continue;
      }
      const u = UNNUMBERED.exec(l.name);
      if (u && last) put(last, u[1] as 'value' | 'unit' | 'where', l);
    }
    if (!numbered) {
      // the numbers left out: three lines for every value, in the order of the list
      const plain = lines.filter((l) => /^(value|unit|where)\b/.test(l.name));
      const values = plain.filter((l) => l.name.startsWith('value'));
      if (values.length === fields.length) {
        let at = -1;
        for (const l of plain) {
          if (l.name.startsWith('value')) at++;
          if (at >= 0) put(answered[at], l.name.startsWith('value') ? 'value' : l.name.startsWith('unit') ? 'unit' : 'where', l);
        }
      }
    }
  }
  return fields.map((f, i) => ({ ...base, fieldId: f.id, ...checkAnswer(corpus, pages, f, answered[i]) }));
}

// ---------------------------------------------------------------------------------------------
// Draft a section's narrative from its facts
// ---------------------------------------------------------------------------------------------

/** Sections whose narrative is never drafted by a model: the analyst's own view and the bank's internal checks. */
export const NO_AI_DRAFT = new Set(['recommendation', 'policy', 'exceptions', 'sources', 'summary']);

/** Highest confidentiality of anything a note section shows: its facts, calculations, narrative and table rows. */
export function sectionLevel(s: NoteSection, idx: AccessIndex): Confidentiality {
  const level = (it: { refs?: string[]; citations?: Citation[]; label?: string }) => maxLevel(idx.refs(it.refs ?? [], it.citations ?? []), it.label === 'policy-check' ? 'CONFIDENTIAL' : 'PUBLIC');
  let lvl: Confidentiality = 'PUBLIC';
  for (const it of [...s.verifiedFacts, ...s.calculatedFacts, ...s.narrative]) lvl = maxLevel(lvl, level(it));
  for (const t of s.tables) for (const r of t.rows) lvl = maxLevel(lvl, level(r));
  return lvl;
}

/** A model may draft a section's narrative only when everything the section shows is public. */
export function draftAllowed(s: NoteSection, idx: AccessIndex): boolean {
  return !NO_AI_DRAFT.has(s.id) && sectionLevel(s, idx) === 'PUBLIC';
}

/** Narrative a person wrote or saved (as opposed to the template draft): never sent to a model. */
const personal = (i: { label: string; status?: string }) => i.label === 'analyst-input' || /^(edited by|written by|drafted with)/.test(i.status ?? '');

export interface DraftInput {
  title: string;
  facts: string[];
  calculations: string[];
  tables: string[];
  missing: string[];
  /** the template draft, when no person has replaced it */
  current: string;
}

export function draftInput(s: NoteSection): DraftInput {
  const line = (it: { text: string; parts?: { name: string; value: string; formula?: string } }) => (it.parts ? `${it.parts.name}: ${it.parts.value}${it.parts.formula ? ` (${it.parts.formula})` : ''}` : it.text);
  const narrative = s.narrative.filter((i) => i.label !== 'policy-check');
  // nothing a person entered goes to a model: a value they corrected or entered, a record that a
  // value is not disclosed (with the pages they checked), a table they changed
  const fromDocuments = (i: { label?: string; fromPerson?: boolean }) => i.label !== 'analyst-input' && !i.fromPerson;
  return {
    title: s.title,
    facts: s.verifiedFacts.filter(fromDocuments).map(line),
    calculations: s.calculatedFacts.filter((i) => i.label !== 'policy-check' && fromDocuments(i)).map(line),
    tables: s.tables
      .map((t) => ({ t, rows: t.rows.filter(fromDocuments) }))
      .filter(({ rows }) => rows.length)
      .map(({ t, rows }) => [`${t.title}: ${t.columns.join(' | ')}`, ...rows.slice(0, 20).map((r) => r.cells.join(' | '))].join('\n')),
    missing: s.missing,
    // the template draft, without its sentences that show a value a person entered or corrected
    current: narrative.some(personal) ? '' : narrative.filter((i) => !i.fromPerson).map((i) => i.text).join('\n\n'),
  };
}

/** Everything a drafted figure may come from. */
export function draftSupport(input: DraftInput): string[] {
  return [input.title, ...input.facts, ...input.calculations, ...input.tables, ...input.missing, input.current];
}

export const DRAFT_SYSTEM = `You draft one section of an Investment Committee note for an analyst on the debt capital markets desk of an Indian bank. You are given the section's verified facts and the system's calculations.

Write the narrative for the section as one to three short paragraphs of plain prose for a committee reader. Use only the facts and calculations given. Copy each figure exactly as written there, with its unit and period, and do not calculate, convert or round anything. If a figure that matters is listed as missing, say that it is not available. Do not say or suggest whether the bank should invest. No headings, bullet points or markdown.`;

export function draftPrompt(input: DraftInput): string {
  const list = (title: string, xs: string[]) => (xs.length ? `${title}:\n${xs.map((x) => `- ${x}`).join('\n')}` : null);
  return [
    `Section: ${input.title}`,
    list('Verified facts', input.facts),
    list('System calculations', input.calculations),
    input.tables.length ? `Tables:\n${input.tables.join('\n\n')}` : null,
    list('Missing or open items', input.missing),
    input.current ? `The current template draft, for reference:\n${input.current}` : null,
    'Write the narrative for this section.',
  ]
    .filter((x) => x !== null)
    .join('\n\n');
}

export interface DraftResult extends Omit<ReplyMeta, 'pages'> {
  text: string;
  figures: FigureCheck[];
  /** every figure in the draft is one of the section's facts or calculations */
  verified: boolean;
}

export async function draftNarrative(input: DraftInput, call: AiCall, opts: { onText?: (d: string) => void; signal?: AbortSignal } = {}): Promise<DraftResult> {
  const reply = await call({ task: 'draft', system: DRAFT_SYSTEM, content: [{ type: 'text', text: draftPrompt(input) }], onText: opts.onText, signal: opts.signal });
  const text = reply.text
    .replace(/^#+\s.*$/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const figures = checkFigures(text, draftSupport(input));
  return {
    at: new Date().toISOString(),
    model: reply.model,
    fallback: reply.fallback,
    usage: reply.usage,
    text,
    figures,
    verified: text.length > 0 && figures.every((f) => f.found),
  };
}
