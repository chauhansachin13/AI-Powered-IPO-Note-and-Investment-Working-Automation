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
import { type CorpusPage, spanBox } from './corpus';
import { type Hit, PageIndex, fuseRanks } from './search';
import type { AiCall, AiCitation, AiContent, AiReply } from './claude';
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
  /** What the model is told about the document a page comes from, besides the page text. */
  private about(p: CorpusPage): { title: string; context?: string } {
    const d = this.doc(p.docId);
    const title = `${this.key(p.docId)} ${(d?.title ?? p.docId).slice(0, 80)}, page ${p.page}`;
    const context = d ? `${DOC_TYPE_LABELS[d.docType]}, version ${d.versionLabel}${d.versionDate ? ` dated ${d.versionDate}` : ''}; rank ${d.hierarchyRank} in the source hierarchy (1 is the most authoritative)` : undefined;
    return context ? { title, context } : { title };
  }
  /** The documents the model reads: one plain-text document per page, with citations on. */
  documents(pages: CorpusPage[]): AiContent[] {
    return pages.map((p) => ({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: p.text }, ...this.about(p), citations: { enabled: true } }));
  }
  /** The title and context lines sent with these pages: an answer may give a document's date or rank from them. */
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

const meta = (reply: AiReply, hits: PageHit[]): ReplyMeta => ({ at: new Date().toISOString(), model: reply.model, fallback: reply.fallback, usage: reply.usage, pages: hits });

const READER =
  'You help an analyst on the debt capital markets desk of an Indian bank read the public offer documents of an IPO: the red herring prospectus, exchange notices, the anchor allocation filing and newspaper advertisements. The relevant pages are attached as documents; each title names the source key, the document and the page.';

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
  const { pages, hits } = corpus.search(q, opts.k ?? 10);
  if (!pages.length) throw new Error('No page of the public documents shares words with the question. Try other words, for example the terms the prospectus uses.');
  const reply = await call({ system: ASK_SYSTEM, content: [...corpus.documents(pages), { type: 'text', text: q }], onText: opts.onText, signal: opts.signal });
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
    'After "value:" write only the value as printed (for example "value: 700" or "value: 3,626.48"), with the citation of the passage that states it. Do not copy the passage onto the value line, and do not explain there. If the page prints a range, give only the end that is asked for.',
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
function rangeAt(text: string, first: string): string | null {
  const t = text.normalize('NFKC');
  const at = t.indexOf(first);
  if (at < 0) return null;
  const m = /^\d[\d,]*(?:\.\d+)?\s*%?\s*(?:to|-|–|—|−)\s*(?:₹|Rs\.?|INR)?\s*\d[\d,]*(?:\.\d+)?%?/i.exec(t.slice(at));
  return m ? m[0].trim() : null;
}

const NOT_FOUND = /^(not\s*found|not\s*stated|not\s*available|n\/?a|none)\b/i;

/** The first figure of an answer as a number; brackets or a minus sign make it negative. */
function numberIn(text: string): { n: number; raw: string } | null {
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
}

const SCALE_WORD: Record<number, RegExp> = { 1e7: /crore/i, 1e6: /million/i, 1e5: /lakh|lac/i, 1e9: /billion/i };
const SCALE_NAME: Record<number, string> = { 1e7: '₹ crore', 1e6: '₹ million', 1e5: '₹ lakh', 1e9: '₹ billion', 1: '₹' };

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
{
  const keys = FIELDS.map((d) => d.key);
  for (const st of STATEMENTS) {
    const members = FIELDS.slice(keys.indexOf(st.from), keys.indexOf(st.to) + 1);
    const words = `${st.names} ${members.map((d) => d.label).join(' ')}`;
    for (const d of members) FAMILY_WORDS.set(d.key, words);
  }
  for (const d of FIELDS) {
    if (FAMILY_WORDS.has(d.key) || !TABLE_GROUPS.has(d.group)) continue;
    FAMILY_WORDS.set(d.key, FIELDS.filter((x) => x.group === d.group).map((x) => x.label).join(' '));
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
 */
export function findPages(corpus: CaseCorpus, f: Pick<FieldRecord, 'fieldKey' | 'label' | 'period'>, siblings: Pick<FieldRecord, 'candidates'>[], k = 6): { pages: CorpusPage[]; hits: PageHit[] } {
  const def = FIELD_MAP[f.fieldKey];
  // Pages where the same field was read for another period come first: the value for this period is often on the same page.
  const known: CorpusPage[] = [];
  for (const s of siblings)
    for (const c of s.candidates) {
      const p = c.citation.page ? corpus.page(c.citation.docId, c.citation.page) : undefined;
      if (p && !known.includes(p) && known.length < 2) known.push(p);
    }
  const own = `${f.label} ${def?.description ?? ''}`;
  const depth = Math.max(80, k * 12);
  const rank = (q: string) => corpus.index.search(expandQuery(q), depth);
  const rankings = [rank(`${own} ${periodWords(f.period)}`), rank(own)];
  const weights = [1, 1];
  const family = familyWords(f.fieldKey);
  if (family) {
    rankings.push(rank(family));
    weights.push(2);
  }
  return corpus.select(fuseRanks(rankings, weights).slice(0, k * 4), k, known);
}

export async function findFieldValue(corpus: CaseCorpus, f: FieldRecord, siblings: FieldRecord[], call: AiCall, opts: { signal?: AbortSignal; k?: number } = {}): Promise<FindResult> {
  const { pages, hits } = findPages(corpus, f, siblings, opts.k ?? 6);
  if (!pages.length) throw new Error('No public page matches this field. Enter the value by hand with its source.');
  const reply = await call({ system: FIND_SYSTEM, content: [...corpus.documents(pages), { type: 'text', text: findPrompt(f) }], signal: opts.signal });
  const lines = answerLines(reply);
  const line = (n: string) => lines.find((l) => l.name === n || l.name.startsWith(n));
  const vLine = line('value');
  const answer = { value: vLine?.value ?? null, unit: line('unit')?.value ?? null, where: line('where')?.value ?? null };
  const base = { ...meta(reply, hits), fieldId: f.id, answer };
  if (!vLine || !vLine.value || NOT_FOUND.test(vLine.value)) return { ...base, found: false, value: null, printed: null, scale: null, sources: [], checks: [], verified: false };

  const checker = new CitationChecker(pages);
  // The value line is asked to carry the citation of the passage that states the value, but a model
  // sometimes attaches it to the "where" line instead ("where: S7 page 1, the cap price: [passage]").
  // Every passage the answer cites is checked the same way, the value line's first; each must be on
  // its page, and the value must be in one of them.
  const own = vLine.citations.map((c) => checker.check(c));
  let sources = [...own];
  for (const b of reply.blocks)
    for (const c of b.citations) {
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
      if (f.unit === 'INR') {
        scale = moneyScale(answer.unit) ?? moneyScale(v) ?? 1;
        const word = SCALE_WORD[scale];
        // the scale is read from the pages of the value line's passages and of the passage the figure
        // is in, never from another page the rest of the answer happens to cite
        const scaleFrom = first && !own.includes(first) ? [...own, first] : own.length ? own : sources;
        const onPage = !word || scaleFrom.some((s) => s.found && word.test(corpus.page(s.docId, s.page)?.text ?? ''));
        checks.push(onPage ? { ok: true, text: `Scale: ${SCALE_NAME[scale] ?? scale}${word ? ', stated on the page' : ''}` } : { ok: false, text: `The answer gives the scale as ${SCALE_NAME[scale] ?? scale}, but the page does not mention it` });
        value = Math.round(num.n * scale * 100) / 100;
      } else if (f.unit === 'SHARES' || f.unit === 'COUNT') value = Math.round(num.n);
      else value = num.n;
    }
  }
  if (first && sources[0] !== first) sources = [first, ...sources.filter((s) => s !== first)].map((s, i) => ({ ...s, n: i + 1 }));
  const verified = sources.length > 0 && checks.every((c) => c.ok) && value !== null;
  return { ...base, found: true, value, printed, scale, sources, checks, verified };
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
  return {
    title: s.title,
    facts: s.verifiedFacts.map(line),
    calculations: s.calculatedFacts.filter((i) => i.label !== 'policy-check').map(line),
    tables: s.tables.map((t) => [`${t.title}: ${t.columns.join(' | ')}`, ...t.rows.slice(0, 20).map((r) => r.cells.join(' | '))].join('\n')),
    missing: s.missing,
    current: narrative.some(personal) ? '' : narrative.map((i) => i.text).join('\n\n'),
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
  const reply = await call({ system: DRAFT_SYSTEM, content: [{ type: 'text', text: draftPrompt(input) }], onText: opts.onText, signal: opts.signal });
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
