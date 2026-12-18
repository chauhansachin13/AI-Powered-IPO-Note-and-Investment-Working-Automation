// "npm run holdout -- --ai": the values the engine left empty are looked for in the public pages
// by a language model, the way "Fill gaps with AI" does it in the application (engine/ai/fill.ts),
// and the case is scored a second time with every reading that passed the checks accepted.
//
//   --ai                         the stand-in reader, over the stand-in Messages API: no key, no cost
//   --ai --live                  the real model. Every case is planned first, and the plan of each
//                                case and of the whole run, with its estimated cost, is printed
//                                before anything is sent. Requests are sent only when
//                                ANTHROPIC_API_KEY is set, the model has a list price, and the
//                                estimate of the whole run is under the limit (--ai-limit <US$>,
//                                default 15). A case whose plan is over what is left of the limit
//                                is marked not sent, and so is every case after it, or after a case
//                                that stopped at the cost limit; the report is still printed, with
//                                the spend so far.
//   --ai --dry-run               the plan and the estimate only; nothing is sent
//   --ai-reader wrong-column     a stand-in that answers every value of a period with the figure of
//                                the next column of the same row: a test of the checks, not a reader
//   --ai-reader wrong-row        a stand-in that answers every value with no period with the nearest
//                                other figure of the same kind printed within three lines: a test of
//                                the checks and of the strict comparison of the second reading
//   --ai-reader misread          as the key stand-in on text pages; on a page image, every figure
//                                read has its last digit changed: a test of the arithmetic gate
//   --ai-task gaps|second|both   which AI step to run (default both): filling the gaps (WP3), the
//                                second reading of single-source critical values (WP4,
//                                holdoutSecond.ts), or both, within one limit
//   --second-set full|narrow     the values read again (default full; narrow leaves out the values
//                                confirmed within the issuer's own documents)
//   --ai-parallel <n>            requests in flight at one time (default 4)
//
// The stand-in reader is not a model. It knows the answer key: asked for a value, it answers with
// the figure printed on the page the answer key names, when that page is among the pages sent,
// citing the line the figure stands on; otherwise it answers NOT FOUND, even when another page
// that was sent prints the same figure. So its numbers are a lower bound of what a reader that
// reads every sent page right could add with these pages and checks. A real model may find values
// on other pages, and may be wrong; that is measured only by --live, and is reported apart.

import { performance } from 'node:perf_hooks';
import { type CaseResult, runCase } from '../engine/pipeline';
import { DEMO_USERS, makeEvent } from '../engine/review/events';
import { AI_DEFAULTS, type AiCall, type AiEffort, callClaude, modelName } from '../engine/ai/claude';
import { buildCorpus, buildPagesFile, type CorpusPage } from '../engine/ai/corpus';
import { PRICES, type FillRun, type GapRequest, acceptanceEvents, costUsd, estimateTokens, gapFields, hasCheckedReading, planRequests, planRetry, readingsEvent } from '../engine/ai/fill';
import { fillWithTable, planAnchorTable } from '../engine/ai/anchorTable';
import { CaseCorpus, findItem, findPrompt } from '../engine/ai/tasks';
import { datesIn } from '../engine/ai/text';
import { citeLabel, sourceKeys } from '../engine/output/noteModel';
import type { FieldRecord, ReviewEvent } from '../engine/types';
import type { SecondSet } from '../engine/ai/second';
import type { BuiltCase } from './buildCase';
import { type MockBlock, type MockCitation, type MockHandler, type MockRequest, requestDocuments, requestPrompt, startMockApi } from './standInApi';

export interface GoldField {
  id: string;
  value: number | string | string[];
  file: string;
  page?: number;
  evidence: string;
  accept?: (number | string)[];
  image?: boolean;
  derived?: string;
}

export type Outcome = 'correct' | 'wrong' | 'wrong-flagged' | 'conflict' | 'missing';
export type StandIn = 'key' | 'wrong-column' | 'wrong-row' | 'misread';
export type AiTask = 'gaps' | 'second' | 'both';

export interface AiOptions {
  live: boolean;
  dry: boolean;
  reader: StandIn;
  /** which AI step runs: gap filling, the second reading, or both (one limit for the run) */
  task: AiTask;
  /** the values the second reading reads again */
  secondSet: SecondSet;
  parallel: number;
  /** US$ the whole run may spend (live), and what is left of it: each live case takes off what it spent */
  limitUsd: number;
  leftUsd: number;
  model: string;
  effort: AiEffort;
  baseUrl: string;
  /** the key of a live run (ANTHROPIC_API_KEY); never printed */
  apiKey: string;
  /** set once a live case was not sent, or stopped at the cost limit or on an error: no case after it is sent */
  halted: string | null;
}

/** The limit of a live run when --ai-limit is not given (US$), as in docs/ACCURACY_PROGRESS.md. */
export const DEFAULT_LIMIT_USD = 15;

/** Why a gap with an answer key was given no value. */
export type Unanswered = 'page-not-sent' | 'not-printed' | 'no-period' | 'one-figure' | 'missed';

export interface AiScore {
  name: string;
  /** the outcome of every gold value with the checked readings accepted */
  counts: Record<Outcome, number>;
  reliableOk: number;
  gaps: number;
  gapsWithKey: number;
  checked: number;
  failedCheck: number;
  notFound: number;
  notAsked: number;
  /** readings whose request failed (an error of the model service), and the first error */
  errors: number;
  firstError: string | null;
  /** note sections populated (percent of the applicable ones) by the engine alone, and with the checked readings accepted */
  sectionsBefore: number;
  sectionsAfter: number;
  /** accepted readings against the answer key */
  acceptedRight: number;
  acceptedWrong: number;
  acceptedNoKey: number;
  /** correct answers of the stand-in that a check turned away, by the check */
  rejectedRight: { period: number; other: number };
  /** gaps with an answer key whose page was among the pages sent, and of those the ones whose page does not print the value */
  pageSent: number;
  keyPageSilent: number;
  /** gaps with an answer key that were not found or not answered, by why */
  unanswered: Record<Unanswered, number>;
  /** of the ones whose answer-key page was not sent, those whose value is printed on another page that was sent */
  printedElsewhere: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  estimateUsd: number | null;
  seconds: number;
  sent: boolean;
  /** why the case is scored by the engine alone in a run that sends requests (not sent, or an error), or null */
  skipped: string | null;
  lines: string[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const FIGURE = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const SCALES: [number, string][] = [
  [1e6, '₹ million'],
  [1e7, '₹ crore'],
  [1e5, '₹ lakh'],
  [1, '₹'],
];

export interface Printed {
  /** index of the document of the request, and the line's place in its text */
  doc: number;
  lineStart: number;
  line: string;
  /** the figure (or date, or words) as printed, and where it starts in the line */
  raw: string;
  at: number;
  unit: string;
  negative: boolean;
}

/** Where the page prints the gold value: the line that the evidence of the answer key matches best. */
export function printedOn(text: string, doc: number, f: FieldRecord, g: GoldField, matches: (id: string, v: unknown, g: GoldField) => boolean): Printed | null {
  const found: Printed[] = [];
  let lineStart = 0;
  for (const line of text.split('\n')) {
    if (typeof g.value === 'number') {
      for (const m of line.matchAll(FIGURE)) {
        const n = Number(m[0].replace(/,/g, ''));
        for (const [scale, unit] of f.unit === 'INR' ? SCALES : ([[1, f.unit === 'PCT' ? '%' : 'none']] as [number, string][])) {
          const v = f.unit === 'INR' ? Math.round(n * scale * 100) / 100 : n;
          const sign = matches(g.id, v, g) ? 1 : matches(g.id, -v, g) ? -1 : 0;
          if (!sign) continue;
          found.push({ doc, lineStart, line, raw: m[0], at: m.index ?? 0, unit, negative: sign < 0 });
          break;
        }
      }
    } else if (typeof g.value === 'string' && f.unit === 'DATE') {
      const d = datesIn(line).find((x) => x.iso === g.value);
      if (d) found.push({ doc, lineStart, line, raw: d.raw, at: Math.max(0, line.indexOf(d.raw)), unit: 'none', negative: false });
    } else if (typeof g.value === 'string') {
      const at = line.toLowerCase().indexOf(g.value.toLowerCase());
      if (at >= 0) found.push({ doc, lineStart, line, raw: line.slice(at, at + g.value.length), at, unit: 'none', negative: false });
    }
    lineStart += line.length + 1;
  }
  if (!found.length) return null;
  const ev = norm(g.evidence);
  const words = new Set(ev.split(/[^a-z0-9.]+/).filter((w) => w.length > 2));
  const score = (p: Printed) => {
    const l = norm(p.line);
    if (l && (ev.includes(l) || l.includes(ev))) return 1e6;
    return l.split(/[^a-z0-9.]+/).filter((w) => words.has(w)).length;
  };
  return found.reduce((best, p) => (score(p) > score(best) ? p : best), found[0]);
}

/**
 * The nearest figure of the same row, after it or else before it, whose amount differs from the one
 * asked for: a value for another period. The amounts are compared, not the text, so that a note
 * number printed before the row's figures ("8.1" beside "8.10") is never given back as a wrong answer.
 */
function nextColumn(p: Printed): { raw: string; at: number } | null {
  const amount = (raw: string) => Number(raw.replace(/,/g, ''));
  const figs = [...p.line.matchAll(FIGURE)].map((m) => ({ raw: m[0], at: m.index ?? 0 }));
  const k = figs.findIndex((x) => x.at === p.at);
  const differs = (x: { raw: string }) => amount(x.raw) !== amount(p.raw);
  return figs.slice(k + 1).find(differs) ?? figs.slice(0, Math.max(k, 0)).reverse().find(differs) ?? null;
}

/**
 * The nearest other figure of the same kind (with decimals or without) printed within three lines
 * of the one asked for, whose amount differs from it: a figure of another row, as a reader that
 * took the wrong line would give. The same line counts first, then the nearer lines.
 */
export function otherRow(text: string, p: Printed): Printed | null {
  const amount = (raw: string) => Number(raw.replace(/,/g, ''));
  const decimals = (raw: string) => /\.\d/.test(raw);
  const lines = text.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  const i = starts.indexOf(p.lineStart);
  if (i < 0) return null;
  let best: { p: Printed; d: number } | null = null;
  for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 3); k++)
    for (const m of lines[k].matchAll(FIGURE)) {
      const x = m.index ?? 0;
      if ((k === i && x === p.at) || decimals(m[0]) !== decimals(p.raw) || amount(m[0]) === amount(p.raw)) continue;
      const d = Math.abs(k - i) * 1e4 + Math.abs(x - p.at);
      if (!best || d < best.d) best = { p: { doc: p.doc, lineStart: starts[k], line: lines[k], raw: m[0], at: x, unit: p.unit, negative: false }, d };
    }
  return best?.p ?? null;
}

/** The last digit of a figure as printed changed (+1, 9 to 0): a misread low digit. */
export function misread(raw: string): string | null {
  const i = raw.search(/\d(?=\D*$)/);
  return i < 0 ? null : raw.slice(0, i) + String((Number(raw[i]) + 1) % 10) + raw.slice(i + 1);
}

/**
 * The stand-in reader as a handler of the stand-in API. It finds the values asked for in the
 * request's own words (the one-value form, or the numbered list) and answers each from the page
 * the answer key names, when that page is one of the documents of the request.
 */
export function standInReader(
  mode: StandIn,
  gaps: FieldRecord[],
  gold: Map<string, GoldField>,
  fileOfKey: Map<string, string>,
  matches: (id: string, v: unknown, g: GoldField) => boolean,
): MockHandler {
  const byPrompt = new Map(gaps.map((f) => [findPrompt(f), f]));
  const byItem = new Map(gaps.map((f) => [findItem(f), f]));
  return (req: MockRequest) => {
    const prompt = requestPrompt(req);
    const one = byPrompt.get(prompt);
    const asked: (FieldRecord | undefined)[] = one ? [one] : [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => byItem.get(m[2]));
    const docs = requestDocuments(req).map((d) => {
      const m = /^(S\d+) [\s\S]*, page (\d+)$/.exec(d.title);
      return { text: d.text, file: m ? fileOfKey.get(m[1]) : undefined, page: m ? Number(m[2]) : -1, key: m?.[1] ?? '' };
    });
    const blocks: MockBlock[] = [];
    asked.forEach((f, i) => {
      const n = one ? '' : `${i + 1}. `;
      const g = f ? gold.get(f.id) : undefined;
      const di = g ? docs.findIndex((d) => d.file === g.file && (g.page === undefined || d.page === g.page)) : -1;
      let p = f && g && di >= 0 ? printedOn(docs[di].text, di, f, g, matches) : null;
      let raw = p?.raw ?? '';
      if (p && mode === 'wrong-column') {
        const other = f!.period && typeof g!.value === 'number' ? nextColumn(p) : null;
        if (other) raw = other.raw;
        else p = null;
      } else if (p && mode === 'wrong-row') {
        // a figure of another row, cited on the line it is printed on
        p = !f!.period && typeof g!.value === 'number' ? otherRow(docs[di].text, p) : null;
        raw = p?.raw ?? '';
      }
      if (!p) {
        blocks.push({ text: `${n}value: NOT FOUND\n${n}unit: none\n${n}where: not stated on the attached pages\n` });
        return;
      }
      const citation: MockCitation = { document_index: p.doc, cited_text: p.line, start_char_index: p.lineStart, end_char_index: p.lineStart + p.line.length };
      blocks.push({ text: `${n}value: ` }, { text: p.negative ? `(${raw})` : raw, citations: [citation] }, { text: `\n${n}unit: ${p.unit}\n${n}where: ${docs[p.doc].key} page ${docs[p.doc].page}\n` });
    });
    return { kind: 'reply', blocks, inputTokens: Math.ceil(docs.reduce((a, d) => a + d.text.length, 0) / 3) };
  };
}

const usd = (x: number | null) => (x === null ? 'not known' : `US$${x.toFixed(2)}`);
const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The estimate of a plan: its first requests, and on top of them the retry of every field (every value asked twice). */
export function estimate(corpus: CaseCorpus, r: CaseResult, gaps: FieldRecord[], price: [number, number] | null): { first: GapRequest[]; firstUsd: number | null; mostUsd: number | null } {
  // the page images of a scanned anchor letter, sent when the search leaves its count unread (live runs only)
  const table = planAnchorTable(corpus, r.fields, gaps)?.requests ?? [];
  const text = planRequests(corpus, gaps, r.fields).requests;
  const first = [...text, ...table];
  const sent = new Map<string, CorpusPage[]>();
  for (const q of text) for (const f of q.fields) sent.set(f.id, q.pages);
  const retry = planRetry(corpus, gaps, r.fields, sent);
  const sum = (qs: GapRequest[]) => qs.reduce((a, q) => a + (costUsd(estimateTokens(q), price) ?? 0), 0);
  return { first, firstUsd: price ? sum(first) : null, mostUsd: price ? sum(first) + sum(retry) : null };
}

/** The pages the model may read for a case, and its gaps. */
function prepare(built: BuiltCase, r: CaseResult): { corpus: CaseCorpus; gaps: FieldRecord[] } {
  return { corpus: caseCorpus(built, r), gaps: gapFields(r) };
}

/** The pages a model may read for a case: the public pages of the documents in use. */
export function caseCorpus(built: BuiltCase, r: CaseResult): CaseCorpus {
  return new CaseCorpus(buildCorpus(buildPagesFile(r.docs, built.parsed), r.docs, r.state.excludedDocIds), r.docs);
}

/** The plan of a case in words: its first requests and their pages, and the estimated cost. */
export function planText(est: ReturnType<typeof estimate>, model: string): string {
  const images = est.first.filter((q) => q.task === 'table').length;
  const table = images ? `, and ${images} ${plural(images, 'page image', 'page images')} of the scanned anchor letter, each in a request of its own, sent only if the search leaves the number of anchor investors unread` : '';
  return `Planned: ${est.first.length} first ${plural(est.first.length, 'request', 'requests')} carrying ${est.first.reduce((a, q) => a + q.pages.length, 0)} pages${table}. Estimated cost on ${modelName(model)} at list prices: about ${usd(est.firstUsd)} for the first requests, about ${usd(est.mostUsd)} if every value were asked again.`;
}

export interface AiPlan {
  name: string;
  gaps: number;
  /** estimated US$ of the first requests, and of every value asked twice; null when the model has no list price */
  firstUsd: number | null;
  mostUsd: number | null;
  line: string;
}

/** The plan of one case and its estimated cost. Nothing is sent. */
export function planAi(input: { name: string; built: BuiltCase; result: CaseResult; options: Pick<AiOptions, 'model'> }): AiPlan {
  const { corpus, gaps } = prepare(input.built, input.result);
  const est = estimate(corpus, input.result, gaps, PRICES[input.options.model] ?? null);
  return { name: input.name, gaps: gaps.length, firstUsd: est.firstUsd, mostUsd: est.mostUsd, line: `${input.name}: ${gaps.length} ${plural(gaps.length, 'gap', 'gaps')}. ${planText(est, input.options.model)}` };
}

/**
 * Before a live run sends anything: the plan of every case and of the whole run, and why the run
 * may not go ahead (no key, no list price for the model, or an estimate of the whole run over the
 * limit), or null when it may.
 */
export function liveGate(plans: AiPlan[], o: AiOptions): { lines: string[]; refusal: string | null } {
  const total = plans.reduce((a, p) => a + (p.mostUsd ?? 0), 0);
  const lines = [
    `Plan of the live run on ${modelName(o.model)}, before anything is sent (estimates at list prices, page sizes at three characters a token):`,
    ...plans.map((p) => `  ${p.line}`),
    `The run: about ${usd(total)} if every value were asked again; the limit is ${usd(o.leftUsd)}.`,
  ];
  const refusal = !o.apiKey.trim()
    ? '--live needs ANTHROPIC_API_KEY. Without a key, run --ai alone: it uses the stand-in reader and the live numbers stay pending. Nothing was sent.'
    : plans.some((p) => p.mostUsd === null)
      ? `No list price is known for ${o.model}, so the cost of the run cannot be limited. Nothing was sent.`
      : total > o.leftUsd
        ? `The run is estimated at about ${usd(total)}, over the limit of ${usd(o.leftUsd)}. Nothing was sent: run fewer cases at a time.`
        : null;
  return { lines, refusal };
}

export async function scoreAi(input: {
  name: string;
  built: BuiltCase;
  result: CaseResult;
  goldFields: GoldField[];
  outcome: (f: FieldRecord | undefined, g: GoldField) => Outcome;
  matches: (id: string, v: unknown, g: GoldField) => boolean;
  options: AiOptions;
}): Promise<AiScore> {
  const { name, built, result: r, goldFields, outcome, matches, options: o } = input;
  const t0 = performance.now();
  const { corpus, gaps } = prepare(built, r);
  const gold = new Map(goldFields.map((g) => [g.id, g]));
  const price = PRICES[o.model] ?? null;
  const est = estimate(corpus, r, gaps, price);
  const L: string[] = [];
  const empty = (): Record<Outcome, number> => ({ correct: 0, wrong: 0, 'wrong-flagged': 0, conflict: 0, missing: 0 });
  const score: AiScore = {
    name,
    counts: empty(),
    reliableOk: 0,
    gaps: gaps.length,
    gapsWithKey: gaps.filter((f) => gold.has(f.id)).length,
    checked: 0,
    failedCheck: 0,
    notFound: 0,
    notAsked: 0,
    errors: 0,
    firstError: null,
    sectionsBefore: r.stats.sectionsPopulatedPct,
    sectionsAfter: r.stats.sectionsPopulatedPct,
    acceptedRight: 0,
    acceptedWrong: 0,
    acceptedNoKey: 0,
    rejectedRight: { period: 0, other: 0 },
    pageSent: 0,
    keyPageSilent: 0,
    unanswered: { 'page-not-sent': 0, 'not-printed': 0, 'no-period': 0, 'one-figure': 0, missed: 0 },
    printedElsewhere: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: null,
    estimateUsd: est.mostUsd,
    seconds: 0,
    sent: false,
    skipped: null,
    lines: L,
  };
  const critical = gaps.filter((f) => f.mandatory === 'critical').length;
  L.push(`Gaps searched: ${gaps.length} (${critical} critical, ${gaps.length - critical} other${gaps.length - critical === 1 ? '' : 's'} the note uses); ${score.gapsWithKey} of them ${score.gapsWithKey === 1 ? 'has' : 'have'} a value in the answer key. ${planText(est, o.model)}`);

  /** The score of the case as the engine left it: no reading accepted. */
  const engineAlone = (): AiScore => {
    score.counts = empty();
    score.reliableOk = 0;
    for (const g of goldFields) {
      const oc = outcome(r.fields[g.id], g);
      score.counts[oc]++;
      if (oc === 'correct' && r.fields[g.id].status !== 'low-confidence') score.reliableOk++;
    }
    score.seconds = (performance.now() - t0) / 1000;
    return score;
  };
  if (o.dry || !gaps.length) {
    if (!gaps.length) L.push('', 'Nothing to search: the engine left no value empty that the note uses.');
    return engineAlone();
  }
  const skip = (why: string): AiScore => {
    score.skipped = why;
    L.push('', `Not sent: ${why}. Nothing was sent for this case; it is scored by the engine alone.`);
    return engineAlone();
  };

  // who answers
  let call: AiCall;
  let close: (() => Promise<void>) | null = null;
  if (o.live) {
    // a live case never ends the run: one that may not be sent is marked so, and so is every case after it
    if (o.halted) return skip(`no case is sent after ${o.halted}`);
    const key = o.apiKey.trim();
    const refusal = !key
      ? '--live needs ANTHROPIC_API_KEY'
      : est.mostUsd === null
        ? `no list price is known for ${o.model}, so the cost cannot be limited`
        : est.mostUsd > o.leftUsd
          ? `its plan is estimated at about ${usd(est.mostUsd)}, over what is left of the limit (${usd(o.leftUsd)} of ${usd(o.limitUsd)})`
          : null;
    if (refusal) {
      o.halted = `case ${name}, which was not sent (${refusal})`;
      return skip(refusal);
    }
    const settings = { baseUrl: o.baseUrl, model: o.model, apiKey: key, effort: o.effort };
    call = (req) => callClaude(settings, req);
  } else {
    const fileOfKey = new Map(r.docs.map((d) => [corpus.key(d.docId), d.fileName]));
    const api = await startMockApi(standInReader(o.reader, gaps, gold, fileOfKey, matches));
    close = api.close;
    const settings = { baseUrl: api.url, model: o.model, apiKey: 'stand-in' };
    call = (req) => callClaude(settings, req);
  }

  try {
    let run: FillRun;
    try {
      // a live run also copies a scanned anchor table from its page images; the stand-in reads no pixels
      const pageImages = o.live ? (await import('./nodePlatform')).nodePageImages(built.files) : undefined;
      run = await fillWithTable(corpus, r, call, { fields: gaps, parallel: o.parallel, price: o.live ? price : null, costLimitUsd: o.live ? o.leftUsd : null, pageImages });
    } finally {
      await close?.();
    }
    score.sent = true;
    score.requests = run.requests.length;
    score.inputTokens = run.progress.inputTokens;
    score.outputTokens = run.progress.outputTokens;
    score.costUsd = o.live ? run.progress.costUsd : null;
    if (o.live) {
      // what this case spent is taken off what is left; a case that stopped early stops the run
      o.leftUsd = Math.max(0, o.leftUsd - (run.progress.costUsd ?? 0));
      if (run.progress.stopped === 'cost-limit' || run.progress.stopped === 'error') o.halted ??= `case ${name}, which stopped ${run.progress.stopped === 'cost-limit' ? 'at the cost limit' : 'on an error'}${run.progress.message ? ` (${run.progress.message})` : ''}`;
    }
    scoreRun(run);
  } catch (e) {
    if (!o.live) throw e;
    // requests may have been paid for: the report is still printed, with this case scored by the engine alone
    const msg = e instanceof Error ? e.message : String(e);
    o.halted ??= `case ${name}, which ended on an error (${msg})`;
    score.skipped = `the AI step ended on an error: ${msg}`;
    L.push('', `The AI step of this case ended on an error: ${msg}. It is scored by the engine alone.`);
    return engineAlone();
  }
  return score;

  function scoreRun(run: FillRun) {
    // the readings are recorded, and every reading that passed the checks is accepted with one reason
    const analyst = DEMO_USERS[0];
    const events: ReviewEvent[] = [...built.data.events];
    const rec = readingsEvent(corpus, r, run, built.data.caseId);
    events.push(makeEvent(events, rec.type, analyst, rec.fields));
    const withReadings = runCase(built.data, events);
    const keys = sourceKeys(withReadings.docs);
    const toAccept = Object.values(withReadings.fields).filter(hasCheckedReading);
    for (const a of acceptanceEvents(toAccept, 'Accepted for scoring: every reading that passed the checks', (c) => `${citeLabel(c, keys)} ${c.fileName}`, 'holdout')) events.push(makeEvent(events, a.type, analyst, a.fields));
    const after = runCase(built.data, events);
    score.sectionsAfter = after.stats.sectionsPopulatedPct;

    for (const g of goldFields) {
      const oc = outcome(after.fields[g.id], g);
      score.counts[oc]++;
      if (oc === 'correct' && after.fields[g.id].status !== 'low-confidence') score.reliableOk++;
    }

    // the pages each field was sent with
    const sentTo = new Map<string, CorpusPage[]>();
    for (const q of run.requests)
      for (const id of q.fieldIds)
        for (const h of q.pages) {
          const p = corpus.page(h.docId, h.page);
          const list = sentTo.get(id) ?? sentTo.set(id, []).get(id)!;
          if (p && !list.includes(p)) list.push(p);
        }
    const docOfFile = new Map(r.docs.map((d) => [d.fileName, d.docId]));
    const rows: string[] = [];
    for (const rd of run.readings) {
      const f = r.fields[rd.fieldId];
      const g = gold.get(rd.fieldId);
      if (rd.outcome === 'checked') score.checked++;
      else if (rd.outcome === 'failed-check') score.failedCheck++;
      else if (rd.outcome === 'not-found') score.notFound++;
      else if (rd.outcome === 'error') {
        score.errors++;
        score.firstError ??= rd.note ?? 'the request failed';
      } else score.notAsked++;
      const sent = sentTo.get(rd.fieldId) ?? [];
      // the page the answer key names, when it was sent, and the line of it that prints the value
      const keyPages = g ? sent.filter((p) => p.docId === docOfFile.get(g.file) && (g.page === undefined || p.page === g.page)) : [];
      const onKeyPage = g && f ? keyPages.map((p) => printedOn(p.text, 0, f, g, matches)).find((x) => x) ?? null : null;
      const goldPageSent = keyPages.length > 0;
      if (goldPageSent) {
        score.pageSent++;
        if (!onKeyPage) score.keyPageSilent++;
      }
      // why a value with an answer key was not found (for the wrong-column stand-in, why it gave no answer)
      let why: Unanswered | null = null;
      let elsewhere = false;
      if (g && f && rd.outcome === 'not-found') {
        const standInColumn = !o.live && o.reader === 'wrong-column';
        why = !goldPageSent ? 'page-not-sent' : !onKeyPage ? 'not-printed' : standInColumn && !(f.period && typeof g.value === 'number') ? 'no-period' : standInColumn && !nextColumn(onKeyPage) ? 'one-figure' : 'missed';
        score.unanswered[why]++;
        elsewhere = why === 'page-not-sent' && sent.some((p) => printedOn(p.text, 0, f, g, matches) !== null);
        if (elsewhere) score.printedElsewhere++;
      }
      const value = rd.result?.value ?? null;
      const right = !!g && value !== null && matches(g.id, value, g);
      const failed = (rd.result?.checks ?? []).filter((c) => !c.ok);
      if (rd.outcome === 'checked') {
        if (!g) score.acceptedNoKey++;
        else if (right) score.acceptedRight++;
        else score.acceptedWrong++;
      } else if (rd.outcome === 'failed-check' && right) {
        if (failed.every((c) => c.kind === 'period')) score.rejectedRight.period++;
        else score.rejectedRight.other++;
      }
      if (g || rd.outcome === 'checked' || rd.outcome === 'failed-check') {
        const notFound: Record<Unanswered, string> = {
          'page-not-sent': elsewhere ? 'not found: its page was not sent, but another page that was sent prints the value' : 'not found: its page was not sent',
          'not-printed': 'not found: its page was sent, but does not print the value',
          'no-period': 'not answered: the value has no period or is not a number',
          'one-figure': 'not answered: its row has one figure',
          missed: 'not found, though its page was sent and prints the value',
        };
        const verdict =
          rd.outcome === 'checked'
            ? g
              ? right
                ? 'accepted, right'
                : 'ACCEPTED, WRONG'
              : 'accepted, no answer key'
            : rd.outcome === 'failed-check'
              ? g
                ? right
                  ? 'turned away, though right'
                  : 'turned away, and wrong'
                : 'turned away'
              : rd.outcome === 'not-found'
                ? notFound[why ?? 'missed']
                : rd.outcome === 'error'
                  ? `not read: its request failed (${rd.note ?? 'error'})`
                  : rd.note ?? 'not asked';
        rows.push(`| ${rd.fieldId} | ${f?.mandatory ?? ''} | ${verdict.replace(/\|/g, '/')} | ${value === null ? '-' : show(value)} | ${g ? show(g.value) : '-'} | ${g ? `p.${g.page ?? '-'}` : '-'} | ${rd.attempts} | ${failed.map((c) => c.text).join('; ').replace(/\|/g, '/').slice(0, 220) || '-'} |`);
      }
    }
    score.seconds = (performance.now() - t0) / 1000;

    const first = run.requests.filter((q) => q.attempt === 1).length;
    L.push('');
    L.push(`Requests sent: ${run.requests.length} (${first} first, ${run.requests.length - first} asked again with the pages of the whole chapter)${run.progress.stopped ? `; the run stopped early (${run.progress.stopped}${run.progress.message ? `: ${run.progress.message}` : ''})` : ''}. ${o.live ? `Tokens: ${run.progress.inputTokens.toLocaleString('en-IN')} in, ${run.progress.outputTokens.toLocaleString('en-IN')} out; cost by the token counts of the replies ${usd(run.progress.costUsd)}.` : 'The stand-in reader costs nothing; its token counts are not a model\'s and are not reported.'} Time ${score.seconds.toFixed(1)} s.`);
    L.push('');
    const firstError = (score.firstError ?? '').replace(/\.\s*$/, '');
    L.push(`Readings: ${score.checked} passed every check and ${score.checked === 1 ? 'was' : 'were'} accepted, ${score.failedCheck} failed a check and ${score.failedCheck === 1 ? 'stays an exception' : 'stay exceptions'} with the answer shown, ${score.notFound} not found${score.errors ? `, ${score.errors} not read: their request failed (${firstError})` : ''}${score.notAsked ? `, ${score.notAsked} not asked` : ''}.`);
    if (rows.length) {
      L.push('');
      L.push('| Field | Mandatory | What happened | Value read | Answer key | Key page | Requests | Check that failed |');
      L.push('|---|---|---|---|---|---|---|---|');
      L.push(...rows);
    }
  }
}

/** One case of the summary table: its gold values, its outcome by the engine alone, and its AI step. */
export interface AiTotalCase {
  n: number;
  counts: Record<Outcome, number>;
  ai: AiScore;
}

/**
 * The total rows of the summary table. Every case counts by the engine alone; the total with the
 * checked readings accepted is taken over the cases that were sent only, with its own number of
 * gold values, and set against the engine alone on those same cases. A case that was not sent is
 * scored by the engine alone, so counting it in the total with AI would mix the two.
 */
export function aiTotalRows(cases: AiTotalCase[]): string[] {
  const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : '0.0');
  const sum = (list: AiTotalCase[], f: (c: AiTotalCase) => number) => list.reduce((a, c) => a + f(c), 0);
  const accepted = `${sum(cases, (c) => c.ai.checked)} | ${sum(cases, (c) => c.ai.acceptedRight)}, ${sum(cases, (c) => c.ai.acceptedWrong)}, ${sum(cases, (c) => c.ai.acceptedNoKey)}`;
  const n = sum(cases, (c) => c.n);
  const before = (list: AiTotalCase[], k: Outcome) => sum(list, (c) => c.counts[k]);
  const after = (list: AiTotalCase[], k: Outcome) => sum(list, (c) => c.ai.counts[k]);
  const sent = cases.filter((c) => !c.ai.skipped);
  // the note sections of the weakest case, the figure the target of 90% is met or missed by
  const lowest = (list: AiTotalCase[], f: (a: AiScore) => number) => Math.min(...list.map((c) => f(c.ai))).toFixed(1);
  const sections = (list: AiTotalCase[]) => `lowest ${lowest(list, (a) => a.sectionsBefore)}% and ${lowest(list, (a) => a.sectionsAfter)}%`;
  if (sent.length === cases.length)
    return [`| all | ${n} | ${before(cases, 'correct')} (${pct(before(cases, 'correct'), n)}%) | ${after(cases, 'correct')} (${pct(after(cases, 'correct'), n)}%) | ${before(cases, 'wrong')} and ${after(cases, 'wrong')} | ${before(cases, 'missing')} and ${after(cases, 'missing')} | ${accepted} | ${sections(cases)} |`];
  const notSent = cases.length - sent.length;
  const L = [
    `| all | ${n} | ${before(cases, 'correct')} (${pct(before(cases, 'correct'), n)}%) | ${notSent} of ${cases.length} cases not sent${sent.length ? ': the cases sent are totalled in the next row' : ''} | ${before(cases, 'wrong')} (engine alone) | ${before(cases, 'missing')} (engine alone) | ${accepted} | lowest ${lowest(cases, (a) => a.sectionsBefore)}% (engine alone) |`,
  ];
  if (sent.length) {
    const ns = sum(sent, (c) => c.n);
    L.push(`| all sent (${sent.length} of ${cases.length} cases) | ${ns} | ${before(sent, 'correct')} (${pct(before(sent, 'correct'), ns)}%) | ${after(sent, 'correct')} (${pct(after(sent, 'correct'), ns)}%) | ${before(sent, 'wrong')} and ${after(sent, 'wrong')} | ${before(sent, 'missing')} and ${after(sent, 'missing')} | ${accepted} | ${sections(sent)} |`);
  }
  return L;
}

/** What the reader of the run is, and so what its numbers measure: the paragraph above the summary table. */
export function readerText(o: AiOptions): string {
  if (!o.live && o.reader === 'wrong-row')
    return '**Reader: the wrong-row stand-in, a test of the checks.** For every value with no period whose answer-key page was sent, it answers with the nearest other figure of the same kind printed within three lines, cited on its line: a real figure of the right page, for the wrong value. Every such answer that passes the checks would be a wrong value offered to a person as checked.';
  if (!o.live && o.reader === 'misread')
    return '**Reader: the misreading stand-in.** It answers text pages as the key stand-in does (a lower bound, not a model), and changes the last digit of every figure it reads from a page image.';
  if (o.live) return `**Reader: the real model (${o.model}, effort ${o.effort}).** Every value the engine left empty and the note uses was asked of the model on public pages only; a reading that passed every check was accepted, and the case scored again.`;
  if (o.reader === 'key')
    return '**Reader: the stand-in, not a model. The live numbers are pending (no API key at hand).** The stand-in knows the answer key: asked for a value, it answers with the figure printed on the page the answer key names, when that page is among the pages sent, and with NOT FOUND otherwise, even when another page that was sent prints the same figure. So these numbers are a lower bound of what a reader that reads every sent page right could add with these pages and checks. They say nothing about how well a model reads: a real model may find values on other pages, and may be wrong, which only --live measures.';
  return '**Reader: the wrong-column stand-in, a test of the checks.** For every value of a period whose answer-key page was sent, it answers with the figure of the next column of the same row: a real figure of the right row, on the right page, for the wrong period. Every such answer that passes the checks would be a wrong value offered to a person as checked.';
}

/** The findings of the whole run, below the summary table: what was sent, what passed and why the rest did not. */
export function aiFindings(all: AiScore[], o: AiOptions): string[] {
  const L: string[] = [];
  const sum = (f: (a: AiScore) => number) => all.reduce((a, x) => a + f(x), 0);
  const un = (k: Unanswered) => sum((a) => a.unanswered[k]);
  const withKey = sum((a) => a.gapsWithKey);
  L.push(`- Gaps searched: ${sum((a) => a.gaps)} (${withKey} with a value in the answer key), in ${sum((a) => a.requests)} requests.`);
  if (o.reader === 'wrong-column' && !o.live) {
    // an answer is wrong when its amount differs from the answer key: the figure of another column can still be the right amount
    const passedWrong = sum((a) => a.acceptedWrong);
    const passedRight = sum((a) => a.acceptedRight);
    const reasons = (
      [
        [un('page-not-sent'), 'whose answer-key page was not sent'],
        [un('not-printed'), 'whose answer-key page does not print the value'],
        [un('no-period'), 'with no period or not a number'],
        [un('one-figure'), 'whose row has one figure'],
        [un('missed'), 'for no reason the stand-in knows'],
      ] as [number, string][]
    )
      .filter(([k]) => k)
      .map(([k, t]) => `${k} ${t}`);
    L.push(`- Wrong-period answers that passed every check: ${passedWrong}${passedRight ? ` (${passedRight} more answers passed and match the answer key: the same amount is printed for the period asked)` : ''}. Turned away by a check: ${sum((a) => a.failedCheck)}. Of the gaps with an answer key, not answered: ${reasons.length ? reasons.join(', ') : 'none'}.`);
  } else {
    const silent = sum((a) => a.keyPageSilent);
    L.push(`- Of the ${withKey} gaps with an answer key, the page the answer key names was among the pages sent for ${sum((a) => a.pageSent)}${silent ? `; ${silent} of these pages ${silent === 1 ? 'does' : 'do'} not print the value` : ''}.`);
    const notSent = un('page-not-sent');
    if (notSent) L.push(`- Not found, with the answer-key page not sent: ${notSent}; for ${sum((a) => a.printedElsewhere)} of them the value is printed on another page that was sent${o.live ? '' : ', which the stand-in does not read'}.`);
    L.push(`- Readings accepted: ${sum((a) => a.checked)}. Against the answer key: ${sum((a) => a.acceptedRight)} right, ${sum((a) => a.acceptedWrong)} wrong; ${sum((a) => a.acceptedNoKey)} have no answer key and are not scored.`);
    L.push(`- Right answers turned away by a check: ${sum((a) => a.rejectedRight.period + a.rejectedRight.other)} (${sum((a) => a.rejectedRight.period)} by the period check alone, ${sum((a) => a.rejectedRight.other)} by another check). They stay exceptions with the answer shown, for a person to read.`);
  }
  const errors = sum((a) => a.errors);
  if (errors) L.push(`- Readings whose request failed: ${errors} (the first error: ${(all.find((a) => a.firstError)?.firstError ?? '').replace(/\.\s*$/, '')}). They stay gaps.`);
  const skipped = all.filter((a) => a.skipped);
  if (skipped.length) L.push(`- Scored by the engine alone: ${skipped.map((a) => `${a.name} (${a.skipped})`).join('; ')}.`);
  if (o.live) L.push(`- Cost by the token counts of the replies: US$${sum((a) => a.costUsd ?? 0).toFixed(2)} (limit US$${o.limitUsd.toFixed(2)}). Tokens: ${sum((a) => a.inputTokens).toLocaleString('en-IN')} in, ${sum((a) => a.outputTokens).toLocaleString('en-IN')} out.`);
  else L.push(`- A live run of the same plan is estimated at about US$${sum((a) => a.estimateUsd ?? 0).toFixed(2)} at list prices (an estimate: page sizes at three characters a token; every value asked twice).`);
  return L;
}

/** The options of the run, from the command line. */
export function aiOptions(argv: string[]): AiOptions | null {
  if (!argv.includes('--ai')) return null;
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const reader = (arg('ai-reader') ?? 'key') as StandIn;
  if (!['key', 'wrong-column', 'wrong-row', 'misread'].includes(reader)) throw new Error('--ai-reader takes key, wrong-column, wrong-row or misread');
  const task = (arg('ai-task') ?? 'both') as AiTask;
  if (!['gaps', 'second', 'both'].includes(task)) throw new Error('--ai-task takes gaps, second or both');
  const secondSet = (arg('second-set') ?? 'full') as SecondSet;
  if (!['full', 'narrow'].includes(secondSet)) throw new Error('--second-set takes full or narrow');
  const limit = Number(arg('ai-limit') ?? DEFAULT_LIMIT_USD);
  if (!Number.isFinite(limit) || limit <= 0) throw new Error('--ai-limit takes an amount in US$');
  return {
    live: argv.includes('--live'),
    dry: argv.includes('--dry-run'),
    reader,
    task,
    secondSet,
    parallel: Math.max(1, Number(arg('ai-parallel') ?? 4) || 4),
    limitUsd: limit,
    leftUsd: limit,
    model: arg('model') ?? AI_DEFAULTS.model,
    effort: (arg('effort') ?? 'medium') as AiEffort,
    baseUrl: (arg('base-url') ?? AI_DEFAULTS.baseUrl).replace(/\/+$/, ''),
    apiKey: process.env.ANTHROPIC_API_KEY?.trim() ?? '',
    halted: null,
  };
}
