// npx tsx tests/policyBench/run.ts dev|locked [--detail]
// right: one value, the expected one. ask: several values, the expected one among them (a person
// picks). wrong: a value that is not the policy's, with the right one not offered. missed: no value.
import { newContext } from '../../src/engine/extract/common';
import { extractPolicy } from '../../src/engine/extract/policy';
import { DEV, type BenchPolicy } from './dev';
import type { Line, ParsedDocument, ParsedPage, SourceDocument } from '../../src/engine/types';
const X = [72, 250, 420];
export function toParsed(p: BenchPolicy): ParsedDocument {
  const pages = p.pages.map((texts, i) => {
    const lines = texts.map((t, j) => {
      const y = 760 - j * 14;
      const cells = t.split('\t').map((c, k) => ({ text: c, x0: X[k], x1: X[k] + c.length * 4.5, y, h: 8 })).filter((c) => c.text);
      return { y, x0: cells[0].x0, x1: cells[cells.length - 1].x1, h: 8, text: cells.map((c) => c.text).join(' '), cells } as Line;
    });
    return { pageNo: i + 1, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'ocr', ocrConfidence: 91, section: null } as unknown as ParsedPage;
  });
  return { pages, warnings: [] } as unknown as ParsedDocument;
}
const CR = new Set(['pol.minMcap', 'pol.maxIndustryGroup', 'pol.maxIssuer', 'pol.annualLimit', 'pol.ipoSubLimit']);
export type Verdict = 'right' | 'ask' | 'wrong' | 'missed';
export function score(p: BenchPolicy): { key: string; verdict: Verdict; got: string }[] {
  const doc = { docId: 'b', key: 'S1', fileName: 'policy.pdf', docType: 'INVESTMENT_POLICY' } as unknown as SourceDocument;
  const ctx = newContext(doc, toParsed(p));
  extractPolicy(ctx);
  const vals = (k: string) => [...new Set(ctx.out.filter((c) => c.fieldKey === k).map((c) => (CR.has(k) ? Math.round(Number(c.value) / 1e3) / 1e4 : c.value)).map(String))];
  const norm = (s: unknown) => String(s).toUpperCase();
  return [
    ...Object.entries(p.want).map(([key, w]) => {
      const v = vals(key);
      const hit = v.some((x) => norm(x) === norm(w));
      return { key, verdict: (!v.length ? 'missed' : hit ? (v.length === 1 ? 'right' : 'ask') : 'wrong') as Verdict, got: `want ${w} got ${v.join(' / ') || '-'}` };
    }),
    ...(p.none ?? []).map((key) => ({ key, verdict: (vals(key).length ? 'wrong' : 'right') as Verdict, got: `want none got ${vals(key).join(' / ') || '-'}` })),
  ];
}
export function total(set: BenchPolicy[], detail = false) {
  const t = { right: 0, ask: 0, wrong: 0, missed: 0, n: 0 };
  for (const p of set) {
    const s = score(p);
    const c = { right: 0, ask: 0, wrong: 0, missed: 0 };
    for (const r of s) { c[r.verdict]++; t[r.verdict]++; t.n++; }
    console.log(`${p.name.padEnd(62)} right ${c.right}/${s.length}  ask ${c.ask}  wrong ${c.wrong}  missed ${c.missed}`);
    if (detail) for (const r of s) if (r.verdict !== 'right') console.log(`    ${r.verdict.padEnd(7)}${r.key.padEnd(22)}${r.got}`);
  }
  console.log(`TOTAL right ${t.right}/${t.n} (${((100 * t.right) / t.n).toFixed(1)}%)  ask ${t.ask}  wrong ${t.wrong}  missed ${t.missed}`);
  return t;
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('policyBench/run.ts')) {
  (async () => {
    const which = process.argv[2] ?? 'dev';
    total(which === 'locked' ? (await import('./locked')).LOCKED : DEV, process.argv.includes('--detail'));
  })();
}
