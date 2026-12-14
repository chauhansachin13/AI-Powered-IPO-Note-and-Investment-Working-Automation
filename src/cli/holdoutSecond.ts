// "npm run holdout -- --ai --ai-task second": the third score of a case. Every critical value
// that rests on one source family is read again from the page the engine cited, blind, the way
// "Read single-source values again" does it in the application (engine/ai/second.ts), and the case
// is scored with the readings applied. Nothing is accepted: a reading only confirms a value, adds a
// note, or opens a conflict or an exception for a person.
//
// The stand-in readers are not models. The key stand-in knows the answer key: on a text page it
// answers with the figure the page prints for the answer-key value (when the answer key names that
// page), citing its line; on a page image it answers with the figure of the answer key's own
// evidence line, so it can catch a figure the OCR misread. Its agreements and catches are right
// by construction. The wrong-row stand-in gives a figure of another row on text pages; the
// misreading stand-in changes the last digit of every figure it reads from a page image.

import { performance } from 'node:perf_hooks';
import { type CaseResult, runCase } from '../engine/pipeline';
import { DEMO_USERS, makeEvent } from '../engine/review/events';
import { type AiCall, callClaude, modelName } from '../engine/ai/claude';
import { PRICES, type GapRequest, costUsd, estimateTokens } from '../engine/ai/fill';
import { type PageImages, type PageTile, type SecondRequest, TILES, TILE_TOKENS, planSecond, printedPrecision, readAgain, secondFields, secondReadingsEvent, withNeighbours } from '../engine/ai/second';
import { type CaseCorpus, findItem } from '../engine/ai/tasks';
import type { FieldRecord, ReviewEvent, SecondReadingResult } from '../engine/types';
import type { BuiltCase } from './buildCase';
import { type AiOptions, type AiPlan, type GoldField, type Outcome, type StandIn, caseCorpus, misread, printedOn, standInReader } from './holdoutAi';
import { type MockHandler, type MockRequest, requestImages, requestPrompt, startMockApi } from './standInApi';

type Tally = { right: number; wrong: number; noKey: number };
const tally = (): Tally => ({ right: 0, wrong: 0, noKey: 0 });

export interface SecondScore {
  name: string;
  /** the outcome of every gold value: by the engine alone, and with the second readings applied */
  before: Record<Outcome, number>;
  counts: Record<Outcome, number>;
  reliableOkBefore: number;
  reliableOk: number;
  /** the values chosen, and of them the ones asked on a text page and on a page image */
  chosen: number;
  chosenWithKey: number;
  asked: { text: number; image: number };
  read: number;
  failedCheck: number;
  notFound: number;
  /** not found where the answer key names another page than the one the engine cited, and with no answer key at all */
  notFoundKeyElsewhere: number;
  notFoundNoKey: number;
  errors: number;
  firstError: string | null;
  notAsked: number;
  /** readings that agree with the engine's value, by whether that value is right */
  agree: Tally;
  /** readings that opened a conflict, on a right value (a false alarm) or a wrong one (a catch) */
  conflict: Tally;
  fewerDigits: number;
  /** disagreements that only add a note (a text page: none; a page image: the checks back the engine) */
  noted: Tally;
  /**
   * page images: readings that agree (and of them, those that gave more digits than the engine's
   * figure, so that a misread digit below the engine's figure cannot contradict it), that were
   * counted (a conflict), backed by the checks, or left unconfirmed (an exception)
   */
  image: { read: number; agreed: number; agreedFiner: number; counted: number; backed: number; unconfirmed: Tally };
  /** low-confidence values with an agreeing reading: left low-confidence, for a person */
  lowConfidenceAgree: number;
  /** values the reading confirmed (made validated), by whether they are right */
  confirmed: Tally;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  firstUsd: number | null;
  estimateUsd: number | null;
  seconds: number;
  sent: boolean;
  skipped: string | null;
  lines: string[];
}

const usd = (x: number | null) => (x === null ? 'not known' : `US$${x.toFixed(2)}`);
const show = (v: unknown) => (v === undefined || v === null ? '-' : JSON.stringify(v));
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** A tiny made-up image: what the stand-in is sent in place of a page tile (it reads no pixels). */
const STAND_IN_TILE: PageTile = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
const standInImages: PageImages = async () => Array.from({ length: TILES }, () => STAND_IN_TILE);

const IMAGE_LABEL = /^(S\d+) [\s\S]*, page (\d+) \(image, part \d+ of \d+\)$/;

/**
 * The stand-in of the second reading, as a handler of the stand-in API. A text request is answered
 * by the stand-in reader of gap filling (in its mode; the misreading stand-in reads text pages as
 * the key one does). A page image is answered from the answer key's evidence line when the image
 * is of the answer key's page: its figure, its unit and the line as the words printed next to it;
 * the misreading stand-in changes the figure's last digit in both.
 */
export function secondStandIn(mode: StandIn, fields: FieldRecord[], gold: Map<string, GoldField>, fileOfKey: Map<string, string>, matches: (id: string, v: unknown, g: GoldField) => boolean): MockHandler {
  const text = standInReader(mode === 'misread' ? 'key' : mode, fields, gold, fileOfKey, matches);
  const byItem = new Map(fields.map((f) => [findItem(f), f]));
  return (req: MockRequest) => {
    const images = requestImages(req);
    if (!images.length) return text(req);
    const m = IMAGE_LABEL.exec(images[0].label ?? '');
    const file = m ? fileOfKey.get(m[1]) : undefined;
    const pageNo = m ? Number(m[2]) : -1;
    const asked = [...requestPrompt(req).matchAll(/^(\d+)\. (.+)$/gm)].map((x) => byItem.get(x[2]));
    const answers = asked.map((f, i) => {
      const n = i + 1;
      const none = `${n}. value: NOT FOUND\n${n}. unit: none\n${n}. quote: none`;
      const g = f ? gold.get(f.id) : undefined;
      if (!f || !g || g.file !== file || (g.page !== undefined && g.page !== pageNo)) return none;
      const p = printedOn(g.evidence, 0, f, g, matches);
      if (!p) return none;
      let raw = p.raw;
      let quote = p.line;
      if (mode === 'misread') {
        const x = misread(raw);
        if (!x) return none;
        quote = quote.slice(0, p.at) + x + quote.slice(p.at + raw.length);
        raw = x;
      }
      return `${n}. value: ${p.negative ? `(${raw})` : raw}\n${n}. unit: ${p.unit}\n${n}. quote: ${quote}`;
    });
    return { kind: 'reply', blocks: [{ text: answers.join('\n') }], inputTokens: images.length * TILE_TOKENS };
  };
}

/**
 * The answer key's own value, exactly: what the key stand-in of the second reading answers. The
 * scoring of the holdout accepts other figures too (the alternatives the answer key lists, and the
 * field's tolerance), but a stand-in that answered one of those would put a right value into
 * conflict under the strict comparison, and would not be the right reading it stands for.
 */
export function exactly(matches: (id: string, v: unknown, g: GoldField) => boolean): (id: string, v: unknown, g: GoldField) => boolean {
  return (id, v, g) => (typeof g.value === 'number' ? typeof v === 'number' && Math.abs(v - g.value) <= Math.max(1e-9, Math.abs(g.value) * 1e-9) : matches(id, v, { ...g, accept: undefined }));
}

/** The plan of the second reading of a case and its estimated cost: every text request asked once more with its neighbouring pages. */
export function secondEstimate(corpus: CaseCorpus, chosen: FieldRecord[], price: [number, number] | null): { requests: SecondRequest[]; firstUsd: number | null; mostUsd: number | null } {
  const { requests } = planSecond(corpus, chosen);
  const cost = (q: Pick<GapRequest, 'fields' | 'pages' | 'imageTokens'>) => costUsd(estimateTokens(q), price) ?? 0;
  const first = requests.reduce((a, q) => a + cost(q), 0);
  const retry = requests.filter((q) => q.mode === 'text').reduce((a, q) => a + cost({ ...q, pages: withNeighbours(corpus, q.cited) }), 0);
  return { requests, firstUsd: price ? first : null, mostUsd: price ? first + retry : null };
}

function planLine(chosen: FieldRecord[], requests: SecondRequest[], est: { firstUsd: number | null; mostUsd: number | null }, o: Pick<AiOptions, 'model' | 'secondSet'>): string {
  const of = (mode: 'text' | 'image') => requests.filter((q) => q.mode === mode);
  const vals = (qs: SecondRequest[]) => qs.reduce((a, q) => a + q.fields.length, 0);
  return `Values to read again (set ${o.secondSet}): ${chosen.length}, ${vals(of('text'))} on text pages in ${of('text').length} ${plural(of('text').length, 'request', 'requests')} and ${vals(of('image'))} on page images in ${of('image').length} ${plural(of('image').length, 'request', 'requests')}. Estimated cost on ${modelName(o.model)} at list prices: about ${usd(est.firstUsd)} for the first requests, about ${usd(est.mostUsd)} if every text request were asked again with its neighbouring pages.`;
}

/** The plan of the second reading of one case. Nothing is sent. */
export function planSecondAi(input: { name: string; built: BuiltCase; result: CaseResult; options: Pick<AiOptions, 'model' | 'secondSet'> }): AiPlan {
  const corpus = caseCorpus(input.built, input.result);
  const chosen = secondFields(input.result, input.options.secondSet);
  const est = secondEstimate(corpus, chosen, PRICES[input.options.model] ?? null);
  return { name: input.name, gaps: chosen.length, firstUsd: est.firstUsd, mostUsd: est.mostUsd, line: `${input.name} (second reading): ${planLine(chosen, est.requests, est, input.options)}` };
}

/** What a reading did, in words. */
function effectText(sr: SecondReadingResult | null | undefined, status: FieldRecord['status'] | undefined): string {
  if (!sr || !sr.result) return '-';
  if (sr.result === 'agrees') return sr.effect === 'confirmed' ? 'agrees: confirmed' : status === 'low-confidence' ? 'agrees: stays low-confidence for a person' : 'agrees';
  if (sr.result === 'fewer-digits') return 'consistent, fewer digits: a note';
  return { conflict: 'DISAGREES: a conflict for a person', backed: 'disagrees: not counted, the checks back the engine', unconfirmed: 'disagrees: an exception, no check could decide', noted: 'disagrees: a note', confirmed: 'disagrees', none: 'disagrees' }[sr.effect];
}

export async function scoreSecond(input: {
  name: string;
  built: BuiltCase;
  result: CaseResult;
  goldFields: GoldField[];
  outcome: (f: FieldRecord | undefined, g: GoldField) => Outcome;
  matches: (id: string, v: unknown, g: GoldField) => boolean;
  options: AiOptions;
  /** the page images (tests); by default the rendered pages of the case's files on a live run, made-up tiles for a stand-in */
  pageImages?: PageImages;
}): Promise<SecondScore> {
  const { name, built, result: r, goldFields, outcome, matches, options: o } = input;
  const t0 = performance.now();
  const corpus = caseCorpus(built, r);
  const gold = new Map(goldFields.map((g) => [g.id, g]));
  const chosen = secondFields(r, o.secondSet);
  const price = PRICES[o.model] ?? null;
  const est = secondEstimate(corpus, chosen, price);
  const L: string[] = [];
  const empty = (): Record<Outcome, number> => ({ correct: 0, wrong: 0, 'wrong-flagged': 0, conflict: 0, missing: 0 });
  const score: SecondScore = {
    name,
    before: empty(),
    counts: empty(),
    reliableOkBefore: 0,
    reliableOk: 0,
    chosen: chosen.length,
    chosenWithKey: chosen.filter((f) => gold.has(f.id)).length,
    asked: { text: 0, image: 0 },
    read: 0,
    failedCheck: 0,
    notFound: 0,
    notFoundKeyElsewhere: 0,
    notFoundNoKey: 0,
    errors: 0,
    firstError: null,
    notAsked: 0,
    agree: tally(),
    conflict: tally(),
    fewerDigits: 0,
    noted: tally(),
    image: { read: 0, agreed: 0, agreedFiner: 0, counted: 0, backed: 0, unconfirmed: tally() },
    lowConfidenceAgree: 0,
    confirmed: tally(),
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: null,
    firstUsd: est.firstUsd,
    estimateUsd: est.mostUsd,
    seconds: 0,
    sent: false,
    skipped: null,
    lines: L,
  };
  const outcomes = (c: CaseResult, into: Record<Outcome, number>): number => {
    let ok = 0;
    for (const g of goldFields) {
      const oc = outcome(c.fields[g.id], g);
      into[oc]++;
      if (oc === 'correct' && c.fields[g.id].status !== 'low-confidence') ok++;
    }
    return ok;
  };
  score.reliableOkBefore = outcomes(r, score.before);
  const engineAlone = (): SecondScore => {
    score.counts = { ...score.before };
    score.reliableOk = score.reliableOkBefore;
    score.seconds = (performance.now() - t0) / 1000;
    return score;
  };
  L.push(`${planLine(chosen, est.requests, est, o)} ${score.chosenWithKey} of the values have a value in the answer key.`);
  if (o.dry || !chosen.length) {
    if (!chosen.length) L.push('', 'Nothing to read again: no critical value rests on one source family.');
    return engineAlone();
  }
  const skip = (why: string): SecondScore => {
    score.skipped = why;
    L.push('', `Not sent: ${why}. Nothing was sent for the second reading of this case; it is scored by the engine alone.`);
    return engineAlone();
  };

  let call: AiCall;
  let close: (() => Promise<void>) | null = null;
  let images: PageImages;
  if (o.live) {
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
      o.halted = `case ${name}, whose second reading was not sent (${refusal})`;
      return skip(refusal);
    }
    const settings = { baseUrl: o.baseUrl, model: o.model, apiKey: key, effort: o.effort };
    call = (req) => callClaude(settings, req);
    // the renderer is loaded only for a live run (it needs the native canvas)
    images = input.pageImages ?? (await import('./nodePlatform')).nodePageImages(built.files);
  } else {
    const fileOfKey = new Map(r.docs.map((d) => [corpus.key(d.docId), d.fileName]));
    const api = await startMockApi(secondStandIn(o.reader, chosen, gold, fileOfKey, exactly(matches)));
    close = api.close;
    const settings = { baseUrl: api.url, model: o.model, apiKey: 'stand-in' };
    call = (req) => callClaude(settings, req);
    images = input.pageImages ?? standInImages;
  }

  try {
    let run: Awaited<ReturnType<typeof readAgain>>;
    try {
      run = await readAgain(corpus, r, call, { fields: chosen, set: o.secondSet, parallel: o.parallel, price: o.live ? price : null, costLimitUsd: o.live ? o.leftUsd : null, pageImages: images });
    } finally {
      await close?.();
    }
    score.sent = true;
    score.requests = run.requests.length;
    score.inputTokens = run.progress.inputTokens;
    score.outputTokens = run.progress.outputTokens;
    score.costUsd = o.live ? run.progress.costUsd : null;
    if (o.live) {
      o.leftUsd = Math.max(0, o.leftUsd - (run.progress.costUsd ?? 0));
      if (run.progress.stopped === 'cost-limit' || run.progress.stopped === 'error') o.halted ??= `case ${name}, whose second reading stopped ${run.progress.stopped === 'cost-limit' ? 'at the cost limit' : 'on an error'}${run.progress.message ? ` (${run.progress.message})` : ''}`;
    }
    scoreRun(run);
  } catch (e) {
    if (!o.live) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    o.halted ??= `case ${name}, whose second reading ended on an error (${msg})`;
    score.skipped = `the second reading ended on an error: ${msg}`;
    L.push('', `The second reading of this case ended on an error: ${msg}. It is scored by the engine alone.`);
    return engineAlone();
  }
  return score;

  function scoreRun(run: Awaited<ReturnType<typeof readAgain>>) {
    // the readings are recorded, as the application records them; nothing is accepted
    const events: ReviewEvent[] = [...built.data.events];
    const rec = secondReadingsEvent(corpus, r, run, built.data.caseId, { reader: o.live ? 'model' : 'stand-in', effort: o.live ? o.effort : null });
    events.push(makeEvent(events, rec.type, DEMO_USERS[0], rec.fields));
    const after = runCase(built.data, events);
    score.reliableOk = outcomes(after, score.counts);

    const docOfFile = new Map(r.docs.map((d) => [d.fileName, d.docId]));
    const rows: string[] = [];
    for (const rd of run.readings) {
      const at = run.cited[rd.fieldId];
      const mode = at?.mode ?? 'text';
      const g = gold.get(rd.fieldId);
      const engineValue = r.fields[rd.fieldId]?.value;
      const right = g ? matches(g.id, engineValue, g) : null;
      const which = (t: Tally) => (right === null ? t.noKey++ : right ? t.right++ : t.wrong++);
      if (rd.outcome !== 'not-asked') score.asked[mode]++;
      if (rd.outcome === 'checked') score.read++;
      else if (rd.outcome === 'failed-check') score.failedCheck++;
      else if (rd.outcome === 'not-found') {
        score.notFound++;
        if (!g) score.notFoundNoKey++;
        else if (at && (docOfFile.get(g.file) !== at.docId || (g.page !== undefined && g.page !== at.page))) score.notFoundKeyElsewhere++;
      } else if (rd.outcome === 'error') {
        score.errors++;
        score.firstError ??= rd.note ?? 'the request failed';
      } else score.notAsked++;
      const f = after.fields[rd.fieldId];
      const sr = f?.secondReading ?? null;
      if (sr?.result && mode === 'image') score.image.read++;
      if (sr?.result === 'agrees') {
        which(score.agree);
        if (mode === 'image') {
          score.image.agreed++;
          const pa = printedPrecision(sr.reading.printed, sr.reading.scale);
          const pe = r.fields[rd.fieldId]?.primary?.precision ?? null;
          if (pa !== null && pe !== null && pa < pe) score.image.agreedFiner++;
        }
        if (sr.effect === 'confirmed') which(score.confirmed);
        if (f.status === 'low-confidence') score.lowConfidenceAgree++;
      } else if (sr?.result === 'fewer-digits') score.fewerDigits++;
      else if (sr?.result === 'disagrees') {
        if (sr.effect === 'conflict') {
          which(score.conflict);
          if (mode === 'image') score.image.counted++;
        } else if (sr.effect === 'unconfirmed') which(score.image.unconfirmed);
        else {
          which(score.noted);
          if (sr.effect === 'backed') score.image.backed++;
        }
      }
      // every reading but an agreement on a right value read from a text page is shown
      if (sr?.result === 'agrees' && right && mode === 'text') continue;
      const failed = (rd.result?.checks ?? []).filter((c) => !c.ok);
      const what = rd.outcome === 'checked' ? effectText(sr, f?.status) : rd.outcome === 'failed-check' ? 'failed a check: nothing changes' : rd.outcome === 'not-found' ? 'not found: nothing changes' : rd.outcome === 'error' ? `not read: its request failed (${rd.note ?? 'error'})` : rd.note ?? 'not asked';
      rows.push(`| ${rd.fieldId} | ${at ? `${mode === 'image' ? 'image of ' : ''}${r.docs.find((d) => d.docId === at.docId)?.fileName ?? at.docId} p.${at.page}` : '-'} | ${what.replace(/\|/g, '/')} | ${show(engineValue)} | ${show(rd.result?.value)} | ${g ? show(g.value) : '-'} | ${g ? (right ? 'right' : 'WRONG') : 'no answer key'} | ${failed.map((c) => c.text).join('; ').replace(/\|/g, '/').slice(0, 200) || '-'} |`);
    }
    score.seconds = (performance.now() - t0) / 1000;

    const first = run.requests.filter((q) => q.attempt === 1).length;
    L.push('');
    L.push(`Requests sent: ${run.requests.length} (${first} first, ${run.requests.length - first} asked again with the neighbouring pages)${run.progress.stopped ? `; the run stopped early (${run.progress.stopped}${run.progress.message ? `: ${run.progress.message}` : ''})` : ''}. ${o.live ? `Tokens: ${run.progress.inputTokens.toLocaleString('en-IN')} in, ${run.progress.outputTokens.toLocaleString('en-IN')} out; cost by the token counts of the replies ${usd(run.progress.costUsd)}.` : "The stand-in costs nothing; its token counts are not a model's and are not reported."} Time ${score.seconds.toFixed(1)} s.`);
    L.push('');
    const t = (x: Tally) => `${x.right} on right values, ${x.wrong} on wrong values, ${x.noKey} with no answer key`;
    L.push(`Readings (${score.asked.text} asked on text pages, ${score.asked.image} on page images): ${score.read} passed every check, ${score.failedCheck} failed a check, ${score.notFound} not found${!o.live && (score.notFoundNoKey || score.notFoundKeyElsewhere) ? ` (of them ${score.notFoundNoKey} with no answer key and ${score.notFoundKeyElsewhere} whose answer key names another page than the one cited, which the stand-in does not answer)` : ''}${score.errors ? `, ${score.errors} not read: their request failed (${(score.firstError ?? '').replace(/\.\s*$/, '')})` : ''}${score.notAsked ? `, ${score.notAsked} not asked` : ''}.`);
    L.push(`Against the engine's value: agree ${t(score.agree)}; conflicts ${t(score.conflict)}; consistent with fewer digits ${score.fewerDigits}; a disagreement noted only ${t(score.noted)}. Page images: ${score.image.read} compared, ${score.image.agreed} agree, ${score.image.counted} counted as conflicts, ${score.image.backed} backed by the checks, ${score.image.unconfirmed.right + score.image.unconfirmed.wrong + score.image.unconfirmed.noKey} unconfirmed (an exception each). Low-confidence values with an agreeing reading, left to a person: ${score.lowConfidenceAgree}. Confirmed by the reading: ${t(score.confirmed)}.`);
    if (rows.length) {
      L.push('');
      L.push('| Field | Read from | What happened | Engine value | Value read | Answer key | Engine value is | Check that failed |');
      L.push('|---|---|---|---|---|---|---|---|');
      L.push(...rows);
    }
  }
}

/** The third score of every case: the engine alone against the engine with the second readings applied. */
export function secondSummary(scores: { name: string; n: number; second: SecondScore }[], o: AiOptions): string[] {
  const L: string[] = [];
  const all = scores.map((s) => s.second);
  const sum = (f: (a: SecondScore) => number) => all.reduce((a, x) => a + f(x), 0);
  const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : '0.0');
  L.push('## With the single-source critical values read again (second AI reading)');
  L.push('');
  if (o.dry) {
    L.push(`Dry run: nothing was sent. The plan of each case is given with the case below; together about US$${sum((a) => a.estimateUsd ?? 0).toFixed(2)} at most on ${o.model} (an estimate).`);
    return L;
  }
  L.push(`Cases: development data (${scores.length} ${plural(scores.length, 'case', 'cases')}, after fixes). These numbers do not estimate an unseen IPO.`);
  L.push('');
  if (o.live) L.push(`**Reader: the real model (${o.model}, effort ${o.effort}).** Nothing was accepted: a reading only confirms a value, adds a note, or opens a conflict or an exception for a person.`);
  else {
    L.push('**Reader: the stand-in, not a model. Live numbers pending (no API key at hand).**');
    L.push('');
    L.push(
      o.reader === 'key' || o.reader === 'misread'
        ? 'The key stand-in knows the answer key: its agreements and catches are right by construction. They show what the comparison and the checks do with a right reading, not how well a model reads.'
        : o.reader === 'wrong-row'
          ? 'The wrong-row stand-in gives, for every value with no period, a real figure printed within three lines of the right one: every agreement it reaches on such a value would confirm a wrong reading, and every conflict on a right value is a false alarm.'
          : 'The wrong-column stand-in gives, for every value of a period, the figure of the next column of the same row.',
    );
  }
  L.push('');
  L.push('| Case (stand-in) | Gold values | Read again: text, image | Agree: on right, wrong, no key | Conflicts: false alarms, catches, no key | Fewer digits | Not found, failed a check | Images: agreed, counted, backed, unconfirmed | Correct, before and after | Wrong (reliable), before and after |'.replace(' (stand-in)', o.live ? '' : ' (stand-in)'));
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  const row = (name: string, n: number, a: (f: (x: SecondScore) => number) => number) =>
    `| ${name} | ${n} | ${a((x) => x.asked.text)}, ${a((x) => x.asked.image)} | ${a((x) => x.agree.right)}, ${a((x) => x.agree.wrong)}, ${a((x) => x.agree.noKey)} | ${a((x) => x.conflict.right)}, ${a((x) => x.conflict.wrong)}, ${a((x) => x.conflict.noKey)} | ${a((x) => x.fewerDigits)} | ${a((x) => x.notFound)}, ${a((x) => x.failedCheck)} | ${a((x) => x.image.agreed)}, ${a((x) => x.image.counted)}, ${a((x) => x.image.backed)}, ${a((x) => x.image.unconfirmed.right + x.image.unconfirmed.wrong + x.image.unconfirmed.noKey)} | ${a((x) => x.before.correct)} (${pct(a((x) => x.before.correct), n)}%) and ${a((x) => x.counts.correct)} (${pct(a((x) => x.counts.correct), n)}%) | ${a((x) => x.before.wrong)} and ${a((x) => x.counts.wrong)} |`;
  for (const s of scores) L.push(row(s.second.skipped ? `${s.name} (not sent)` : s.name, s.n, (f) => f(s.second)));
  if (scores.length > 1) L.push(row('all', scores.reduce((a, s) => a + s.n, 0), (f) => sum(f)));
  L.push('');
  const wrongBefore = sum((a) => a.before.wrong);
  L.push(`- Values read again: ${sum((a) => a.asked.text + a.asked.image)} of ${sum((a) => a.chosen)} chosen (set ${o.secondSet}), ${sum((a) => a.requests)} requests; ${sum((a) => a.chosenWithKey)} of them have a value in the answer key.${o.live ? '' : ` Not found: ${sum((a) => a.notFound)}, of them ${sum((a) => a.notFoundNoKey)} with no answer key and ${sum((a) => a.notFoundKeyElsewhere)} whose answer key names another page than the one cited (the stand-in answers neither).`}`);
  L.push(`- Catches (a conflict on a value the engine got wrong): ${sum((a) => a.conflict.wrong)} of the ${wrongBefore} gold values that were wrong while presented as reliable before${wrongBefore ? '' : ' (none on these cases: catches are measured on a new case\'s first run)'}. False alarms (a conflict on a right value): ${sum((a) => a.conflict.right)}.`);
  L.push(`- Confirmed by the reading: ${sum((a) => a.confirmed.right)} right, ${sum((a) => a.confirmed.wrong)} wrong, ${sum((a) => a.confirmed.noKey)} with no answer key. Low-confidence values with an agreeing reading, left low-confidence for a person: ${sum((a) => a.lowConfidenceAgree)}.`);
  const imgRead = sum((a) => a.image.read);
  if (!o.live && o.reader === 'misread') {
    const agreed = sum((a) => a.image.agreed);
    const finer = sum((a) => a.image.agreedFiner);
    L.push(`- Misreading stand-in (images): ${imgRead} read, counted ${sum((a) => a.image.counted)} (expected 0), agreed ${agreed} (expected 0${agreed ? `, except where the changed digit is below the engine's figure: ${finer} of the ${agreed} agreements gave more digits than the engine's figure, which their misread figure still rounds to` : ''}), backed by the checks ${sum((a) => a.image.backed)}, unconfirmed ${sum((a) => a.image.unconfirmed.right + a.image.unconfirmed.wrong + a.image.unconfirmed.noKey)} (an exception each, on a right value).`);
  }
  const errors = sum((a) => a.errors);
  if (errors) L.push(`- Readings whose request failed: ${errors} (the first error: ${(all.find((a) => a.firstError)?.firstError ?? '').replace(/\.\s*$/, '')}).`);
  const skipped = scores.filter((s) => s.second.skipped);
  if (skipped.length) L.push(`- Scored by the engine alone: ${skipped.map((s) => `${s.name} (${s.second.skipped})`).join('; ')}.`);
  if (o.live) L.push(`- Cost by the token counts of the replies: US$${sum((a) => a.costUsd ?? 0).toFixed(2)} (limit US$${o.limitUsd.toFixed(2)}).`);
  else L.push(`- A live run of the same plan is estimated at about US$${sum((a) => a.firstUsd ?? 0).toFixed(2)} for the first requests and US$${sum((a) => a.estimateUsd ?? 0).toFixed(2)} at most at list prices (an estimate: page sizes at three characters a token, a page image as ${TILES} tiles of at most ${TILE_TOKENS.toLocaleString('en-IN')} tokens each, the most a tile is rendered at).`);
  return L;
}
