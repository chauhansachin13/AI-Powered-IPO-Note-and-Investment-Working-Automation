// Live check of the language model features against a real model, with your own API key.
//
//   npm run eval:ai                         asks for the key (typed input is hidden)
//   ANTHROPIC_API_KEY=... npm run eval:ai   takes the key from the environment
//   npm run eval:ai -- --dry-run            shows the plan and the cost estimate, sends nothing
//
// Options: --model <id> (default claude-opus-5-5), --effort low|medium|high|xhigh|max (default
// medium, as in the app), --base-url <url> (a bank gateway), --yes (no confirmation prompt),
// --only ask|find|draft, --out <file> (also write the report), --replies <file>
// (also write each reply as received: its text, citations, model and token counts),
// --case <name> (run on data/cases/<name>.case.json and data/gold/<name>.json instead of the
// reference case; the questions for it are in CASE_ASK below), --resume <replies file> (finish a
// run that was cut off: each request that has a reply in the file, saved by --replies in an earlier
// run of the same case and model, is scored from that reply and not sent again; the others are sent),
// --item <task:item> (send only this request; repeat it for more: "find:cap.preIssueShares",
// "ask:price band" for the question with those words, "draft:Valuation"; each must name one request),
// --find-missing (with --case: the Find task looks up every gold value the engine left empty in
// that case, in place of the fixed sample of fields; this is the lookup used the way an analyst
// would use it on a new IPO, on the values the rules did not read).
//
// It runs the same code the app runs (callClaude, askDocuments, findFieldValue, draftNarrative) on
// the case's public pages, and scores the answers against the hand-checked gold values:
//   Ask    the answer must be verified (every quote on its page, every figure in a quote) and
//          contain the expected figures
//   Find   the field is treated as missing; the proposed value must be verified and equal the gold value
//   Draft  every figure in the drafted narrative must be one of the section's facts
// The key is used only for these requests: it is not printed, logged or written anywhere.

import fs from 'node:fs';
import path from 'node:path';
import { runCase, type CaseData } from '../engine/pipeline';
import { AccessIndex } from '../engine/security/access';
import { AI_DEFAULTS, AI_EFFORTS, AiError, type AiCall, type AiEffort, type AiReply, callClaude, modelName } from '../engine/ai/claude';
import { buildCorpus, buildPagesFile, type PagesFile } from '../engine/ai/corpus';
import { ASK_SYSTEM, CaseCorpus, DRAFT_SYSTEM, FIND_SYSTEM, askDocuments, draftAllowed, draftInput, draftNarrative, draftPrompt, findFieldValue, findPrompt } from '../engine/ai/tasks';
import { canonicalFigure, figuresIn } from '../engine/ai/text';
import { FIELD_MAP, splitFieldId } from '../engine/catalog/fields';
import type { FieldRecord, FieldValue } from '../engine/types';
import { REPO_ROOT, terminateOcr, useNodePlatform } from './nodePlatform';
import { buildCaseData } from './buildCase';
import { type CheckTask, pickItems } from './pickItems';

/** Published list prices in US$ per million tokens (input, output). Other models: pass --price-in and --price-out. */
const PRICES: Record<string, [number, number]> = { 'claude-opus-5-5': [4, 20] };

interface AskItem {
  question: string;
  /** figures that must appear in the answer, as printed; "a|b" is met by either (two figures printed for the same item) */
  figures: string[];
  /** text that must appear in the answer */
  text?: RegExp;
}

const ASK: AskItem[] = [
  { question: 'What is the price band of the offer?', figures: ['665', '700'] },
  { question: 'What is the minimum bid lot, in equity shares?', figures: ['21'] },
  { question: 'What were the revenue from operations and the restated profit for the year in fiscal 2026?', figures: ['3,626.48', '508.80'] },
  { question: 'At what price were equity shares allocated to anchor investors?', figures: ['700'] },
  { question: 'What is the face value of each equity share?', figures: ['2'] },
  { question: 'What is the long-term credit rating of the company and its outlook?', figures: [], text: /BBB\+/ },
];

const LEADS_Q = 'Who are the book running lead managers and the registrar to the offer?';

/**
 * Questions for the cases that were not used to build the engine (round E). The expected figures
 * are the hand-checked gold values as the documents print them, written before the first run.
 * Matangi Rubber and A J Packaging disclose no credit rating, so they are asked about the lead
 * managers and the registrar instead; Swara Baby Products is asked both.
 */
const CASE_ASK: Record<string, AskItem[]> = {
  matangi: [
    { question: 'What is the price band of the offer?', figures: ['163', '172'] },
    { question: 'What is the minimum bid lot, in equity shares?', figures: ['87'] },
    // the profit for the year, or the part of it that belongs to the owners of the parent
    { question: 'What were the revenue from operations and the restated profit for the year in fiscal 2026?', figures: ['12,975.96', '2,232.98|2,181.84'] },
    { question: 'At what price were equity shares allocated to anchor investors?', figures: ['172'] },
    { question: 'What is the face value of each equity share?', figures: ['10'] },
    { question: LEADS_Q, figures: [], text: /^(?=[\s\S]*Sarthi Capital)(?=[\s\S]*Bigshare)/i },
  ],
  swara: [
    { question: 'What is the price band of the offer?', figures: ['105', '111'] },
    { question: 'What is the minimum bid lot, in equity shares?', figures: ['135'] },
    { question: 'What were the revenue from operations and the restated profit for the year in fiscal 2026?', figures: ['11,639.00', '955.89'] },
    { question: 'At what price were equity shares allocated to anchor investors?', figures: ['111'] },
    { question: 'What is the face value of each equity share?', figures: ['2'] },
    { question: 'What is the long-term credit rating of the company and its outlook?', figures: [], text: /^(?=[\s\S]*(?<![A-Za-z])A-(?![A-Za-z0-9]))(?=[\s\S]*Stable)/ },
    { question: LEADS_Q, figures: [], text: /^(?=[\s\S]*JM Financial)(?=[\s\S]*Avendus)(?=[\s\S]*MUFG Intime)/i },
  ],
  ajpack: [
    { question: 'What is the price band of the offer?', figures: ['175', '180'] },
    // an SME issue: the lot is 800 shares and the smallest bid is two lots (1,600 shares)
    { question: 'What is the minimum bid lot, in equity shares?', figures: ['800|1,600'] },
    { question: 'What were the revenue from operations and the restated profit for the year in fiscal 2026?', figures: ['22,303.06', '791.12'] },
    { question: 'At what price were equity shares allocated to anchor investors?', figures: ['180'] },
    { question: 'What is the face value of each equity share?', figures: ['10'] },
    { question: LEADS_Q, figures: [], text: /^(?=[\s\S]*D\s*&\s*A Financial)(?=[\s\S]*MUFG Intime)/i },
  ],
};

/** Gold fields the finder is asked for, as if the extractors had not found them. */
const FIND = ['issue.priceBandHigh', 'issue.lotSize', 'issue.faceValue', 'fin.revenue@FY2026', 'fin.pat@FY2026', 'fin.epsDiluted@FY2026', 'cap.preIssueShares', 'anchor.price', 'issue.openDate', 'val.peerPeAvg'];

/** Note sections drafted (only if every fact in them is public). */
const DRAFT = ['issue', 'valuation'];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
/** Every value of an option given more than once (--item a --item b). */
function argAll(name: string): string[] {
  return process.argv.flatMap((a, i) => (a === `--${name}` && i + 1 < process.argv.length ? [process.argv[i + 1]] : []));
}

/** Read a line from the terminal without echoing it. */
function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';
    const finish = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stderr.write('\n');
      if (err) reject(err);
      else resolve(buf.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003' || ch === '\u0004') return finish(new Error('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function askLine(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (d) => {
      process.stdin.pause();
      resolve(String(d).trim());
    });
  });
}

function sameValue(id: string, v: FieldValue, want: unknown): boolean {
  if (typeof want === 'number') {
    if (typeof v !== 'number') return false;
    const def = FIELD_MAP[id.split('@')[0]];
    if (Math.abs(v - want) <= Math.max(1e-9, Math.abs(want) * 1e-9)) return true;
    if (def?.absTolerance !== undefined && Math.abs(v - want) <= def.absTolerance + 1e-12) return true;
    return def?.tolerance !== undefined && Math.abs(v - want) <= Math.abs(want) * def.tolerance;
  }
  if (typeof want === 'string') return typeof v === 'string' && (/^\d{4}-\d{2}-\d{2}$/.test(want) ? v.slice(0, 10) === want : v.trim().toLowerCase() === want.trim().toLowerCase());
  return false;
}

interface GoldValue {
  id: string;
  value: unknown;
  /** other figures printed for the same item, accepted as the holdout scorer accepts them */
  accept?: unknown[];
  file: string;
  page: number;
}

/** A reply as --replies saves it (the requested model is the file's model). */
type SavedReply = Omit<AiReply, 'requestedModel'>;
/** The --replies file. Files written before --resume was added have no effort or case. */
interface RepliesFile {
  model: string;
  effort?: AiEffort;
  case?: string | null;
  host: string;
  replies: { task: string; item: string; reused?: true; reply: SavedReply }[];
}

const show = (v: unknown) => (v === null || v === undefined ? '-' : typeof v === 'number' ? v.toLocaleString('en-IN') : String(v));
const money = (usd: number) => `US$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
const tokensOf = (chars: number) => Math.ceil(chars / 3.5);

async function main() {
  const model = arg('model') ?? AI_DEFAULTS.model;
  const effort = (arg('effort') ?? 'medium') as AiEffort;
  if (!AI_EFFORTS.includes(effort)) throw new Error(`--effort takes one of ${AI_EFFORTS.join(', ')}`);
  const baseUrl = (arg('base-url') ?? AI_DEFAULTS.baseUrl).replace(/\/+$/, '');
  const only = arg('only');
  const dry = flag('dry-run');
  const price: [number, number] | null = arg('price-in') && arg('price-out') ? [Number(arg('price-in')), Number(arg('price-out'))] : PRICES[model] ?? null;

  let host: URL;
  try {
    host = new URL(baseUrl);
  } catch {
    throw new Error(`Not a valid base URL: ${baseUrl}`);
  }
  // the key travels in a header: never over plain http, except to this machine (a local stand-in)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
  if (host.protocol !== 'https:' && !local) throw new Error(`Refusing to send an API key over ${host.protocol} to ${host.host}. Use an https:// address.`);

  const caseName = arg('case');
  let data: CaseData;
  let pagesFile: PagesFile;
  let asks = ASK;
  if (caseName) {
    // a case from its manifest: the documents are parsed (or read from the parse cache) and the
    // page file is built the way scripts/prepare-web-case.ts builds it for the app
    if (!/^[a-z0-9-]+$/.test(caseName)) throw new Error(`--case takes a case name such as matangi, not ${caseName}`);
    if (!CASE_ASK[caseName] && (!only || only === 'ask')) throw new Error(`No questions are set for ${caseName}: add them to CASE_ASK first, from its gold values (or run one task with --only find or --only draft).`);
    asks = CASE_ASK[caseName] ?? [];
    useNodePlatform();
    const built = await buildCaseData(path.join(REPO_ROOT, `data/cases/${caseName}.case.json`), (s) => (s.startsWith('  OCR') ? undefined : console.error(s)));
    data = built.data;
    pagesFile = buildPagesFile(built.data.docs, built.parsed);
    await terminateOcr();
  } else {
    // the reference case and its public pages, exactly as the app loads them
    data = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'public/cases/tonbo/case.json'), 'utf8')) as CaseData;
    pagesFile = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'public/cases/tonbo/pages.json'), 'utf8')) as PagesFile;
  }
  const result = runCase(data);
  const corpus = new CaseCorpus(buildCorpus(pagesFile, result.docs, result.state.excludedDocIds), result.docs);
  const gold = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `data/gold/${caseName ?? 'tonbo'}.json`), 'utf8')) as { fields: GoldValue[] };
  const goldOf = (id: string) => gold.fields.find((g) => g.id === id);
  const idx = new AccessIndex(result);

  // --find-missing: every gold value the engine left empty (a table or a list is not looked up)
  const findMissing = flag('find-missing');
  if (findMissing && !caseName) throw new Error('--find-missing needs --case <name>');
  const findIds = findMissing
    ? gold.fields
        .filter((g) => {
          const def = FIELD_MAP[splitFieldId(g.id).key];
          const f = result.fields[g.id];
          return !!def && def.unit !== 'TABLE' && def.unit !== 'LIST' && (!f || f.value === null || f.status === 'missing');
        })
        .map((g) => g.id)
    : FIND;
  const findFields: FieldRecord[] = [];
  const notInGold: string[] = [];
  // fields the extractors did not even create (no financial statement period was read, so there is
  // no FY2026 record): built empty, the way the engine builds a missing field, and named in the report
  const builtEmpty: string[] = [];
  for (const id of findIds) {
    let f = result.fields[id];
    const { key, period } = splitFieldId(id);
    const def = FIELD_MAP[key];
    if (!f && caseName && def && goldOf(id)) {
      f = { id, fieldKey: def.key, label: def.label, group: def.group, period, value: null, unit: def.unit, status: 'missing', validation: { status: 'pass', messages: [] }, confidence: 0, mandatory: def.mandatory, primary: null, candidates: [], conflict: null, override: null, stale: null, changeable: def.changeable, confidentiality: def.confidentiality ?? 'PUBLIC', setAside: [], notes: [], applicability: null } as FieldRecord;
      builtEmpty.push(id);
    }
    if (!f) throw new Error(`Test set: ${id} is not a field of the case`);
    // a field the case does not have (no listed peers, say) has no gold value and is not asked for
    if (!goldOf(id)) {
      if (!caseName) throw new Error(`Test set: ${id} is not a field with a gold value`);
      notInGold.push(id);
      continue;
    }
    // as if the extractors had found nothing: no candidates, no value
    findFields.push({ ...f, status: 'missing', value: null, candidates: [], primary: null } as FieldRecord);
  }
  const siblingsOf = (f: FieldRecord) => Object.values(result.fields).filter((s) => s.fieldKey === f.fieldKey && s.id !== f.id);
  const sections = result.note.sections.filter((s) => DRAFT.includes(s.id) && draftAllowed(s, idx));

  // --resume: replies an earlier run received, by task and item. Each task makes one request per
  // item, and the pages sent for it are found the same way each time, so a saved reply is scored
  // exactly as it was when it came in.
  const resumeFile = arg('resume');
  const saved = new Map<string, SavedReply[]>();
  if (resumeFile) {
    const prev = JSON.parse(fs.readFileSync(path.resolve(REPO_ROOT, resumeFile), 'utf8')) as RepliesFile;
    if (prev.model !== model) throw new Error(`${resumeFile} holds replies from ${prev.model}, not ${model}.`);
    if (prev.effort && prev.effort !== effort) throw new Error(`${resumeFile} holds replies at effort ${prev.effort}, not ${effort}.`);
    if (prev.case !== undefined && prev.case !== (caseName ?? null)) throw new Error(`${resumeFile} holds replies for ${prev.case ?? 'the reference case'}.`);
    for (const r of prev.replies) {
      const k = `${r.task}\n${r.item}`;
      saved.set(k, [...(saved.get(k) ?? []), r.reply]);
    }
  }
  const isSaved = (task: string, item: string) => (saved.get(`${task}\n${item}`)?.length ?? 0) > 0;

  // the plan and its cost, worked out from the requests that will be sent
  const run = { ask: !only || only === 'ask', find: !only || only === 'find', draft: !only || only === 'draft' };
  // --item: only the requests named are sent (and scored)
  const plan = [
    ...(run.ask ? asks.map((a) => ({ task: 'ask' as const, item: a.question })) : []),
    ...(run.find ? findFields.map((f) => ({ task: 'find' as const, item: f.id })) : []),
    ...(run.draft ? sections.map((s) => ({ task: 'draft' as const, item: s.title })) : []),
  ];
  const picked = pickItems(argAll('item'), plan);
  const wanted = (task: CheckTask, item: string) => !picked || picked.has(`${task}\n${item}`);
  if (picked) {
    run.ask &&= plan.some((p) => p.task === 'ask' && wanted('ask', p.item));
    run.find &&= plan.some((p) => p.task === 'find' && wanted('find', p.item));
    run.draft &&= plan.some((p) => p.task === 'draft' && wanted('draft', p.item));
  }
  const askItems = asks.filter((a) => wanted('ask', a.question));
  const findItems = findFields.filter((f) => wanted('find', f.id));
  const draftItems = sections.filter((s) => wanted('draft', s.title));
  let inChars = 0;
  let calls = 0;
  let toReuse = 0;
  if (run.ask)
    for (const a of askItems) {
      if (isSaved('ask', a.question)) {
        toReuse++;
        continue;
      }
      const { pages } = corpus.search(a.question, 10);
      inChars += ASK_SYSTEM.length + a.question.length + pages.reduce((n, p) => n + p.text.length + 200, 0);
      calls++;
    }
  if (run.find)
    for (const f of findItems) {
      if (isSaved('find', f.id)) {
        toReuse++;
        continue;
      }
      const { pages } = corpus.search(`${f.label} ${f.period ?? ''}`, 6);
      inChars += FIND_SYSTEM.length + findPrompt(f).length + pages.reduce((n, p) => n + p.text.length + 200, 0);
      calls++;
    }
  if (run.draft)
    for (const s of draftItems) {
      if (isSaved('draft', s.title)) {
        toReuse++;
        continue;
      }
      inChars += DRAFT_SYSTEM.length + draftPrompt(draftInput(s)).length;
      calls++;
    }
  const inTok = tokensOf(inChars);
  // output includes the model's thinking (adaptive): allow 400 to 4,000 tokens a call at medium
  // effort, and up to four times that at the higher levels
  const thinkMax = { low: 4000, medium: 4000, high: 8000, xhigh: 12000, max: 16000 }[effort];
  const est = price ? [(inTok * price[0] + calls * 400 * price[1]) / 1e6, (inTok * 1.2 * price[0] + calls * thinkMax * price[1]) / 1e6] : null;
  console.error(`Live model check: ${modelName(model)} (${model}), effort ${effort}, at ${host.host}`);
  if (notInGold.length) console.error(`Not asked to find (no gold value for this case): ${notInGold.join(', ')}.`);
  if (builtEmpty.length) console.error(`Not created by the extractors, asked for as empty fields: ${builtEmpty.join(', ')}.`);
  console.error(`Requests: ${run.ask ? askItems.length : 0} questions, ${run.find ? findItems.length : 0} value searches, ${run.draft ? draftItems.length : 0} section drafts (${calls + toReuse} in all), about ${inTok.toLocaleString('en-IN')} input tokens.`);
  if (picked) console.error(`Only the requests named by --item: ${[...picked].map((k) => k.replace('\n', ': ')).join('; ')}.`);
  if (resumeFile) console.error(`Resuming from ${resumeFile}: ${toReuse} have a saved reply and are not sent again; ${calls} will be sent.`);
  console.error(est ? `Estimated cost: ${money(est[0])} to ${money(est[1])} at list prices (US$${price![0]} / US$${price![1]} per million input / output tokens).` : `No price known for ${model}; token counts are reported after the run (pass --price-in and --price-out for a cost).`);
  if (dry) return;

  let key = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
  if (!key && calls > 0) {
    if (!process.stdin.isTTY) throw new Error('No API key: set ANTHROPIC_API_KEY, or run this in a terminal to type it.');
    key = await askHidden('API key (input hidden): ');
    if (!key) throw new Error('No API key entered.');
  }
  if (!flag('yes') && calls > 0) {
    if (!process.stdin.isTTY) throw new Error('Pass --yes to run without a terminal (the run is billed to your key).');
    const ok = await askLine('Send these requests? [y/N] ');
    if (!/^y(es)?$/i.test(ok)) {
      console.error('Nothing sent.');
      return;
    }
  }

  // The SDK adds headers listed in ANTHROPIC_CUSTOM_HEADERS to every request. This check sends what
  // the app sends: the key given here and the standard headers, nothing else from the environment.
  delete process.env.ANTHROPIC_CUSTOM_HEADERS;
  delete process.env.ANTHROPIC_AUTH_TOKEN;

  const usage = { input: 0, output: 0 };
  const reused = { count: 0, input: 0, output: 0 };
  const models = new Set<string>();
  const settings = { baseUrl, model, apiKey: key, effort };
  // each reply as received (or reused, with --resume), for --replies (the key is not part of it)
  const replies: RepliesFile['replies'] = [];
  let current = { task: '', item: '' };
  // requests sent in this run that came back (a reused reply is not one)
  let answered = 0;
  const call: AiCall = async (req) => {
    const kept = saved.get(`${current.task}\n${current.item}`)?.shift();
    if (kept) {
      reused.count++;
      reused.input += kept.usage.inputTokens;
      reused.output += kept.usage.outputTokens;
      models.add(kept.fallback ? `${kept.model} (fallback)` : kept.model);
      replies.push({ ...current, reused: true, reply: kept });
      return { ...kept, requestedModel: model };
    }
    const r: AiReply = await callClaude(settings, req);
    answered++;
    usage.input += r.usage.inputTokens;
    usage.output += r.usage.outputTokens;
    models.add(r.fallback ? `${r.model} (fallback)` : r.model);
    replies.push({ ...current, reply: { blocks: r.blocks, text: r.text, model: r.model, fallback: r.fallback, stopReason: r.stopReason, usage: r.usage } });
    return r;
  };
  key = '';

  const L: string[] = [];
  const started = Date.now();
  L.push(`# Live model check: ${modelName(model)}, effort ${effort}`);
  L.push('');
  L.push(`Run by \`npm run eval:ai${caseName ? ` -- --case ${caseName}` : ''}\` on ${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })} against ${host.host}, on ${caseName ? `the public pages of ${data.title}` : "the reference case's public pages"} (${corpus.pages.length} pages), with adaptive thinking at effort ${effort}.`);
  if (findMissing) L.push('', `Find was asked for every hand-checked value the engine left empty in this case (\`--find-missing\`): ${findFields.length} ${findFields.length === 1 ? 'value' : 'values'}.`);
  if (notInGold.length) L.push('', `Not asked to find, because the case has no such value: ${notInGold.join(', ')}.`);
  if (builtEmpty.length) L.push('', `The extractors did not create these fields at all (no financial statement period was read), so they were asked for as empty fields, built the way the engine builds a missing field: ${builtEmpty.join(', ')}.`);
  if (picked) L.push('', `Only ${picked.size === 1 ? 'this request was' : `these ${picked.size} requests were`} sent (\`--item\`), from the ${plan.length} of a full run: ${[...picked].map((k) => k.replace('\n', ': ')).join('; ')}.`);
  if (resumeFile) L.push('', `Resumed from \`${resumeFile}\`: ${toReuse} ${toReuse === 1 ? 'request has' : 'requests have'} a reply received by the earlier run, which is scored here from that file and was not sent again (marked "reused" in the replies file); the other ${calls} ${calls === 1 ? 'request is' : 'requests are'} sent in this run.`);
  L.push('');
  const tally = { ask: [0, 0], find: [0, 0], draft: [0, 0] };
  const failures: string[] = [];
  let stopped: string | null = null;
  const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (e) {
      const msg = e instanceof AiError ? `${e.kind}: ${e.message}` : String((e as Error)?.message ?? e);
      failures.push(`${what}: ${msg}`);
      console.error(`  failed: ${msg}`);
      // A bad key or address fails every request the same way, so the run stops when the first
      // request sent fails so. Once a request has gone through, the same error is a passing fault (a
      // dropped connection): it is recorded and the run goes on, and the report is written either way.
      if (!answered && e instanceof AiError && ['auth', 'permission', 'not-found', 'connection', 'no-key'].includes(e.kind)) stopped = e.message;
      return null;
    }
  };

  if (run.ask) {
    L.push('## Ask the documents');
    L.push('');
    L.push('| Question | Verified | Expected figures present | Pass | Answer (start) |');
    L.push('|---|---|---|---|---|');
    for (const a of askItems) {
      if (stopped) break;
      console.error(`Ask: ${a.question}`);
      current = { task: 'ask', item: a.question };
      const r = await attempt(a.question, () => askDocuments(corpus, a.question, call));
      tally.ask[1]++;
      if (!r) {
        L.push(`| ${a.question} | error | - | no | - |`);
        continue;
      }
      const text = r.blocks.map((b) => b.text).join('');
      const have = new Set(figuresIn(text).map((f) => f.canon));
      const missing = a.figures.filter((f) => !f.split('|').some((x) => have.has(canonicalFigure(x))));
      const textOk = !a.text || a.text.test(text);
      const pass = r.verified && !missing.length && textOk;
      if (pass) tally.ask[0]++;
      const unsupported = r.figures.filter((f) => !f.found).map((f) => f.figure);
      L.push(`| ${a.question} | ${r.verified ? 'yes' : `no (${r.sources.length ? `${r.sources.filter((s) => !s.found).length} quotes not on page` : 'no citation'}, ${unsupported.length ? `figures in no quote: ${unsupported.join(', ')}` : 'every figure in a quote'})`} | ${missing.length || !textOk ? `missing ${[...missing, ...(textOk ? [] : [String(a.text)])].join(', ')}` : 'yes'} | ${pass ? 'yes' : 'no'} | ${text.replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 140)} |`);
    }
    L.push('');
  }

  if (run.find) {
    L.push('## Find a missing value');
    L.push('');
    L.push('| Field | Gold | Proposed | Verified | Pass | Checks failed |');
    L.push('|---|---|---|---|---|---|');
    for (const f of findItems) {
      if (stopped) break;
      console.error(`Find: ${f.id}`);
      current = { task: 'find', item: f.id };
      const r = await attempt(f.id, () => findFieldValue(corpus, f, siblingsOf(f), call));
      tally.find[1]++;
      const g = goldOf(f.id)!;
      const want = g.value;
      if (!r) {
        L.push(`| ${f.id} | ${show(want)} | error | - | no | - |`);
        continue;
      }
      const correct = r.found && [want, ...(g.accept ?? [])].some((w) => sameValue(f.id, r.value, w));
      const pass = correct && r.verified;
      if (pass) tally.find[0]++;
      L.push(`| ${f.id} | ${show(want)} | ${r.found ? `${show(r.value)}${r.printed ? ` (printed ${r.printed})` : ''}` : 'not found'} | ${r.verified ? 'yes' : 'no'} | ${pass ? 'yes' : correct ? 'no (right value, check failed)' : 'no'} | ${r.checks.filter((c) => !c.ok).map((c) => c.text).join('; ').replace(/\|/g, '/') || '-'} |`);
    }
    L.push('');
  }

  if (run.draft) {
    L.push('## Draft a section narrative');
    L.push('');
    L.push('| Section | Figures | Unsupported figures | Pass |');
    L.push('|---|---|---|---|');
    for (const s of draftItems) {
      if (stopped) break;
      console.error(`Draft: ${s.title}`);
      current = { task: 'draft', item: s.title };
      const r = await attempt(s.title, () => draftNarrative(draftInput(s), call));
      tally.draft[1]++;
      if (!r) {
        L.push(`| ${s.title} | error | - | no |`);
        continue;
      }
      if (r.verified) tally.draft[0]++;
      L.push(`| ${s.title} | ${r.figures.length} | ${r.figures.filter((x) => !x.found).map((x) => x.figure).join(', ') || 'none'} | ${r.verified ? 'yes' : 'no'} |`);
    }
    L.push('');
  }

  const costOf = (u: { input: number; output: number }) => (price ? (u.input * price[0] + u.output * price[1]) / 1e6 : null);
  const cost = costOf(usage);
  L.push('## Summary');
  L.push('');
  if (run.ask) L.push(`- Ask: ${tally.ask[0]}/${tally.ask[1]} answers verified and complete.`);
  if (run.find) L.push(`- Find: ${tally.find[0]}/${tally.find[1]} values proposed correctly and verified.`);
  if (run.draft) L.push(`- Draft: ${tally.draft[0]}/${tally.draft[1]} narratives with every figure from the section's facts.`);
  L.push(`- Model that answered: ${[...models].join(', ') || '-'}. Tokens${resumeFile ? ' of the requests sent in this run' : ''}: ${usage.input.toLocaleString('en-IN')} input, ${usage.output.toLocaleString('en-IN')} output (output includes thinking).${cost !== null ? ` Cost at list prices: ${money(cost)}.` : ''} Time: ${((Date.now() - started) / 1000).toFixed(0)} s.`);
  if (reused.count) {
    const both = { input: usage.input + reused.input, output: usage.output + reused.output };
    const rc = costOf(reused);
    const bc = costOf(both);
    L.push(`- Reused replies (${reused.count}, received and paid for in the earlier run): ${reused.input.toLocaleString('en-IN')} input, ${reused.output.toLocaleString('en-IN')} output tokens${rc !== null ? `, ${money(rc)}` : ''}. All replies scored here: ${both.input.toLocaleString('en-IN')} input, ${both.output.toLocaleString('en-IN')} output tokens${bc !== null ? `, ${money(bc)} at list prices` : ''}.`);
  }
  if (failures.length) L.push(`- Requests that failed: ${failures.length} (${failures.join('; ')}).`);
  if (stopped) L.push(`- Stopped at the first request sent, which failed: ${stopped} Nothing more was sent.`);
  L.push('');
  const report = L.join('\n');
  process.stdout.write(report + '\n');
  const out = arg('out');
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(REPO_ROOT, out)), { recursive: true });
    fs.writeFileSync(path.resolve(REPO_ROOT, out), report + '\n');
    console.error(`wrote ${out}`);
  }
  const repliesOut = arg('replies');
  if (repliesOut) {
    fs.mkdirSync(path.dirname(path.resolve(REPO_ROOT, repliesOut)), { recursive: true });
    const file: RepliesFile = { model, effort, case: caseName ?? null, host: host.host, replies };
    fs.writeFileSync(path.resolve(REPO_ROOT, repliesOut), JSON.stringify(file, null, 1) + '\n');
    console.error(`wrote ${repliesOut}`);
  }
  const total = (run.ask ? tally.ask[1] : 0) + (run.find ? tally.find[1] : 0) + (run.draft ? tally.draft[1] : 0);
  const passed = (run.ask ? tally.ask[0] : 0) + (run.find ? tally.find[0] : 0) + (run.draft ? tally.draft[0] : 0);
  process.exitCode = stopped ? 2 : passed === total ? 0 : 1;
}

main().catch((e) => {
  console.error(e instanceof AiError ? `Stopped: ${e.message}` : `Stopped: ${(e as Error)?.message ?? e}`);
  process.exitCode = 2;
});
