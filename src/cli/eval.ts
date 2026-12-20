// Evaluation on the reference case against the targets in the problem statement. Prints a
// Markdown report; --out <file> also writes it.
//   npm run eval -- [--cold] [--out docs/evaluation-results.md]
// --cold parses every document again (no parse cache), so the timing includes text extraction
// and OCR. The productivity figure is an estimate: the minutes per task are assumptions, printed
// with the result and adjustable with --min-value, --min-calc, --min-check, --min-section,
// --min-exception, --min-approve and --min-spot.

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { REPO_ROOT, terminateOcr, useNodePlatform } from './nodePlatform';
import { buildCaseData } from './buildCase';
import { runCase, type CaseResult } from '../engine/pipeline';
import { DEMO_USERS, makeEvent } from '../engine/review/events';
import { sealEvents } from '../engine/output/audit';
import { generateOutputs } from '../engine/output';
import { DOC_TYPE_LABELS } from '../engine/catalog/sources';

function arg(name: string, def?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const num = (name: string, def: number) => Number(arg(name, String(def)));

interface GoldField {
  id: string;
  value: number | string;
  file: string;
  page?: number;
  evidence: string;
  alsoIn?: string[];
}

const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);
const f1 = (x: number) => x.toFixed(1);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);

async function main() {
  if (process.argv.includes('--cold')) process.env.VERIIPO_NO_CACHE = '1';
  useNodePlatform();
  const gold = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/gold/tonbo.json'), 'utf8'));

  const t0 = performance.now();
  const built = await buildCaseData('data/cases/tonbo.case.json', () => {});
  const tIngest = performance.now() - t0;
  const data = built.data;

  const t1 = performance.now();
  const pre = runCase(data);
  const tRun = performance.now() - t1;
  const sc = data.scenarios!.find((s) => s.id === 'post-listing')!;
  const ev = [...data.events];
  ev.push(...(await sealEvents(ev, [makeEvent(ev, 'parameter-changed', { id: 'system', name: 'Scenario', role: 'system' }, { at: '2026-12-04T23:59:00+05:30', after: { appraisalDate: sc.appraisalDate, acquisitionPrice: sc.acquisitionPrice }, reason: sc.label })])));
  const post = runCase(data, ev);

  const t2 = performance.now();
  const files = await generateOutputs(pre, DEMO_USERS[0], new Date().toISOString());
  const tOut = performance.now() - t2;

  // ---------------------------------------------------------------- gold set
  const docName = (r: CaseResult, id: string) => r.docs.find((d) => d.docId === id)?.fileName;
  const byType: Record<string, { n: number; ok: number }> = {};
  let valuesOk = 0;
  let citesOk = 0;
  let evidenceOk = 0;
  const misses: string[] = [];
  for (const g of gold.fields as GoldField[]) {
    const doc = pre.docs.find((d) => d.fileName === g.file);
    const type = doc ? DOC_TYPE_LABELS[doc.docType] : 'unknown';
    byType[type] ??= { n: 0, ok: 0 };
    byType[type].n++;
    const f = pre.fields[g.id];
    const v = f?.value;
    const ok = typeof g.value === 'number' ? typeof v === 'number' && close(v, g.value) : Array.isArray(v) ? v.includes(g.value) : String(v) === g.value;
    if (ok) {
      valuesOk++;
      byType[type].ok++;
    } else misses.push(`${g.id}: read ${JSON.stringify(v)}, expected ${JSON.stringify(g.value)}`);
    const p = f?.primary;
    if (p) {
      const at = `${docName(pre, p.citation.docId)}${p.citation.page ? ` p.${p.citation.page}` : ''}`;
      if (at === `${g.file}${g.page ? ` p.${g.page}` : ''}` || (g.alsoIn ?? []).includes(at)) citesOk++;
    }
    if (doc) {
      const parsed = built.parsed[doc.docId];
      const text = g.page ? parsed.pages.find((x) => x.pageNo === g.page)?.text ?? '' : parsed.pages.map((x) => x.text).join('\n') + JSON.stringify(parsed.structured ?? '');
      if (norm(text).includes(norm(g.evidence))) evidenceOk++;
    }
  }
  const nGold = gold.fields.length;

  let calcOk = 0;
  const calcMiss: string[] = [];
  for (const c of gold.calculations as { id: string; expr: string }[]) {
    const want = Function(`return (${c.expr})`)() as number;
    const m = pre.metrics[c.id];
    if (m && m.value !== null && close(m.value, want)) calcOk++;
    else calcMiss.push(`${c.id}: ${m?.value} vs ${want}`);
  }
  let rulesOk = 0;
  let rulesN = 0;
  for (const [id, r] of [['pre-bid', pre], ['post-listing', post]] as const) {
    for (const rec of r.policy.records) {
      // a check the answer key does not cover (made only where the policy states it) is not scored
      if (!gold.policy[id]?.[rec.ruleId] && rec.status === 'not-applicable') continue;
      rulesN++;
      if (gold.policy[id]?.[rec.ruleId] === rec.status) rulesOk++;
    }
  }

  // ---------------------------------------------------------------- productivity estimate
  const s = pre.stats;
  const A = { value: num('min-value', 2), calc: num('min-calc', 2), check: num('min-check', 6), section: num('min-section', 15), exception: num('min-exception', 4), approve: num('min-approve', 3), spot: num('min-spot', 1) };
  const valuesUsed = s.withValue;
  const calcs = s.metricsOk;
  // a check that is not in this policy saves nobody any work
  const checks = pre.policy.records.filter((x) => x.status !== 'not-applicable').length;
  const sections = pre.note.sections.filter((x) => x.applicable).length;
  const manual = valuesUsed * A.value + calcs * A.calc + checks * A.check + sections * A.section;
  const spotSample = Math.ceil(valuesUsed * 0.1);
  const machineMin = (tIngest + tRun + tOut) / 60000;
  const withTool = machineMin + s.exceptionsOpen * A.exception + sections * A.approve + spotSample * A.spot;
  const gain = 1 - withTool / manual;
  const gainHalf = 1 - withTool / (manual / 2);

  // ---------------------------------------------------------------- report
  const yes = (b: boolean) => (b ? 'met' : 'NOT MET');
  const L: string[] = [];
  L.push(`# Evaluation results: ${pre.note.title}`);
  L.push('');
  L.push(`Generated by \`npm run eval${process.argv.includes('--cold') ? ' -- --cold' : ''}\` on ${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })} with engine ${pre.engineVersion}. Appraisal date ${pre.params.appraisalDate} (pre-bid); post-listing scenario ${sc.appraisalDate}.`);
  L.push('');
  L.push('| Target (problem statement) | Required | Result | |');
  L.push('|---|---|---|---|');
  L.push(`| Extraction accuracy on the hand-checked gold set (${nGold} values) | 95% or more | ${f1(pct(valuesOk, nGold))}% (${valuesOk}/${nGold}) | ${yes(pct(valuesOk, nGold) >= 95)} |`);
  L.push(`| Numerical accuracy: calculations re-derived independently | 100% | ${f1(pct(calcOk, gold.calculations.length))}% (${calcOk}/${gold.calculations.length}) | ${yes(calcOk === gold.calculations.length)} |`);
  L.push(`| Numerical accuracy: issuer-reported figures matched by recalculation | 100% | ${f1(pct(s.reportedWithin, s.reportedChecked))}% (${s.reportedWithin}/${s.reportedChecked}) | ${yes(s.reportedWithin === s.reportedChecked)} |`);
  L.push(`| Traceability: values in use with a source page | 100% | ${f1(s.traceabilityPct)}% (${s.withValue} values) | ${yes(s.traceabilityPct === 100)} |`);
  L.push(`| Policy compliance: rule outcomes as expected (2 scenarios) | 100% | ${f1(pct(rulesOk, rulesN))}% (${rulesOk}/${rulesN}) | ${yes(rulesOk === rulesN)} |`);
  L.push(`| Note sections populated | 90% or more | ${f1(s.sectionsPopulatedPct)}% | ${yes(s.sectionsPopulatedPct >= 90)} |`);
  L.push(`| Productivity gain (estimate, assumptions below) | 60% or more | ${f1(gain * 100)}% | ${yes(gain >= 0.6)} |`);
  L.push('');
  L.push('## Gold set detail');
  L.push('');
  L.push(`- Correct source page cited (the one the source hierarchy should use, or a listed alternative): ${citesOk}/${nGold}.`);
  L.push(`- Gold evidence found on the named page (checks the gold set itself): ${evidenceOk}/${nGold}.`);
  L.push('');
  L.push('| Source type | Gold values | Read correctly |');
  L.push('|---|---|---|');
  for (const [t, v] of Object.entries(byType)) L.push(`| ${t} | ${v.n} | ${v.ok} |`);
  if (misses.length) {
    L.push('');
    L.push('Misses:');
    for (const m of misses) L.push(`- ${m}`);
  }
  if (calcMiss.length) {
    L.push('');
    L.push('Calculation differences:');
    for (const m of calcMiss) L.push(`- ${m}`);
  }
  L.push('');
  L.push('## Case statistics (pre-bid)');
  L.push('');
  L.push(`- Documents: ${pre.docs.length}; pages ${pre.docs.reduce((a, d) => a + (d.pageCount || 0), 0)}, of which ${pre.docs.reduce((a, d) => a + d.ocrPages.length, 0)} read by OCR.`);
  L.push(`- Fields: ${s.fieldsTotal} (${s.applicable} applicable); ${s.withValue} with a value, ${s.validated} validated (${s.validatedIndependent} by sources that do not depend on each other, the others by the same figure in a second place of the issuer's own documents or by a cross-check that adds up); ${s.missingCritical} critical and ${s.missingNonCritical} non-critical missing; mandatory coverage ${f1(s.mandatoryCoveragePct)}%.`);
  L.push(`- Calculations: ${s.metricsOk} of ${s.metricsTotal} computed; the rest are refused with a reason (missing input, negative base, non-comparable period, input unresolved, not applicable).`);
  L.push(`- Cross-checks passed: ${s.crossChecksPassed}/${s.crossChecksRun}.`);
  L.push(`- Open exceptions: ${s.exceptionsOpen} (${Object.entries(s.exceptionsBySeverity).map(([k, v]) => `${v} ${k}`).join(', ')}); by type: ${Object.entries(s.exceptionsByType).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  L.push(`- Policy outcome: ${pre.policy.summary.indicativeOutcome}`);
  L.push(`- Post-listing scenario: ${post.stats.conflictsOpen} open conflicts between public sources; ${post.policy.summary.conclusionBlocked ? 'conclusion withheld until the manual-review checks are resolved' : post.policy.summary.indicativeOutcome}.`);
  L.push('');
  L.push('## Processing time (this machine)');
  L.push('');
  L.push(`- Registering, parsing${process.argv.includes('--cold') ? ' (with OCR of scanned pages)' : ' (from the parse cache)'} and extracting the ${data.docs.length} documents: ${(tIngest / 1000).toFixed(1)} s.`);
  L.push(`- Reconciliation, calculations, policy checks, exceptions and note: ${(tRun / 1000).toFixed(2)} s.`);
  L.push(`- Six output files (xlsx, docx, pdf, csv, json, csv): ${(tOut / 1000).toFixed(1)} s, ${files.reduce((a, f) => a + f.bytes.length, 0).toLocaleString('en-IN')} bytes.`);
  L.push('');
  L.push('## Productivity estimate');
  L.push('');
  L.push('Assumed minutes per task for an analyst working by hand (change them with the command-line options):');
  L.push('');
  L.push('| Task | Count in this case | Minutes each | Manual minutes |');
  L.push('|---|---|---|---|');
  L.push(`| Find a value, enter it and note its page | ${valuesUsed} | ${A.value} | ${valuesUsed * A.value} |`);
  L.push(`| Build and check a calculation | ${calcs} | ${A.calc} | ${calcs * A.calc} |`);
  L.push(`| Read a policy clause and record the check | ${checks} | ${A.check} | ${checks * A.check} |`);
  L.push(`| Draft a note section | ${sections} | ${A.section} | ${sections * A.section} |`);
  L.push(`| **Manual total** | | | **${manual} (${f1(manual / 60)} h)** |`);
  L.push('');
  L.push('With the tool, the people still review:');
  L.push('');
  L.push('| Task | Count | Minutes each | Minutes |');
  L.push('|---|---|---|---|');
  L.push(`| Machine processing (measured above) | | | ${f1(machineMin)} |`);
  L.push(`| Work through an open exception | ${s.exceptionsOpen} | ${A.exception} | ${s.exceptionsOpen * A.exception} |`);
  L.push(`| Read and approve a drafted section | ${sections} | ${A.approve} | ${sections * A.approve} |`);
  L.push(`| Spot-check 10% of the values against the cited page | ${spotSample} | ${A.spot} | ${spotSample * A.spot} |`);
  L.push(`| **With the tool** | | | **${f1(withTool)} (${f1(withTool / 60)} h)** |`);
  L.push('');
  L.push(`Estimated gain: **${f1(gain * 100)}%**. If the manual times were only half of those assumed, the gain would still be ${f1(gainHalf * 100)}%. Writing the recommendation itself is the analyst's work in both cases and is left out of both sides.`);
  const report = L.join('\n') + '\n';
  process.stdout.write(report);
  const out = arg('out');
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(REPO_ROOT, out)), { recursive: true });
    fs.writeFileSync(path.resolve(REPO_ROOT, out), report);
    console.error(`wrote ${out}`);
  }
  await terminateOcr();
  const failed = pct(valuesOk, nGold) < 95 || calcOk !== gold.calculations.length || s.traceabilityPct !== 100 || rulesOk !== rulesN;
  process.exitCode = failed ? 1 : 0;
}

main();
