// Robustness bench: are the values still read when the documents are printed another way?
//
// Every case with an answer key is read as it is, then once for each rule of src/cli/perturb.ts
// with all its offer documents rewritten into another common print form (dates in another order,
// "Issue" for "Offer", "Rs." for the rupee sign, row labels in capitals, ...). A rule changes how
// something is written and never what it says, so every value read right before must be read
// right after. A value that is lost names a reader that depends on one print form.
//
//   npx tsx scripts/robustness-bench.ts                          the 13 cases of data/cases
//   npx tsx scripts/robustness-bench.ts --case tonbo,watrana     some cases
//   npx tsx scripts/robustness-bench.ts --only offer-issue       some rules
//   npx tsx scripts/robustness-bench.ts --manifests out/round-g --gold data/gold-drafts --case veritas,acol,mehta
//   npx tsx scripts/robustness-bench.ts --out docs/robustness.md  also writes the report
//   npx tsx scripts/robustness-bench.ts --explain                for every value lost: where it was read, and the lines near it before and after
//
// Development data: the cases have all been worked on. The bench measures dependence on a print
// form; it is not an estimate of accuracy on a new IPO.

import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { runCase } from '../src/engine/pipeline';
import { outcome } from '../src/cli/goldScore';
import type { GoldField, Outcome } from '../src/cli/holdoutAi';
import { PERTURBATIONS, perturbDocument, type Perturbation } from '../src/cli/perturb';

const arg = (name: string): string[] => {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(...process.argv[i + 1].split(','));
  });
  return out;
};

interface Run {
  outcomes: Map<string, Outcome>;
  changed: number;
  /** for --explain: where each value in use was read (file, page, the line quoted), and what the engine holds for it */
  cited: Map<string, { file: string; docId: string; page: number | null; excerpt: string; status: string; value: unknown }>;
  /** for --explain: the lines of every page, by document id */
  lines: Map<string, string[][]>;
}

async function read(manifest: string, gold: GoldField[], p: Perturbation | null): Promise<Run> {
  let changed = 0;
  const built = await buildCaseData(manifest, () => undefined, {}, p ? (doc, parsed) => void (changed += perturbDocument(doc, parsed, p)) : undefined);
  const r = runCase(built.data);
  const cited: Run['cited'] = new Map();
  for (const g of gold) {
    const f = r.fields[g.id];
    const c = f?.primary?.citation;
    cited.set(g.id, { file: c?.fileName ?? '', docId: c?.docId ?? '', page: c?.page ?? null, excerpt: c?.excerpt ?? '', status: f?.status ?? 'missing', value: f?.value ?? null });
  }
  const lines: Run['lines'] = new Map(Object.entries(built.parsed).map(([docId, d]) => [docId, d.pages.map((pg) => pg.lines.map((l) => l.text))]));
  return { outcomes: new Map(gold.map((g) => [g.id, outcome(r.fields[g.id], g)])), changed, cited, lines };
}

/** The lines of a page that changed under a rule and stand at or next to the line a value was read from. */
function explain(id: string, base: Run, run: Run): string[] {
  const at = base.cited.get(id)!;
  const now = run.cited.get(id)!;
  const out = [`    as printed: ${JSON.stringify(at.value)} from ${at.file}${at.page ? ` p.${at.page}` : ''}: "${at.excerpt.slice(0, 160)}"`, `    rewritten:  ${now.status}${now.value !== null ? ` ${JSON.stringify(now.value)}` : ''}${now.file ? ` from ${now.file}${now.page ? ` p.${now.page}` : ''}: "${now.excerpt.slice(0, 160)}"` : ''}`];
  if (!at.page) return out;
  const before = base.lines.get(at.docId)?.[at.page - 1] ?? [];
  const after = run.lines.get(at.docId)?.[at.page - 1] ?? [];
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  const key = norm(at.excerpt).slice(0, 40);
  const hit = before.findIndex((l) => key.length > 5 && norm(l).includes(key));
  const shown = new Set<number>();
  before.forEach((l, i) => {
    if (l !== after[i] && (hit < 0 ? shown.size < 6 : Math.abs(i - hit) <= 4)) shown.add(i);
  });
  if (hit >= 0 && before[hit] === after[hit]) out.push(`    its line is unchanged: "${before[hit].slice(0, 200)}"`);
  for (const i of shown) out.push(`    line ${i + 1}: "${before[i].slice(0, 200)}"`, `         -> "${(after[i] ?? '').slice(0, 200)}"`);
  if (!shown.size) out.push(`    no line near it changed on that page (${before.filter((l, i) => l !== after[i]).length} changed on the page)`);
  return out;
}

async function main() {
  useNodePlatform();
  const manifests = arg('manifests')[0];
  const goldDir = arg('gold')[0];
  const names = arg('case').length ? arg('case') : fs.readdirSync(path.join(REPO_ROOT, 'data/cases')).filter((f) => f.endsWith('.case.json')).map((f) => f.replace('.case.json', ''));
  const only = arg('only');
  const rules = only.length ? PERTURBATIONS.filter((p) => only.includes(p.id)) : PERTURBATIONS;
  const unknown = only.filter((id) => !PERTURBATIONS.some((p) => p.id === id));
  if (unknown.length) throw new Error(`No such rule: ${unknown.join(', ')}. Rules: ${PERTURBATIONS.map((p) => p.id).join(', ')}`);

  interface Row { rule: Perturbation; base: number; kept: number; lost: string[]; nowWrong: string[]; gained: string[]; changed: number }
  const rows = new Map<string, Row>(rules.map((p) => [p.id, { rule: p, base: 0, kept: 0, lost: [], nowWrong: [], gained: [], changed: 0 }]));
  let baseRight = 0;
  let baseN = 0;
  for (const name of names) {
    const manifest = manifests ? path.resolve(process.cwd(), manifests, `${name}.case.json`) : `data/cases/${name}.case.json`;
    const goldFile = goldDir ? path.resolve(process.cwd(), goldDir, `${name}.json`) : path.join(REPO_ROOT, `data/gold/${name}.json`);
    const gold = (JSON.parse(fs.readFileSync(goldFile, 'utf8')).fields as GoldField[]) ?? [];
    const base = await read(manifest, gold, null);
    const right = gold.filter((g) => base.outcomes.get(g.id) === 'correct').length;
    baseRight += right;
    baseN += gold.length;
    console.error(`${name}: ${right} of ${gold.length} right as printed`);
    for (const p of rules) {
      const run = await read(manifest, gold, p);
      const row = rows.get(p.id)!;
      row.changed += run.changed;
      for (const g of gold) {
        const was = base.outcomes.get(g.id);
        const now = run.outcomes.get(g.id);
        if (was === 'correct') {
          row.base++;
          if (now === 'correct') row.kept++;
          else {
            row.lost.push(`${name}:${g.id} (${now})`);
            if (now === 'wrong') row.nowWrong.push(`${name}:${g.id}`);
          }
        } else if (now === 'correct') row.gained.push(`${name}:${g.id}`);
      }
      console.error(`  ${p.id}: ${run.changed} cells rewritten, ${gold.filter((g) => base.outcomes.get(g.id) === 'correct' && run.outcomes.get(g.id) !== 'correct').length} lost`);
      if (process.argv.includes('--explain')) {
        for (const g of gold) {
          if (base.outcomes.get(g.id) !== 'correct' || run.outcomes.get(g.id) === 'correct') continue;
          console.error(`  - ${g.id} (${run.outcomes.get(g.id)})`);
          for (const l of explain(g.id, base, run)) console.error(l);
        }
      }
    }
  }

  const L: string[] = [];
  L.push('# Robustness bench: the same documents printed another way');
  L.push('');
  L.push(`Generated by \`npx tsx scripts/robustness-bench.ts${arg('case').length ? ` --case ${arg('case').join(',')}` : ''}${manifests ? ` --manifests ${manifests}` : ''}${goldDir ? ` --gold ${goldDir}` : ''}${only.length ? ` --only ${only.join(',')}` : ''}\` on ${new Date().toISOString().slice(0, 10)}.`);
  L.push('');
  L.push(`Cases: ${names.join(', ')}. Read as printed, ${baseRight} of ${baseN} hand-checked values are right. Each rule below rewrites every offer document of every case into another print form and the cases are read again; "kept" counts the values that were right as printed and are still right.`);
  L.push('');
  L.push('| Rule | What is rewritten | Cells rewritten | Kept | Lost | Of those, wrong while presented as reliable |');
  L.push('|---|---|---|---|---|---|');
  let keptAll = 0;
  let baseAll = 0;
  for (const row of rows.values()) {
    keptAll += row.kept;
    baseAll += row.base;
    L.push(`| ${row.rule.id} | ${row.rule.what} | ${row.changed} | ${row.kept} of ${row.base} (${row.base ? ((row.kept / row.base) * 100).toFixed(1) : '0.0'}%) | ${row.base - row.kept} | ${row.nowWrong.length} |`);
  }
  L.push(`| **all rules** | | | **${keptAll} of ${baseAll} (${baseAll ? ((keptAll / baseAll) * 100).toFixed(2) : '0.00'}%)** | **${baseAll - keptAll}** | **${[...rows.values()].reduce((a, r) => a + r.nowWrong.length, 0)}** |`);
  L.push('');
  for (const row of rows.values()) {
    if (!row.lost.length && !row.gained.length) continue;
    L.push(`## ${row.rule.id}`);
    L.push('');
    if (row.lost.length) L.push(`Lost (${row.lost.length}): ${row.lost.join(', ')}`);
    if (row.gained.length) L.push(`${row.lost.length ? '\n' : ''}Right only when rewritten (${row.gained.length}): ${row.gained.join(', ')}`);
    L.push('');
  }
  const report = L.join('\n');
  console.log(report);
  const out = arg('out')[0];
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(REPO_ROOT, out)), { recursive: true });
    fs.writeFileSync(path.resolve(REPO_ROOT, out), report);
    console.error(`wrote ${out}`);
  }
  await terminateOcr();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exitCode = 1;
  await terminateOcr().catch(() => undefined);
});
