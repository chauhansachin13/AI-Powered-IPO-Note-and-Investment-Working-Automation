// Scores the engine on cases that were not used to build it. For each case named, it builds the
// case from data/cases/<name>.case.json, runs the pre-bid appraisal, writes the six output files
// in memory (to show they build), and compares the result with the hand-checked values in
// data/gold/<name>.json. Prints a Markdown report; --out <file> also writes it.
//   npm run holdout -- --case crystal --case eaaa [--cold] [--out docs/holdout/results.md]
// Every gold value ends in one of four places:
//   correct   - in use and equal to the gold value
//   wrong     - in use but different (split into "presented as reliable" and "flagged low-confidence")
//   conflict  - sources disagree and the engine leaves the choice to a person
//   missing   - no value (the engine reports the gap)

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { REPO_ROOT, terminateOcr, useNodePlatform } from './nodePlatform';
import { buildCaseData, extractOptions } from './buildCase';
import { runCase, type CaseResult } from '../engine/pipeline';
import { DEMO_USERS } from '../engine/review/events';
import { generateOutputs } from '../engine/output';
import { FIELD_MAP, splitFieldId } from '../engine/catalog/fields';
import { DOC_TYPE_LABELS } from '../engine/catalog/sources';
import type { FieldRecord } from '../engine/types';
import { documentHealth, healthText } from '../engine/health';

interface GoldField {
  id: string;
  value: number | string | string[];
  file: string;
  page?: number;
  evidence: string;
  accept?: (number | string)[];
  image?: boolean;
  derived?: string;
}

interface PriceDependent {
  id: string;
  atCap: number;
  atFloor: number;
  file: string;
  page: number;
  evidence: string;
}

type Outcome = 'correct' | 'wrong' | 'wrong-flagged' | 'conflict' | 'missing';

const IN_USE = new Set(['validated', 'single-source', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(...process.argv[i + 1].split(','));
  });
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Company and agency names: case, spacing, punctuation, "Ltd" and "(formerly ...)" do not matter. */
function normName(s: string): string {
  return norm(s.replace(/\((?:formerly|formely|fromerly)[^)]*\)?/gi, ' '))
    .replace(/\bltd\b\.?/g, 'limited')
    .replace(/\bpvt\b\.?/g, 'private')
    .replace(/[.,'’"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sameNumber(id: string, v: number, want: number): boolean {
  if (Math.abs(v - want) <= Math.max(1e-9, Math.abs(want) * 1e-9)) return true;
  const def = FIELD_MAP[splitFieldId(id).key];
  if (def?.absTolerance !== undefined && Math.abs(v - want) <= def.absTolerance + 1e-12) return true;
  if (def?.tolerance !== undefined && Math.abs(v - want) <= Math.abs(want) * def.tolerance) return true;
  return false;
}

function matches(id: string, v: unknown, g: GoldField): boolean {
  const wants: (number | string | string[])[] = [g.value, ...(g.accept ?? [])];
  for (const want of wants) {
    if (typeof want === 'number') {
      if (typeof v === 'number' && sameNumber(id, v, want)) return true;
    } else if (Array.isArray(want)) {
      const have = Array.isArray(v) ? v.map((x) => normName(String(x))) : typeof v === 'string' ? v.split(/[;,]\s*/).map(normName) : [];
      // the same names both ways: nothing missing and nothing extra (a heading read as a name is wrong)
      const hit = (h: string, w: string) => h === normName(w) || h.startsWith(normName(w));
      if (want.every((w) => have.some((h) => hit(h, w))) && have.every((h) => want.some((w) => hit(h, w)))) return true;
    } else if (typeof v === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(want) ? v.slice(0, 10) === want : normName(v) === normName(want)) return true;
    } else if (Array.isArray(v)) {
      if (v.some((x) => normName(String(x)) === normName(want))) return true;
    }
  }
  return false;
}

function outcome(f: FieldRecord | undefined, g: GoldField): Outcome {
  if (!f || f.value === null || f.value === undefined || f.status === 'missing' || f.status === 'not-applicable') return 'missing';
  if (f.status === 'conflict') return 'conflict';
  const ok = matches(g.id, f.value, g);
  if (ok) return IN_USE.has(f.status) || f.status === 'low-confidence' ? 'correct' : 'missing';
  return f.status === 'low-confidence' ? 'wrong-flagged' : 'wrong';
}

const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));
const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : '0.0');

/**
 * The kinds of field the summary tables of an offer document repeat (and its statements give
 * first): the outcome of the gold values is also reported for each of them.
 */
const KINDS: [string, string][] = [
  ['financial', 'Financial statements'],
  ['valuation', 'Valuation ratios'],
  ['kpi', 'Key performance indicators'],
  ['capital', 'Capital structure'],
];
const noCounts = (): Record<Outcome, number> => ({ correct: 0, wrong: 0, 'wrong-flagged': 0, conflict: 0, missing: 0 });

interface CaseScore {
  name: string;
  title: string;
  n: number;
  counts: Record<Outcome, number>;
  /** the same outcomes for each kind of field in KINDS */
  byKind: Record<string, Record<Outcome, number>>;
  /** price-dependent fields (scored apart): how many there are, and how many hold neither the cap nor the floor figure */
  pdWrong: number;
  pdN: number;
  /** values presented as reliable (in use and not flagged low-confidence) that match the gold value */
  reliableOk: number;
  lines: string[];
}

async function scoreCase(name: string, cold: boolean): Promise<CaseScore> {
  const manifest = `data/cases/${name}.case.json`;
  const gold = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `data/gold/${name}.json`), 'utf8'));
  const t0 = performance.now();
  const built = await buildCaseData(manifest, (s) => (s.startsWith('  OCR') ? undefined : console.error(s)), extractOptions());
  const tIngest = performance.now() - t0;
  const t1 = performance.now();
  const r: CaseResult = runCase(built.data);
  const tRun = performance.now() - t1;
  const t2 = performance.now();
  const files = await generateOutputs(r, DEMO_USERS[0], new Date().toISOString());
  const tOut = performance.now() - t2;

  const counts: Record<Outcome, number> = noCounts();
  const byKind: CaseScore['byKind'] = Object.fromEntries(KINDS.map(([k]) => [k, noCounts()]));
  const rows: string[] = [];
  const byType: Record<string, { n: number; ok: number }> = {};
  let citeOk = 0;
  let evidenceOk = 0;
  let imageN = 0;
  let imageOk = 0;
  let reliableOk = 0;
  for (const g of gold.fields as GoldField[]) {
    const f = r.fields[g.id];
    const o = outcome(f, g);
    counts[o]++;
    const kind = FIELD_MAP[splitFieldId(g.id).key]?.group;
    if (kind && byKind[kind]) byKind[kind][o]++;
    if (o === 'correct' && f.status !== 'low-confidence') reliableOk++;
    const doc = r.docs.find((d) => d.fileName === g.file);
    const type = doc ? DOC_TYPE_LABELS[doc.docType] : 'not in case';
    byType[type] ??= { n: 0, ok: 0 };
    byType[type].n++;
    if (o === 'correct') byType[type].ok++;
    if (g.image) {
      imageN++;
      if (o === 'correct') imageOk++;
    }
    const p = f?.primary?.citation;
    const at = p ? `${r.docs.find((d) => d.docId === p.docId)?.fileName ?? p.docId}${p.page ? ` p.${p.page}` : ''}` : '';
    if (o === 'correct' && at === `${g.file}${g.page ? ` p.${g.page}` : ''}`) citeOk++;
    if (doc) {
      const parsed = built.parsed[doc.docId];
      const text = g.page ? parsed.pages.find((x) => x.pageNo === g.page)?.text ?? '' : parsed.pages.map((x) => x.text).join('\n');
      if (norm(text).includes(norm(g.evidence))) evidenceOk++;
    }
    if (o !== 'correct') {
      const cands = (f?.candidates ?? []).map((c) => show(c.value)).slice(0, 4).join(', ');
      rows.push(`| ${g.id} | ${o} | ${show(f?.value)} (${f?.status ?? 'no field'}) | ${show(g.value)} | ${g.file.length > 34 ? `${g.file.slice(0, 31)}...` : g.file} p.${g.page ?? '-'}${g.image ? ' (image)' : ''} | ${at || '-'} | ${cands || '-'} |`);
    }
  }
  const n = gold.fields.length;
  const L: string[] = [];
  L.push(`## ${r.note.title}`);
  L.push('');
  L.push(`Case \`${name}\`: ${r.docs.length} documents, ${r.docs.reduce((a, d) => a + (d.pageCount || 0), 0)} pages, ${r.docs.reduce((a, d) => a + d.ocrPages.length, 0)} read by OCR. Appraisal date ${r.params.appraisalDate}; board ${r.params.board}.`);
  L.push('');
  L.push(`| Gold values | Correct | Wrong, presented as reliable | Wrong, flagged low-confidence | Sources disagree (left to a person) | Missing (gap reported) |`);
  L.push('|---|---|---|---|---|---|');
  L.push(`| ${n} | ${counts.correct} (${pct(counts.correct, n)}%) | ${counts.wrong} | ${counts['wrong-flagged']} | ${counts.conflict} | ${counts.missing} |`);
  L.push('');
  L.push(`- Correct values citing the gold page: ${citeOk}/${counts.correct}. Values read from page images (no usable text layer): ${imageOk}/${imageN} correct.`);
  L.push(`- Gold evidence found in the engine's text of the named page: ${evidenceOk}/${n} (pages read from images depend on OCR).`);
  L.push(`- By source: ${Object.entries(byType).map(([t, v]) => `${t} ${v.ok}/${v.n}`).join('; ')}.`);
  const pdRows: string[] = [];
  let pdWrong = 0;
  for (const p of (gold.priceDependent ?? []) as PriceDependent[]) {
    const f = r.fields[p.id];
    const v = f?.value;
    const verdict = v === undefined || v === null || f?.status === 'missing' ? 'left out (fine)' : typeof v === 'number' && (v === p.atCap || v === p.atFloor) ? `${v === p.atCap ? 'at cap' : 'at floor'} (fine)` : 'WRONG: not the cap or floor figure';
    if (verdict.startsWith('WRONG')) pdWrong++;
    pdRows.push(`| ${p.id} | ${show(v)} (${f?.status ?? 'no field'}) | ${p.atCap.toLocaleString('en-IN')} / ${p.atFloor.toLocaleString('en-IN')} | ${verdict} |`);
  }
  if (pdRows.length) {
    L.push('');
    L.push('Values that depend on the final price (not part of the count above):');
    L.push('');
    L.push('| Field | Engine | At cap / at floor | Verdict |');
    L.push('|---|---|---|---|');
    L.push(...pdRows);
  }
  if (rows.length) {
    L.push('');
    L.push('| Field | Outcome | Engine value (status) | Gold value | Gold source | Engine cited | Candidates seen |');
    L.push('|---|---|---|---|---|---|---|');
    L.push(...rows);
  }
  const s = r.stats;
  L.push('');
  L.push(`Case statistics: ${s.withValue} values in use (${s.validated} confirmed: ${s.validatedIndependent} by sources that do not depend on each other, the others by the same figure in a second place of the issuer's own documents or by a cross-check that adds up), traceability ${s.traceabilityPct.toFixed(1)}%, ${s.missingCritical} critical and ${s.missingNonCritical} non-critical fields missing, ${s.conflictsOpen} open conflicts, ${s.metricsOk}/${s.metricsTotal} calculations computed, issuer figures re-derived ${s.reportedWithin}/${s.reportedChecked}, cross-checks ${s.crossChecksPassed}/${s.crossChecksRun}, note sections populated ${s.sectionsPopulatedPct.toFixed(1)}%. Open exceptions ${s.exceptionsOpen}: ${Object.entries(s.exceptionsByType).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  L.push('');
  L.push(`Document health: ${healthText(documentHealth({ docs: r.docs, fields: r.fields, periods: r.resolved.periods, stats: s }))}`);
  L.push('');
  L.push(`Policy outcome (synthetic policy and exposure samples): ${r.policy.summary.indicativeOutcome}`);
  L.push('');
  L.push(`Time: documents ${(tIngest / 1000).toFixed(1)} s${cold ? ' (cold: parse and OCR)' : ' (parse cache)'}, engine ${(tRun / 1000).toFixed(2)} s, six output files ${(tOut / 1000).toFixed(1)} s (${files.length} files, ${files.reduce((a, f) => a + f.bytes.length, 0).toLocaleString('en-IN')} bytes).`);
  L.push('');
  return { name, title: r.note.title, n, counts, byKind, pdWrong, pdN: pdRows.length, reliableOk, lines: L };
}

async function main() {
  const cold = process.argv.includes('--cold');
  if (cold) process.env.VERIIPO_NO_CACHE = '1';
  useNodePlatform();
  const names = args('case');
  if (!names.length) {
    console.error('usage: npm run holdout -- --case <name> [--case <name>] [--cold] [--out <file>]');
    process.exitCode = 2;
    return;
  }
  const scores: CaseScore[] = [];
  for (const name of names) scores.push(await scoreCase(name, cold));
  const fallback = extractOptions().statements === false;
  const L: string[] = [];
  L.push(fallback ? '# Fallback test: the summary-table readers alone' : '# Results on cases not used to build the engine');
  L.push('');
  L.push(`Generated by \`${fallback ? 'VERIIPO_STATEMENTS=off ' : ''}npm run holdout -- ${names.map((n) => `--case ${n}`).join(' ')}${cold ? ' --cold' : ''}\` on ${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.`);
  L.push('');
  if (fallback) {
    L.push('**The readers of the financial statements were switched off for this run.** Every figure below was read from the summary tables alone (the basis for the offer price, the accounting ratios, the capitalisation statement, the summary of the offer document and the abridged prospectus). This is a test of those second readers, not a result of the engine as it is used.');
    L.push('');
  }
  L.push('| Case | Gold values | Correct | Wrong (reliable) | Wrong (flagged) | Disagree | Missing | Price-dependent values wrong |');
  L.push('|---|---|---|---|---|---|---|---|');
  const tot: Record<Outcome, number> = { correct: 0, wrong: 0, 'wrong-flagged': 0, conflict: 0, missing: 0 };
  let n = 0;
  let pdWrong = 0;
  let pdN = 0;
  for (const s of scores) {
    L.push(`| ${s.name} | ${s.n} | ${s.counts.correct} (${pct(s.counts.correct, s.n)}%) | ${s.counts.wrong} | ${s.counts['wrong-flagged']} | ${s.counts.conflict} | ${s.counts.missing} | ${s.pdWrong} of ${s.pdN} |`);
    n += s.n;
    pdWrong += s.pdWrong;
    pdN += s.pdN;
    for (const k of Object.keys(tot) as Outcome[]) tot[k] += s.counts[k];
  }
  if (scores.length > 1) L.push(`| all | ${n} | ${tot.correct} (${pct(tot.correct, n)}%) | ${tot.wrong} | ${tot['wrong-flagged']} | ${tot.conflict} | ${tot.missing} | ${pdWrong} of ${pdN} |`);
  L.push('');
  // the kinds of field the summary tables repeat; the "x of y" form keeps these rows apart from the rows by case
  L.push('| Kind of field | Correct | Wrong (reliable) | Wrong (flagged) | Disagree | Missing |');
  L.push('|---|---|---|---|---|---|');
  const kinds = noCounts();
  for (const [kind, label] of KINDS) {
    const c = noCounts();
    for (const s of scores) for (const k of Object.keys(c) as Outcome[]) c[k] += s.byKind[kind][k];
    const of = Object.values(c).reduce((a, b) => a + b, 0);
    for (const k of Object.keys(c) as Outcome[]) kinds[k] += c[k];
    L.push(`| ${label} | ${c.correct} of ${of} (${pct(c.correct, of)}%) | ${c.wrong} | ${c['wrong-flagged']} | ${c.conflict} | ${c.missing} |`);
  }
  const ofKinds = Object.values(kinds).reduce((a, b) => a + b, 0);
  L.push(`| These four kinds | ${kinds.correct} of ${ofKinds} (${pct(kinds.correct, ofKinds)}%) | ${kinds.wrong} | ${kinds['wrong-flagged']} | ${kinds.conflict} | ${kinds.missing} |`);
  L.push('');
  // precision of what the engine vouches for: a value shown without a low-confidence flag
  const reliableOk = scores.reduce((a, s) => a + s.reliableOk, 0);
  const reliable = reliableOk + tot.wrong;
  L.push(`Verified precision: ${reliableOk} of the ${reliable} values presented as reliable match the hand-checked value (${pct(reliableOk, reliable)}%). The other ${n - reliable} were flagged low-confidence (${tot.correct - reliableOk} of them right, ${tot['wrong-flagged']} wrong), left to a person as a disagreement (${tot.conflict}) or reported as a gap (${tot.missing}).`);
  L.push('');
  for (const s of scores) L.push(...s.lines);
  const report = L.join('\n') + '\n';
  process.stdout.write(report);
  const out = args('out')[0];
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(REPO_ROOT, out)), { recursive: true });
    fs.writeFileSync(path.resolve(REPO_ROOT, out), report);
    console.error(`wrote ${out}`);
  }
  await terminateOcr();
}

main();
