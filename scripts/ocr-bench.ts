// OCR benchmark on scanned pages whose figures were listed by hand from the page images
// (data/ocr-figures/: round D's six tuning pages, round E's ten, round F's ten; docs/EVALUATION.md
// section 11). Development data: these pages have all been looked at.
//
//   npx tsx scripts/ocr-bench.ts                     the in-app reading of each page (mode 4 and the
//                                                    second reading of rupee amounts) and mode 11
//   npx tsx scripts/ocr-bench.ts --round round-e     one round only (round-d, round-e, round-f)
//   npx tsx scripts/ocr-bench.ts --agree             also: where the two modes read the same place,
//                                                    do they agree, and is the figure right?
//   npx tsx scripts/ocr-bench.ts --width 3600        render width in pixels (default 2600, as in the app)
//   npx tsx scripts/ocr-bench.ts --settle            also: the in-app reading after the figure rules of
//                                                    ocr/figureForm.ts (form, choice, third reading)
//   npx tsx scripts/ocr-bench.ts --loader            the page loader itself (pdf/load.ts: both readings,
//                                                    the rupee rule, the figure rules), with and without
//                                                    the figure rules: the text every reader sees
//
// A figure counts as read when the page's text holds it exactly (the rupee sign and trailing
// punctuation aside), as many times as the hand list has it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { applyRupeeSecondReading, rupeeCheckRegions } from '../src/engine/ocr/rupee';
import { RUPEE_SECOND_READING_LANG } from '../src/engine/ocr/settings';
import type { OcrPage, OcrWord } from '../src/engine/platform';
import { compareReadings, comparedFigure } from '../src/engine/ocr/agree';
import { settleFigures } from '../src/engine/ocr/figureForm';
import { FIGURE_MARGIN, FIGURE_ZOOM } from '../src/engine/ocr/settings';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const round = arg('round');
const width = Number(arg('width') ?? 2600);
const agree = process.argv.includes('--agree');
const settle = process.argv.includes('--settle');

const pf = useNodePlatform();
const items = fs
  .readFileSync(path.join(ROOT, 'data/ocr-figures/pages.txt'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    const [pdf, page, exp] = l.split('|');
    return { pdf, page: Number(page), round: exp.split('/')[0], exp: JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ocr-figures', exp), 'utf8')) as Record<string, number> };
  })
  .filter((x) => !round || x.round === round)
  // --only a,b: pages whose file name holds one of these words (to look at chosen pages, such as the low-resolution scans)
  .filter((x) => !arg('only') || arg('only')!.split(',').some((w) => x.pdf.toLowerCase().includes(w.toLowerCase())));

/** A word as the hand lists write a figure: no rupee sign in front, no punctuation after. */
export const figureKey = (t: string) =>
  t
    .replace(/^[|[\](){}:;'"`~_—–-]+|[|[\](){}:;'"`~_—–]+$/g, '')
    .replace(/[.,;:*"'’”]+$/, '')
    .replace(/^(?:Rs\.?|[₹X%T¥])(?=\d)/, '');

function score(words: string[], expected: Record<string, number>) {
  const have: Record<string, number> = {};
  for (const w of words) for (const t of w.split(/\s+/).filter(Boolean)) have[figureKey(t)] = (have[figureKey(t)] ?? 0) + 1;
  let got = 0;
  let want = 0;
  for (const [k, n] of Object.entries(expected)) {
    want += n;
    got += Math.min(n, have[k] ?? 0);
  }
  return { got, want };
}

const wordsOf = (p: OcrPage): OcrWord[] => p.lines.flatMap((l) => l.words).filter((w) => w.text.trim());
const overlap = (a: OcrWord, b: OcrWord) => {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
};

type Tally = { got: number; want: number; s: number };
const totals: Record<string, Record<string, Tally>> = {};
const add = (r: string, k: string, got: number, want: number, s: number) => {
  const t = ((totals[r] ??= {})[k] ??= { got: 0, want: 0, s: 0 });
  t.got += got;
  t.want += want;
  t.s += s;
};
// agreement of the two modes on the figures of the in-app reading
const tally = () => ({ same: { n: 0, firstRight: 0, secondRight: 0 }, partial: { n: 0, firstRight: 0, secondRight: 0 }, differ: { n: 0, firstRight: 0, secondRight: 0 } });
const ag = tally();
// the same, for formatted figures only (a group separator, a decimal point or a per cent sign), the
// kind the hand lists hold; a bare number may be a date, a footnote or a phone number, which they do not
const fm = tally();
const FORMATTED = /^\d{1,3}(?:,\d{2,3})+(?:\.\d+)?%?$|^\d+\.\d+%?$|^\d+(?:\.\d+)?%$/;

if (process.argv.includes('--loader')) {
  // each file parsed once per setting, as the application parses it; the benchmark's pages scored
  const { parsePdf } = await import('../src/engine/pdf/load');
  for (const rules of [false, true]) {
    const parsed = new Map<string, Awaited<ReturnType<typeof parsePdf>>>();
    for (const it of items) {
      if (!parsed.has(it.pdf)) parsed.set(it.pdf, await parsePdf(it.pdf, new Uint8Array(fs.readFileSync(path.join(ROOT, it.pdf))), { ocr: 'auto', ocrTargetWidth: width, figureRules: rules }));
      const pg = parsed.get(it.pdf)!.pages[it.page - 1];
      const s = score([pg.text], it.exp);
      add(it.round, rules ? 'loader with the figure rules' : 'loader without them', s.got, s.want, 0);
      if (rules) console.log(`${it.round} ${path.basename(it.pdf).slice(0, 40).padEnd(40)} p${it.page}  ${s.got}/${s.want}, ${pg.ocrReadings?.changed?.length ?? 0} changed`);
    }
  }
  for (const [r, ks] of Object.entries(totals)) console.log(`${r}: ${Object.entries(ks).map(([k, t]) => `${k} ${t.got}/${t.want} (${((100 * t.got) / t.want).toFixed(1)}%)`).join('; ')}`);
  await terminateOcr();
  process.exit(0);
}

for (const it of items) {
  const data = new Uint8Array(fs.readFileSync(path.join(ROOT, it.pdf)));
  const pdf = await pf.pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) }).promise;
  const page = await pdf.getPage(it.page);
  const vp = page.getViewport({ scale: 1 });
  const rendered = await pf.renderPage(page, Math.max(1, Math.min(4, width / vp.width)));
  let t0 = Date.now();
  const raw = await pf.ocr(rendered.image, 'eng');
  let first = raw;
  const regions = rupeeCheckRegions(first);
  const rupeeRead = regions.length && pf.keepRegions ? await pf.ocr(await pf.keepRegions(rendered.image, regions), RUPEE_SECOND_READING_LANG, { layout: 'sparse' }) : null;
  if (rupeeRead) first = applyRupeeSecondReading(first, rupeeRead).page;
  const s1 = (Date.now() - t0) / 1000;
  t0 = Date.now();
  const second = await pf.ocr(rendered.image, 'eng', { layout: 'sparse', preprocess: 'thin-rules' });
  const s2 = (Date.now() - t0) / 1000;
  const a = score(wordsOf(first).map((w) => w.text), it.exp);
  const b = score(wordsOf(second).map((w) => w.text), it.exp);
  add(it.round, 'in-app (mode 4 + rupee)', a.got, a.want, s1);
  add(it.round, 'mode 11', b.got, b.want, s2);
  let line = `${it.round} ${path.basename(it.pdf).slice(0, 40).padEnd(40)} p${it.page}  in-app ${a.got}/${a.want}  mode 11 ${b.got}/${b.want}`;
  if (settle) {
    // as the page loader does it (pdf/load.ts): compared by place, rupee signs put right, then the figure rules
    t0 = Date.now();
    let marked = compareReadings(raw, second).page;
    if (rupeeRead) marked = applyRupeeSecondReading(marked, rupeeRead).page;
    const third = async (w: OcrWord) => {
      const cut = await pf.cutOut!(rendered.image, { x0: w.x0 - FIGURE_MARGIN, y0: w.y0 - FIGURE_MARGIN, x1: w.x1 + FIGURE_MARGIN, y1: w.y1 + FIGURE_MARGIN }, FIGURE_ZOOM);
      return (await pf.ocr(cut, 'eng', { layout: 'line' })).lines.map((l) => l.text).join(' ');
    };
    const settled = await settleFigures(marked, it.page, third);
    const c = score(wordsOf(settled.page).map((w) => w.text), it.exp);
    add(it.round, 'in-app with the figure rules', c.got, c.want, s1 + (Date.now() - t0) / 1000);
    line += `  with the figure rules ${c.got}/${c.want} (${settled.changes.length} changed)`;
  }
  if (agree) {
    const left: Record<string, number> = { ...it.exp };
    const take = (k: string) => {
      if ((left[k] ?? 0) > 0) {
        left[k]--;
        return true;
      }
      return false;
    };
    // as the page loader does it (pdf/load.ts): the two readings compared by place, then the rupee
    // signs put right, then each figure classed by comparedFigure (ocr/agree.ts)
    let marked = compareReadings(raw, second).page;
    if (rupeeRead) marked = applyRupeeSecondReading(marked, rupeeRead).page;
    const p = { same: 0, partial: 0, differ: 0 };
    for (const w of wordsOf(marked).filter((x) => /\d/.test(x.text))) {
      const k = figureKey(w.text.trim());
      const cls = w.agreed ? 'same' : w.second === undefined || w.second === '' ? 'partial' : comparedFigure(w.text, w.second);
      p[cls]++;
      // each figure is looked up in the hand list once, and counted in every tally it belongs to
      const firstRight = take(k);
      const secondRight = !firstRight && cls === 'differ' && !!w.second && take(figureKey(w.second.trim()));
      for (const t of FORMATTED.test(k) ? [ag, fm] : [ag]) {
        t[cls].n++;
        if (firstRight) t[cls].firstRight++;
        if (secondRight) t[cls].secondRight++;
      }
    }
    line += `  same ${p.same}, partial ${p.partial}, differ ${p.differ}`;
  }
  console.log(line);
  await pdf.destroy?.();
}
for (const [r, ks] of Object.entries(totals)) console.log(`${r}: ${Object.entries(ks).map(([k, t]) => `${k} ${t.got}/${t.want} (${((100 * t.got) / t.want).toFixed(1)}%, ${t.s.toFixed(0)} s)`).join('; ')}`);
if (agree) {
  const pc = (n: number, d: number) => `${n}/${d} (${d ? ((100 * n) / d).toFixed(1) : '0'}%)`;
  for (const [name, t] of [['All figure words of the in-app reading', ag], ['Formatted figures only (separators, decimals or %)', fm]] as const)
    console.log(`${name}: same ${t.same.n}, right ${pc(t.same.firstRight, t.same.n)}; partial or nothing ${t.partial.n}, right ${pc(t.partial.firstRight, t.partial.n)}; another figure ${t.differ.n}: in-app right ${pc(t.differ.firstRight, t.differ.n)}, mode 11 right ${t.differ.secondRight}`);
}
await terminateOcr();
