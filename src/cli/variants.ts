// Policy and exposure variants made by people (data/internal/variants/<name>/): each holds a policy
// extract and/or an exposure summary written, printed and scanned by hand, and expected.json with
// the values a person wrote down for them. This reads each file with the same readers as a case and
// compares what was read with what was expected. Nothing is sent to a model.
//
//   npx tsx src/cli/variants.ts [--dir data/internal/variants]
//
// A threshold read wrong is the failure that matters: the run exits with 1. A threshold not read
// is reported too; its check goes to manual review, which is safe but costs the analyst time.

import fs from 'node:fs';
import path from 'node:path';
import { loadDocument } from './loadCase';
import { REPO_ROOT, terminateOcr, useNodePlatform } from './nodePlatform';
import { extractDocument } from '../engine/extract';
import { clauseLocator } from '../engine/extract/policy';
import type { Candidate, DocType, FieldValue } from '../engine/types';

interface ExpectedThreshold {
  /** the threshold as a number or words; an amount may be given in crore instead */
  value?: string | number;
  crore?: number;
  /** the clause as printed: "4.1", "4(a)", "Para 5" */
  clause?: string;
  page?: number;
  /** the policy has no clause on it (only for VeriIPO's own check, the age of exposure data) */
  absent?: boolean;
}

interface Expected {
  variant?: string;
  notes?: string;
  policy?: { file: string; version?: string; effectiveDate?: string; thresholds: Record<string, ExpectedThreshold> };
  exposure?: { file: string; asOf?: string; values?: Record<string, number>; crore?: Record<string, number> };
}

const same = (a: FieldValue | undefined, b: string | number) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9) : String(a ?? '').toUpperCase() === String(b).toUpperCase();

async function readFile(dir: string, file: string, docType: DocType): Promise<{ out: Candidate[]; notes: string[]; absent: string[] }> {
  const L = await loadDocument({ path: path.relative(REPO_ROOT, path.join(dir, file)), docType }, 'u-priya', new Date().toISOString(), () => {});
  const ctx = extractDocument(L.doc, L.parsed);
  return { out: ctx.out, notes: ctx.notes, absent: (ctx.fieldNotes ?? []).filter((n) => n.absent).flatMap((n) => n.keys) };
}

async function main() {
  const i = process.argv.indexOf('--dir');
  const root = path.resolve(REPO_ROOT, i > 0 ? process.argv[i + 1] : 'data/internal/variants');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'expected.json'))) : [];
  if (!dirs.length) {
    console.log(`No variants with an expected.json under ${path.relative(REPO_ROOT, root)}: waiting for people (see its README.md).`);
    return;
  }
  useNodePlatform();
  let wrong = 0;
  let unread = 0;
  let right = 0;
  for (const d of dirs) {
    const dir = path.join(root, d);
    const exp: Expected = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
    console.log(`\n${d}${exp.notes ? `: ${exp.notes}` : ''}`);
    const report = (ok: 'right' | 'wrong' | 'not read', what: string, detail: string) => {
      if (ok === 'right') right++;
      else if (ok === 'wrong') wrong++;
      else unread++;
      console.log(`  ${ok.padEnd(8)} ${what.padEnd(26)} ${detail}`);
    };
    if (exp.policy) {
      const got = await readFile(dir, exp.policy.file, 'INVESTMENT_POLICY');
      const find = (k: string) => got.out.find((c) => c.fieldKey === k);
      for (const [k, want] of [['pol.version', exp.policy.version], ['pol.effectiveDate', exp.policy.effectiveDate]] as const) {
        if (want === undefined) continue;
        const c = find(k);
        report(!c ? 'not read' : same(c.value, want) ? 'right' : 'wrong', k, `expected ${want}, read ${c ? String(c.value) : '-'}`);
      }
      for (const [k, t] of Object.entries(exp.policy.thresholds)) {
        const c = find(k);
        if (t.absent) {
          const said = got.absent.includes(k);
          report(c ? 'wrong' : said ? 'right' : 'not read', k, `expected no clause on it; ${c ? `read ${String(c.value)} from ${c.citation.locator}` : said ? 'recorded as not in this policy' : 'left for a person'}`);
          continue;
        }
        const want = t.crore !== undefined ? t.crore * 1e7 : t.value;
        if (want === undefined) continue;
        if (!c) {
          report('not read', k, `expected ${t.crore !== undefined ? `Rs. ${t.crore} crore` : want}${t.clause ? ` in ${clauseLocator(t.clause)}` : ''}; its check goes to manual review`);
          continue;
        }
        const valueOk = same(c.value, want);
        const clauseOk = !t.clause || c.citation.locator === clauseLocator(t.clause);
        const pageOk = !t.page || c.citation.page === t.page;
        report(valueOk && clauseOk && pageOk ? 'right' : 'wrong', k, `expected ${String(want)}${t.clause ? ` in ${clauseLocator(t.clause)}` : ''}${t.page ? ` p.${t.page}` : ''}; read ${String(c.value)} in ${c.citation.locator ?? '-'} p.${c.citation.page ?? '-'}`);
      }
      for (const n of got.notes) console.log(`  note     ${n}`);
    }
    if (exp.exposure) {
      const got = await readFile(dir, exp.exposure.file, 'EXPOSURE_SUMMARY');
      const find = (k: string) => got.out.find((c) => c.fieldKey === k);
      if (exp.exposure.asOf) {
        const c = find('exp.asOf');
        report(!c ? 'not read' : same(c.value, exp.exposure.asOf) ? 'right' : 'wrong', 'exp.asOf', `expected ${exp.exposure.asOf}, read ${c ? String(c.value) : '-'}`);
      }
      const values = { ...(exp.exposure.values ?? {}), ...Object.fromEntries(Object.entries(exp.exposure.crore ?? {}).map(([k, v]) => [k, v * 1e7])) };
      for (const [k, want] of Object.entries(values)) {
        const c = find(k);
        report(!c ? 'not read' : same(c.value, want) ? 'right' : 'wrong', k, `expected ${want}, read ${c ? `${String(c.value)} at ${c.citation.locator ?? '-'}` : '-'}`);
      }
      for (const n of got.notes) console.log(`  note     ${n}`);
    }
  }
  console.log(`\n${dirs.length} variants: ${right} right, ${wrong} wrong, ${unread} not read`);
  await terminateOcr();
  if (wrong) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
