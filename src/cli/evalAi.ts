// Live check of the language model features against a real model, with your own API key.
//
//   npm run eval:ai                         asks for the key (typed input is hidden)
//   ANTHROPIC_API_KEY=... npm run eval:ai   takes the key from the environment
//   npm run eval:ai -- --dry-run            shows the plan and the cost estimate, sends nothing
//
// Options: --model <id> (default claude-opus-5-5), --effort low|medium|high|xhigh|max (default
// medium, as in the app), --base-url <url> (a bank gateway), --yes (no confirmation prompt),
// --only ask|find|draft, --out <file> (also write the report), --replies <file>
// (also write each reply as received: its text, citations, model and token counts).
//
// It runs the same code the app runs (callClaude, askDocuments, findFieldValue, draftNarrative) on
// the reference case's public pages, and scores the answers against the hand-checked gold values:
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
import { buildCorpus, type PagesFile } from '../engine/ai/corpus';
import { ASK_SYSTEM, CaseCorpus, DRAFT_SYSTEM, FIND_SYSTEM, askDocuments, draftAllowed, draftInput, draftNarrative, draftPrompt, findFieldValue, findPrompt } from '../engine/ai/tasks';
import { canonicalFigure, figuresIn } from '../engine/ai/text';
import { FIELD_MAP } from '../engine/catalog/fields';
import type { FieldRecord, FieldValue } from '../engine/types';
import { REPO_ROOT } from './nodePlatform';

/** Published list prices in US$ per million tokens (input, output). Other models: pass --price-in and --price-out. */
const PRICES: Record<string, [number, number]> = { 'claude-opus-5-5': [4, 20] };

interface AskItem {
  question: string;
  /** figures that must appear in the answer, as printed */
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

/** Gold fields the finder is asked for, as if the extractors had not found them. */
const FIND = ['issue.priceBandHigh', 'issue.lotSize', 'issue.faceValue', 'fin.revenue@FY2026', 'fin.pat@FY2026', 'fin.epsDiluted@FY2026', 'cap.preIssueShares', 'anchor.price', 'issue.openDate', 'val.peerPeAvg'];

/** Note sections drafted (only if every fact in them is public). */
const DRAFT = ['issue', 'valuation'];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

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

  // the reference case and its public pages, exactly as the app loads them
  const data = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'public/cases/tonbo/case.json'), 'utf8')) as CaseData;
  const result = runCase(data);
  const pagesFile = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'public/cases/tonbo/pages.json'), 'utf8')) as PagesFile;
  const corpus = new CaseCorpus(buildCorpus(pagesFile, result.docs, result.state.excludedDocIds), result.docs);
  const gold = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/gold/tonbo.json'), 'utf8')) as { fields: { id: string; value: unknown; file: string; page: number }[] };
  const goldOf = (id: string) => gold.fields.find((g) => g.id === id);
  const idx = new AccessIndex(result);

  const findFields: FieldRecord[] = [];
  for (const id of FIND) {
    const f = result.fields[id];
    if (!f || !goldOf(id)) throw new Error(`Test set: ${id} is not a field with a gold value`);
    // as if the extractors had found nothing: no candidates, no value
    findFields.push({ ...f, status: 'missing', value: null, candidates: [], primary: null } as FieldRecord);
  }
  const siblingsOf = (f: FieldRecord) => Object.values(result.fields).filter((s) => s.fieldKey === f.fieldKey && s.id !== f.id);
  const sections = result.note.sections.filter((s) => DRAFT.includes(s.id) && draftAllowed(s, idx));

  // the plan and its cost, worked out from the requests that will be sent
  const run = { ask: !only || only === 'ask', find: !only || only === 'find', draft: !only || only === 'draft' };
  let inChars = 0;
  let calls = 0;
  if (run.ask)
    for (const a of ASK) {
      const { pages } = corpus.search(a.question, 10);
      inChars += ASK_SYSTEM.length + a.question.length + pages.reduce((n, p) => n + p.text.length + 200, 0);
      calls++;
    }
  if (run.find)
    for (const f of findFields) {
      const { pages } = corpus.search(`${f.label} ${f.period ?? ''}`, 6);
      inChars += FIND_SYSTEM.length + findPrompt(f).length + pages.reduce((n, p) => n + p.text.length + 200, 0);
      calls++;
    }
  if (run.draft)
    for (const s of sections) {
      inChars += DRAFT_SYSTEM.length + draftPrompt(draftInput(s)).length;
      calls++;
    }
  const inTok = tokensOf(inChars);
  // output includes the model's thinking (adaptive): allow 400 to 4,000 tokens a call at medium
  // effort, and up to four times that at the higher levels
  const thinkMax = { low: 4000, medium: 4000, high: 8000, xhigh: 12000, max: 16000 }[effort];
  const est = price ? [(inTok * price[0] + calls * 400 * price[1]) / 1e6, (inTok * 1.2 * price[0] + calls * thinkMax * price[1]) / 1e6] : null;
  console.error(`Live model check: ${modelName(model)} (${model}), effort ${effort}, at ${host.host}`);
  console.error(`Requests: ${run.ask ? ASK.length : 0} questions, ${run.find ? findFields.length : 0} value searches, ${run.draft ? sections.length : 0} section drafts (${calls} in all), about ${inTok.toLocaleString('en-IN')} input tokens.`);
  console.error(est ? `Estimated cost: ${money(est[0])} to ${money(est[1])} at list prices (US$${price![0]} / US$${price![1]} per million input / output tokens).` : `No price known for ${model}; token counts are reported after the run (pass --price-in and --price-out for a cost).`);
  if (dry) return;

  let key = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
  if (!key) {
    if (!process.stdin.isTTY) throw new Error('No API key: set ANTHROPIC_API_KEY, or run this in a terminal to type it.');
    key = await askHidden('API key (input hidden): ');
    if (!key) throw new Error('No API key entered.');
  }
  if (!flag('yes')) {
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
  const models = new Set<string>();
  const settings = { baseUrl, model, apiKey: key, effort };
  // each reply as received, for --replies (the key is not part of it)
  const replies: { task: string; item: string; reply: Omit<AiReply, 'requestedModel'> }[] = [];
  let current = { task: '', item: '' };
  const call: AiCall = async (req) => {
    const r: AiReply = await callClaude(settings, req);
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
  L.push(`Run by \`npm run eval:ai\` on ${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })} against ${host.host}, on the reference case's public pages (${corpus.pages.length} pages), with adaptive thinking at effort ${effort}.`);
  L.push('');
  const tally = { ask: [0, 0], find: [0, 0], draft: [0, 0] };
  const failures: string[] = [];
  let succeeded = 0;
  let stopped: string | null = null;
  const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      const r = await fn();
      succeeded++;
      return r;
    } catch (e) {
      const msg = e instanceof AiError ? `${e.kind}: ${e.message}` : String((e as Error)?.message ?? e);
      failures.push(`${what}: ${msg}`);
      console.error(`  failed: ${msg}`);
      // A bad key or address fails every request the same way, so the run stops when the first
      // request fails so. Once a request has gone through, the same error is a passing fault (a
      // dropped connection): it is recorded and the run goes on, and the report is written either way.
      if (!succeeded && e instanceof AiError && ['auth', 'permission', 'not-found', 'connection', 'no-key'].includes(e.kind)) stopped = e.message;
      return null;
    }
  };

  if (run.ask) {
    L.push('## Ask the documents');
    L.push('');
    L.push('| Question | Verified | Expected figures present | Pass | Answer (start) |');
    L.push('|---|---|---|---|---|');
    for (const a of ASK) {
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
      const missing = a.figures.filter((f) => !have.has(canonicalFigure(f)));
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
    for (const f of findFields) {
      if (stopped) break;
      console.error(`Find: ${f.id}`);
      current = { task: 'find', item: f.id };
      const r = await attempt(f.id, () => findFieldValue(corpus, f, siblingsOf(f), call));
      tally.find[1]++;
      const want = goldOf(f.id)!.value;
      if (!r) {
        L.push(`| ${f.id} | ${show(want)} | error | - | no | - |`);
        continue;
      }
      const correct = r.found && sameValue(f.id, r.value, want);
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
    for (const s of sections) {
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

  const cost = price ? (usage.input * price[0] + usage.output * price[1]) / 1e6 : null;
  L.push('## Summary');
  L.push('');
  if (run.ask) L.push(`- Ask: ${tally.ask[0]}/${tally.ask[1]} answers verified and complete.`);
  if (run.find) L.push(`- Find: ${tally.find[0]}/${tally.find[1]} values proposed correctly and verified.`);
  if (run.draft) L.push(`- Draft: ${tally.draft[0]}/${tally.draft[1]} narratives with every figure from the section's facts.`);
  L.push(`- Model that answered: ${[...models].join(', ') || '-'}. Tokens: ${usage.input.toLocaleString('en-IN')} input, ${usage.output.toLocaleString('en-IN')} output (output includes thinking).${cost !== null ? ` Cost at list prices: ${money(cost)}.` : ''} Time: ${((Date.now() - started) / 1000).toFixed(0)} s.`);
  if (failures.length) L.push(`- Requests that failed: ${failures.length} (${failures.join('; ')}).`);
  if (stopped) L.push(`- Stopped at the first request, which failed: ${stopped} Nothing more was sent.`);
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
    fs.writeFileSync(path.resolve(REPO_ROOT, repliesOut), JSON.stringify({ model, host: host.host, replies }, null, 1) + '\n');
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
