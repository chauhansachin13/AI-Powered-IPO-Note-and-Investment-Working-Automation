// CLI: open a new IPO case from a folder of its files, in one step, and print the time of each step.
//   npm run new-case -- --folder <dir> [--date YYYY-MM-DD] [--amount <₹ crore>] [--board MAINBOARD|SME]
//                       [--id <case id>] [--title <text>] [--policy <file>] [--exposure <file>]
//                       [--out <dir>] [--ai-plan]
//
// 1. Find the files: every PDF, XLSX and JSON file in the folder and its subfolders, and the files
//    in each zip archive there (the exchanges publish an IPO's documents as zip files; they are
//    unpacked beside the outputs). A file met twice (an archive and its unpacked copy) is read once;
//    a file of another kind, an empty file or a broken link is listed and left out.
// 2. Read each one (OCR for scanned pages; a file read before is taken from the cache) and set its
//    type from its name and its first page, as the New case screen does. A type found only from the
//    first page never opens the class the name gave (only public pages go to a model): such files
//    are listed for a person to check, and their class is written into the manifest. A file that
//    cannot be read is listed and left out; the run stops only when no IPO document was read.
// 3. Add the bank's Investment Policy and exposure summary when the folder has none: the files
//    given with --policy and --exposure, else those of the reference case.
// 4. Write the case manifest beside the outputs. A person who corrects a type there runs the case
//    again with `npm run case -- --manifest <file> --out <dir>`.
// 5. Extract, reconcile, calculate and check the policy; print what the case holds and lacks.
// 6. Write the outputs: IPO working, note (Word and PDF), exception report and audit trail.
// 7. With --ai-plan: the plan of Fill gaps with AI and its estimated cost. Nothing is sent; the
//    gaps are filled with AI on the New case screen's case, where people accept each suggestion.
// With --manifest-only it stops after step 4: the files listed and typed, nothing extracted (for an
// IPO whose answer key is still to be written). Each file is read twice, the second time from the
// cache; with VERIIPO_NO_CACHE set, OCR runs twice and the step times are longer.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useNodePlatform, terminateOcr, REPO_ROOT } from './nodePlatform';
import { buildCaseData, extractOptions, writeJson } from './buildCase';
import { loadDocument, readManifest, type CaseManifest, type ManifestDoc } from './loadCase';
import { boardFromCover, DEFAULT_CONFIDENTIALITY, detectDocType, DOC_TYPE_LABELS } from '../engine/catalog/sources';
import { classAfterRetype } from '../engine/ingest/registry';
import { runCase } from '../engine/pipeline';
import { generateOutputs } from '../engine/output';
import { DEMO_USERS } from '../engine/review/events';
import { gapFields, PRICES } from '../engine/ai/fill';
import { AI_DEFAULTS } from '../engine/ai/claude';
import { caseCorpus, estimate, planText } from './holdoutAi';
import { unpackZip, ZIP_FILE } from '../engine/ingest/archive';
import type { Confidentiality, DocType } from '../engine/types';

const READABLE = /\.(pdf|xlsx|json|zip)$/i;
const BANK_TYPES: DocType[] = ['INVESTMENT_POLICY', 'EXPOSURE_SUMMARY'];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/**
 * Every readable file and zip archive under a folder, in name order, and the others with the
 * reason they are left out. Hidden files and folders are left out without a word, and so is the
 * folder `skip` (the outputs, when they are written inside the folder read: a second run must not
 * read the first run's note as a source).
 */
export function filesUnder(dir: string, skip?: string): { files: string[]; left: string[] } {
  const files: string[] = [];
  const left: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (skip && path.resolve(p) === path.resolve(skip)) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(p); // follows a link to the file or folder it names
    } catch {
      left.push(`${p}: a link to nothing`);
      continue;
    }
    if (st.isDirectory()) {
      const sub = filesUnder(p, skip);
      files.push(...sub.files);
      left.push(...sub.left);
    } else if (!st.isFile()) continue;
    else if (!READABLE.test(e.name)) left.push(`${p}: only PDF, XLSX, JSON and zip files are read`);
    else if (st.size === 0) left.push(`${p}: the file is empty`);
    else files.push(p);
  }
  return { files, left };
}

/**
 * The class a manifest records for a file typed `type` whose name gave `byName`, where it is not the
 * type's default: a type found from the first page never opens the class the name gave.
 */
export function manifestClass(byName: DocType, type: DocType): Confidentiality | undefined {
  const cls = type === byName ? DEFAULT_CONFIDENTIALITY[type] : classAfterRetype(DEFAULT_CONFIDENTIALITY[byName], type);
  return cls === DEFAULT_CONFIDENTIALITY[type] ? undefined : cls;
}

/** The readable files and zip archives under a folder (see filesUnder). */
export const filesIn = (dir: string, skip?: string): string[] => filesUnder(dir, skip).files;

/**
 * The readable files of a zip archive, written to <into>/<archive name>/ under their own names
 * (a name met twice in one archive gets " (2)"). Returns their paths and what was left out.
 */
export function unpackArchive(zip: string, into: string): { files: string[]; left: string[] } {
  let z: ReturnType<typeof unpackZip>;
  try {
    z = unpackZip(new Uint8Array(fs.readFileSync(zip)));
  } catch (e) {
    return { files: [], left: [`the archive could not be opened (${e instanceof Error ? e.message : String(e)})`] };
  }
  const to = path.join(into, path.basename(zip).replace(ZIP_FILE, ''));
  fs.mkdirSync(to, { recursive: true });
  const used = new Set<string>();
  const files: string[] = [];
  for (const u of z.files) {
    let name = u.name;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = u.name.replace(/(\.[a-z0-9]+)?$/i, (ext) => ` (${k})${ext}`);
    used.add(name.toLowerCase());
    const p = path.join(to, name);
    fs.writeFileSync(p, u.bytes);
    files.push(p);
  }
  return { files, left: z.skipped };
}

/**
 * The files with each one met again left out (an archive and its unpacked copy, the same
 * advertisement saved twice): the same file twice would count as two sources that agree. Twins are
 * told apart by their SHA-256 checksum; the first in the list is kept.
 */
export function distinctFiles(files: string[]): { files: string[]; twins: [string, string][] } {
  const seen = new Map<string, string>();
  const out: string[] = [];
  const twins: [string, string][] = [];
  for (const f of files) {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const first = seen.get(sha);
    if (first) twins.push([f, first]);
    else {
      seen.set(sha, f);
      out.push(f);
    }
  }
  return { files: out, twins };
}

/** A path as a manifest keeps it: from the repository's folder when the file is inside it. */
const manifestPath = (abs: string) => (abs.startsWith(REPO_ROOT + path.sep) ? path.relative(REPO_ROOT, abs) : abs);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new-case';
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/** A path as printed: from the current folder, or in full when it is not under it. */
const shown = (p: string) => {
  const r = path.relative(process.cwd(), p);
  return r.startsWith('..') || path.isAbsolute(r) ? p : r || '.';
};
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function main() {
  const folder = arg('folder');
  if (!folder) {
    console.error('usage: npm run new-case -- --folder <dir> [--date YYYY-MM-DD] [--amount <₹ crore>] [--board MAINBOARD|SME] [--id <case id>] [--title <text>] [--policy <file>] [--exposure <file>] [--out <dir>] [--ai-plan] [--manifest-only]');
    process.exit(2);
  }
  const dir = path.resolve(process.cwd(), folder);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`${folder} is not a folder`);
  const date = arg('date') ?? todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date takes YYYY-MM-DD');
  const crore = Number(arg('amount') ?? '20');
  if (!(crore > 0)) throw new Error('--amount takes the proposed investment in ₹ crore, above zero');
  const boardArg = arg('board');
  if (boardArg && boardArg !== 'MAINBOARD' && boardArg !== 'SME') throw new Error('--board takes MAINBOARD or SME');
  const caseId = arg('id') ?? slug(path.basename(dir));
  const out = path.resolve(process.cwd(), arg('out') ?? path.join(REPO_ROOT, 'out', 'new-case', caseId));
  const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
  const times: [string, number][] = [];
  const t0 = Date.now();
  let t = t0;
  const lap = (step: string) => {
    const now = Date.now();
    times.push([step, now - t]);
    t = now;
  };

  useNodePlatform();
  console.log(`New case ${caseId} from ${dir}, appraisal date ${date}`);

  // 1-2. the files, read and typed
  const walk = filesUnder(dir, out);
  for (const l of walk.left) console.log(`  left out ${shown(l.slice(0, l.indexOf(': ')))}${l.slice(l.indexOf(': '))}`);
  const found = walk.files;
  if (!found.length) throw new Error(`No PDF, XLSX, JSON or zip file in ${dir}`);
  const files: string[] = [];
  for (const f of found) {
    if (!ZIP_FILE.test(f)) {
      files.push(f);
      continue;
    }
    // each archive in a folder of its own, named after where it sits: two archives of one name in
    // two subfolders do not mix
    const unpacked = unpackArchive(f, path.join(out, 'unpacked', path.dirname(path.relative(dir, f))));
    files.push(...unpacked.files);
    console.log(`  ${shown(f)}: ${unpacked.files.length} ${unpacked.files.length === 1 ? 'file' : 'files'} unpacked${unpacked.left.length ? `; left out: ${unpacked.left.join('; ')}` : ''}`);
  }
  lap('Find the files');
  const docs: ManifestDoc[] = [];
  let cover: string | null = null;
  const distinct = distinctFiles(files);
  console.log(`\nRead ${distinct.files.length} ${distinct.files.length === 1 ? 'file' : 'files'} (OCR for scanned pages; a file read before comes from the cache):`);
  for (const [twin, first] of distinct.twins) console.log(`  ${shown(twin)}: the same file as ${shown(first)}, read once`);
  const failed: string[] = [];
  const toCheck: string[] = [];
  for (const [k, abs] of distinct.files.entries()) {
    const name = path.basename(abs);
    const byName = detectDocType(name);
    const s = Date.now();
    // a line now and then while a long scan is read by OCR
    let shownAt = 0;
    const progress = (line: string) => {
      if (/^\s*OCR /.test(line) && Date.now() - shownAt > 20_000) {
        shownAt = Date.now();
        console.log(`  ... ${line.trim()} (file ${k + 1} of ${distinct.files.length})`);
      }
    };
    let L: Awaited<ReturnType<typeof loadDocument>>;
    try {
      L = await loadDocument({ path: abs, docType: byName }, analyst.id, new Date().toISOString(), progress);
    } catch (e) {
      failed.push(name);
      console.log(`  ${name}: could not be read (${e instanceof Error ? e.message : String(e)}); left out`);
      continue;
    }
    const first = L.parsed.pages[0]?.text ?? '';
    const type = detectDocType(name, first, L.doc.pageCount || L.parsed.pages.length);
    if ((type === 'RHP' || type === 'DRHP' || type === 'ABRIDGED_PROSPECTUS') && boardFromCover(first) && !cover) cover = name;
    // a type found from the first page keeps the class the name gave, or a closer one
    const doc: ManifestDoc = { path: manifestPath(abs), docType: type };
    const cls = manifestClass(byName, type);
    if (cls) {
      doc.confidentiality = cls;
      toCheck.push(`${name}: ${DOC_TYPE_LABELS[type]}, class kept at ${cls} (its pages are not sent to a language model; if it is a public document, set "confidentiality": "PUBLIC" for it in the manifest)`);
    }
    docs.push(doc);
    const from = type === byName ? 'name' : 'first page';
    const ocr = L.doc.ocrPages.length ? `, ${L.doc.ocrPages.length} by OCR` : '';
    console.log(`  ${name}: ${DOC_TYPE_LABELS[type]} (from its ${from}), ${L.doc.pageCount || L.parsed.pages.length} pages${ocr}, ${L.fromCache ? 'from the cache' : `read in ${secs(Date.now() - s)}`}`);
  }
  lap('Read the files and set their types');
  if (failed.length) console.log(`  not read: ${failed.join('; ')}`);
  if (!docs.some((d) => d.docType !== 'OTHER' && !BANK_TYPES.includes(d.docType!))) throw new Error('No document of the IPO could be read and typed: nothing to build a case from');
  if (toCheck.length) {
    console.log(`\nFor a person to check (typed from the first page; the class the file name gave is kept):`);
    for (const x of toCheck) console.log(`  ${x}`);
  }

  // 3. the bank's own documents
  const reference = readManifest('data/cases/tonbo.case.json');
  for (const type of BANK_TYPES) {
    if (docs.some((d) => d.docType === type)) continue;
    const given = arg(type === 'INVESTMENT_POLICY' ? 'policy' : 'exposure');
    const ref = reference.documents.find((d) => d.docType === type);
    const p = given ? manifestPath(path.resolve(process.cwd(), given)) : ref?.path;
    if (!p) continue;
    docs.push(given ? { path: p, docType: type } : { ...ref!, path: p });
    console.log(`  added the bank's ${DOC_TYPE_LABELS[type]}: ${p}${given ? '' : ' (that of the reference case; give another with --' + (type === 'INVESTMENT_POLICY' ? 'policy' : 'exposure') + ')'}`);
  }
  for (const type of ['RHP', ...BANK_TYPES] as DocType[]) if (!docs.some((d) => d.docType === type)) console.log(`  no ${DOC_TYPE_LABELS[type]} was found: the values it gives stay missing`);
  const board = (boardArg as 'MAINBOARD' | 'SME' | undefined) ?? (cover ? 'SME' : 'MAINBOARD');
  console.log(`  board: ${board === 'SME' ? 'SME' : 'Mainboard'}${boardArg ? ' (given)' : cover ? ` (the cover of ${cover} names an SME platform)` : ' (no SME platform on the prospectus cover; give --board SME if wrong)'}`);

  // 4. the manifest
  const manifest: CaseManifest = {
    caseId,
    title: arg('title') ?? `${path.basename(dir)} - IPO appraisal`,
    createdBy: analyst.id,
    createdAt: new Date().toISOString(),
    parameters: { appraisalDate: date, proposedAmountInr: Math.round(crore * 1e7), bidCategory: 'QIB', bidPrice: null, board },
    documents: docs,
  };
  fs.mkdirSync(out, { recursive: true });
  const manifestFile = path.join(out, `${caseId}.case.json`);
  writeJson(manifestFile, manifest);
  console.log(`\nManifest: ${shown(manifestFile)} (correct a type there and run: npm run case -- --manifest ${shown(manifestFile)} --out <dir>)`);
  if (process.argv.includes('--manifest-only')) {
    console.log('\n--manifest-only: nothing was extracted.');
    console.log('\nTime of each step:');
    for (const [step, ms] of times) console.log(`  ${step.padEnd(52)} ${secs(ms)}`);
    await terminateOcr();
    return;
  }

  // 5. the case
  const built = await buildCaseData(manifestFile, () => {}, extractOptions());
  const r = runCase(built.data);
  lap('Extract, reconcile, calculate and check the policy');
  const s = r.stats;
  console.log(`\n${r.note.title}`);
  console.log(`  values: ${s.withValue} of ${s.applicable} applicable fields; mandatory fields with a value ${s.mandatoryCoveragePct.toFixed(1)}%; traceable to a page ${s.traceabilityPct.toFixed(1)}%`);
  console.log(`  conflicts for a person: ${s.conflictsOpen}; missing critical: ${s.missingCritical}; missing other: ${s.missingNonCritical}`);
  console.log(`  calculations: ${s.metricsOk} of ${s.metricsTotal}; cross-checks passed ${s.crossChecksPassed} of ${s.crossChecksRun}; note sections populated ${s.sectionsPopulatedPct.toFixed(1)}%`);
  console.log(`  policy: ${r.policy.summary.indicativeOutcome}; open exceptions ${s.exceptionsOpen}`);
  const critical = Object.values(r.fields).filter((f) => f.status === 'missing' && f.mandatory === 'critical');
  if (critical.length) console.log(`  missing critical fields: ${critical.map((f) => f.label + (f.period ? ` (${f.period})` : '')).join('; ')}`);

  // 6. the outputs
  const written = await generateOutputs(r, analyst, new Date().toISOString());
  for (const f of written) fs.writeFileSync(path.join(out, f.name), f.bytes);
  lap('Write the outputs');
  console.log(`\nOutputs in ${shown(out)}: ${written.map((f) => f.name).join(', ')}`);

  // 7. the plan of Fill gaps with AI
  if (process.argv.includes('--ai-plan')) {
    const corpus = caseCorpus(built, r);
    const gaps = gapFields(r);
    const model = AI_DEFAULTS.model;
    const est = estimate(corpus, r, gaps, PRICES[model] ?? null);
    console.log(`\nFill gaps with AI, the plan (nothing was sent): ${gaps.length} gaps. ${planText(est, model)}`);
    lap('Plan Fill gaps with AI');
  }

  console.log('\nTime of each step:');
  for (const [step, ms] of times) console.log(`  ${step.padEnd(52)} ${secs(ms)}`);
  console.log(`  ${'In all'.padEnd(52)} ${secs(Date.now() - t0)}`);
  await terminateOcr();
}

// run as a command, not when a test imports filesIn
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await terminateOcr().catch(() => {});
    process.exit(1);
  });
}
