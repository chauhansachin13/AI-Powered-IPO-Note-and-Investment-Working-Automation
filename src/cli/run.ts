// CLI: build the reference case, run the pipeline for each scenario, print a summary and write
// the outputs (IPO Working xlsx, IC note docx/pdf, exception report, audit export).
//   npm run case -- [--manifest data/cases/tonbo.case.json] [--date 2026-10-14] [--out out] [--role analyst] [--quiet]

import path from 'node:path';
import { useNodePlatform, terminateOcr, REPO_ROOT } from './nodePlatform';
import { buildCaseData, writeJson } from './buildCase';
import { runCase, CaseResult } from '../engine/pipeline';
import { makeEvent } from '../engine/review/events';
import { sealEvents } from '../engine/output/audit';
import { generateOutputs } from '../engine/output';
import fs from 'node:fs';
import { DEMO_USERS } from '../engine/review/events';

function arg(name: string, def?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

export function printSummary(r: CaseResult) {
  const s = r.stats;
  console.log(`\n=== ${r.note.title} | appraisal ${r.params.appraisalDate} | case v${r.version}`);
  console.log(`fields ${s.fieldsTotal} (applicable ${s.applicable}, with value ${s.withValue}, validated ${s.validated}); conflicts open ${s.conflictsOpen}; missing critical ${s.missingCritical}, non-critical ${s.missingNonCritical}; low-confidence ${s.lowConfidence}`);
  console.log(`mandatory coverage ${s.mandatoryCoveragePct.toFixed(1)}%  traceability ${s.traceabilityPct.toFixed(1)}%  sections populated ${s.sectionsPopulatedPct.toFixed(1)}%`);
  console.log(`metrics ok ${s.metricsOk}/${s.metricsTotal}; reported figures within rounding ${s.reportedWithin}/${s.reportedChecked}; cross-checks passed ${s.crossChecksPassed}/${s.crossChecksRun}`);
  console.log(`exceptions open ${s.exceptionsOpen}`, s.exceptionsBySeverity, s.exceptionsByType);
  console.log(`policy: ${r.policy.summary.indicativeOutcome}`);
  for (const p of r.policy.records) console.log(`  ${p.ruleId.padEnd(4)} ${p.status.padEnd(14)} ${p.clause.padEnd(11)} ${p.rule} | ${p.threshold} | ${p.actual}`);
}

async function main() {
  useNodePlatform();
  const manifest = arg('manifest', 'data/cases/tonbo.case.json')!;
  const built = await buildCaseData(manifest);
  const data = built.data;
  const dates = arg('date') ? [arg('date')!] : (data.scenarios ?? []).map((s) => s.appraisalDate);
  for (const date of dates.length ? dates : [data.baseParams.appraisalDate]) {
    const sc = data.scenarios?.find((s) => s.appraisalDate === date);
    const events = [...data.events];
    if (date !== data.baseParams.appraisalDate || sc?.acquisitionPrice) {
      events.push(...(await sealEvents(events, [makeEvent(events, 'parameter-changed', { id: 'system', name: 'Scenario', role: 'system' }, { at: '2026-12-04T23:59:00+05:30', after: { appraisalDate: date, ...(sc?.acquisitionPrice ? { acquisitionPrice: sc.acquisitionPrice } : {}) }, reason: sc?.label ?? 'Scenario' })])));
    }
    const r = runCase(data, events);
    printSummary(r);
    const outDir = arg('out');
    if (outDir) {
      const roleArg = arg('role', 'analyst')!;
      const u = DEMO_USERS.find((x) => x.role === roleArg) ?? DEMO_USERS[0];
      const dir = path.resolve(REPO_ROOT, outDir, `${data.caseId}`, `${sc?.id ?? date}`);
      fs.mkdirSync(dir, { recursive: true });
      const files = await generateOutputs(r, u, arg('at', new Date().toISOString())!);
      for (const f of files) {
        fs.writeFileSync(path.join(dir, f.name), f.bytes);
        console.log(`  wrote ${path.relative(REPO_ROOT, path.join(dir, f.name))} (${f.bytes.length} bytes, sha256 ${f.sha256.slice(0, 12)})`);
      }
    }
    if (!process.argv.includes('--quiet')) {
      for (const e of r.exceptions.filter((x) => x.status === 'open')) console.log(`  [${e.severity}] ${e.type}: ${e.title}`);
    }
  }
  if (arg('save')) writeJson(path.resolve(REPO_ROOT, arg('save')!), data);
  await terminateOcr();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
