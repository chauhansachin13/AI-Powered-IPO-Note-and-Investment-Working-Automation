// Answer-key template for a new round of IPOs (docs/accuracy-kit/NEW_ROUND_CHECKLIST.md). It writes
// an empty answer key for one case into data/gold-drafts/<case>.json, for two people to fill in by
// hand from the pages before the engine is ever run on that IPO, and it checks a filled draft before
// people move it to data/gold/<case>.json, where `npm run holdout` reads it.
//
//   npx tsx scripts/gold-template.ts --case <name> --periods FY2024,FY2025,FY2026,3M2026-06
//        [--board SME] [--price-dependent <id>,<id>] [--calculations] [--force]
//   npx tsx scripts/gold-template.ts --check <name>        checks data/gold-drafts/<name>.json
//   npx tsx scripts/gold-template.ts --list [--board SME]  what each value of the template means
//
// The template holds every value holdout can score on the pre-bid run of a new IPO, once (a figure
// of the financial statements once for each period given), each with empty slots: null for a
// number, "" for a text or a date, [""] for a list. The script writes nowhere but
// data/gold-drafts/: a path into data/gold/ is refused, also through "..", a symbolic link or an
// odd case name, and an existing draft is overwritten only with --force. Holdout reads data/gold/
// only, so a draft is never scored where it is; --check refuses a draft that still has an empty
// slot, and people run it before they move the file. Its findings name fields, never their values.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIELDS, FIELD_MAP, splitFieldId } from '../src/engine/catalog/fields';
import { comparePeriods, periodFromKey } from '../src/engine/catalog/periods';
import { computeMetrics } from '../src/engine/calc/metrics';
import { DEFAULT_PARAMS } from '../src/engine/params';
import type { Board, FieldDef, Unit } from '../src/engine/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A refusal or a wrong argument: the message is for the person at the keyboard. */
export class TemplateError extends Error {}

// ---------------------------------------------------------------------------------------------
// The shape of an answer key, as the scorers read it
// ---------------------------------------------------------------------------------------------

/** One value (src/cli/holdout.ts reads id, value, accept, file, page, evidence and image). */
export interface KeyField {
  id: string;
  value: number | string | string[] | null;
  file: string;
  page: number | null;
  evidence: string;
  /** other readings that are also right */
  accept?: (number | string | string[])[];
  /** read from the page image: the page has no usable text */
  image?: boolean;
  /** how the value was added up from printed lines */
  derived?: string;
}

/** A share count the documents give only at the cap and at the floor of the price band. */
export interface KeyPriceDependent {
  id: string;
  atCap: number | null;
  atFloor: number | null;
  file: string;
  page: number | null;
  evidence: string;
}

/** A calculation worked out by hand: plain arithmetic on printed figures, in rupees (src/cli/eval.ts). */
export interface KeyCalculation {
  id: string;
  expr: string;
  note?: string;
}

export interface KeyTable {
  columns: string[];
  rows: (string | number | null)[][];
}

/** A value no scorer compares yet, kept for a later one. */
export interface KeyNotScored {
  id: string;
  value: string | string[] | KeyTable | null;
  file: string;
  page: number | null;
  evidence: string;
}

/** Who wrote the values and who checked each of them on its page (initials, not names). */
export interface KeyReview {
  writtenBy: string;
  writtenOn: string;
  checkedBy: string;
  checkedOn: string;
}

export interface AnswerKey {
  caseId: string;
  scenario: 'pre-bid';
  appraisalDate: string;
  note: string;
  review: KeyReview;
  fields: KeyField[];
  priceDependent: KeyPriceDependent[];
  calculations?: KeyCalculation[];
  notScored?: KeyNotScored[];
}

const FIELD_KEYS = ['id', 'value', 'file', 'page', 'evidence', 'accept', 'image', 'derived'];
const PRICE_KEYS = ['id', 'atCap', 'atFloor', 'file', 'page', 'evidence'];
const CALC_KEYS = ['id', 'expr', 'note'];
const NOT_SCORED_KEYS = ['id', 'value', 'file', 'page', 'evidence'];
const REVIEW_KEYS = ['writtenBy', 'writtenOn', 'checkedBy', 'checkedOn'];
const TOP_KEYS = ['caseId', 'scenario', 'appraisalDate', 'note', 'review', 'fields', 'priceDependent', 'calculations', 'notScored'];
const TOP_REQUIRED = ['caseId', 'scenario', 'appraisalDate', 'note', 'review', 'fields', 'priceDependent'];

// ---------------------------------------------------------------------------------------------
// What holdout can score on a new IPO
// ---------------------------------------------------------------------------------------------

/** Catalog fields no reader takes from the documents a new case has, and why. */
const NO_READER: Record<string, string> = {
  'issuer.industry': "the bank's own industry classification: the documents do not print it",
  'issuer.group': 'the business group the engine derives from the promoters for the group limit: the documents do not print it as such',
  'cap.promoterPostPct': 'read only from public snapshots, which a new case does not have; work it out as the calculation promoterPostPct instead',
  'anchor.lockIn50End': 'read only from public snapshots, which a new case does not have',
  'anchor.lockInRestEnd': 'read only from public snapshots, which a new case does not have',
};

/** Why holdout cannot score a catalog field on a new IPO today; null when it can. */
export function whyNotScored(def: FieldDef): string | null {
  if (def.confidentiality === 'CONFIDENTIAL' || def.confidentiality === 'RESTRICTED')
    return 'read from the synthetic policy and exposure files, which are the same in every case';
  if (def.unit === 'TABLE') return 'a table: holdout does not compare tables (people check them row by row on their pages after the first run)';
  if (def.compare === 'none') return 'text that each source words differently: holdout would need the very same words';
  if (def.changeable || def.condition === 'postListing' || def.condition === 'afterOpen')
    return 'known only after the issue opens or lists: holdout scores the appraisal before bidding';
  return NO_READER[def.key] ?? null;
}

/** The catalog fields the answer key of a new IPO can hold, in catalog order. */
export function scoredFields(board: Board = 'MAINBOARD'): FieldDef[] {
  return FIELDS.filter((d) => whyNotScored(d) === null && d.applicableTo.includes(board));
}

/** Every id of the template: a field once, a statement figure once for each of its periods. */
export function templateIds(periods: string[], board: Board = 'MAINBOARD'): string[] {
  return scoredFields(board).flatMap((d) =>
    d.periodic ? periods.filter((p) => d.periods !== 'annual' || periodFromKey(p)?.kind === 'FY').map((p) => `${d.key}@${p}`) : [d.key],
  );
}

/** Share counts that the documents may give only at the cap and the floor (an offer sized in rupees). */
export function mayDependOnPrice(id: string): boolean {
  const def = FIELD_MAP[id];
  // the bid lot is fixed with the price band, so it is the same at the cap and at the floor
  if (!def || id === 'issue.lotSize') return false;
  return !def.periodic && def.unit === 'SHARES' && whyNotScored(def) === null && (def.group === 'issue' || id === 'cap.postIssueShares' || id === 'cap.promoterOfsShares');
}

/** Values holdout compares word for word with the engine's own wording (case and spacing aside). */
const WORDS: Record<string, string[]> = {
  'issue.type': ['Fresh issue', 'Offer for sale', 'Fresh issue and offer for sale'],
  'issue.board': ['Mainboard', 'SME'],
  'rating.outlook': ['Stable', 'Positive', 'Negative', 'Developing'],
};
const LIST_WORDS: Record<string, string[]> = { 'issue.exchanges': ['BSE', 'NSE'] };
const FORMS: Record<string, [RegExp, string]> = {
  'rating.longTerm': [/^(?:AAA|(?:AA|A|BBB|BB|B)[+-]?|C|D)$/, 'the long-term grade only, in capitals, without the agency (for example AA+)'],
  'rating.shortTerm': [/^(?:A[1-4]\+?|D)$/, 'the short-term grade only, in capitals, without the agency (for example A1+)'],
  'issuer.cin': [/^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/, 'the 21-character corporate identity number, in capitals'],
  'mkt.symbol': [/^[A-Z0-9&-]{2,20}$/, 'the exchange symbol, in capitals'],
};

const UNIT_HELP: Record<Unit, string> = {
  INR: 'rupees: the printed figure times its scale (crore 1,00,00,000; million 10,00,000; lakh 1,00,000)',
  INR_PER_SHARE: 'rupees per share, as printed',
  SHARES: 'a number of shares, a whole number',
  PCT: 'a percent number: 12.5 for 12.5%',
  TIMES: 'times, as printed: 24.5 for 24.5x',
  DAYS: 'days, as printed',
  COUNT: 'a whole number',
  DATE: 'a date written YYYY-MM-DD',
  TEXT: 'text as printed',
  LIST: 'a list of texts: ["first", "second"]',
  TABLE: 'a table',
};

/** Values for a later scorer: the new fields of the note that holdout does not compare. */
const LITIGATION_COLUMNS = [
  'Name of entity (by or against)',
  'Criminal proceedings',
  'Tax proceedings',
  'Statutory or regulatory actions',
  'Disciplinary actions against promoters',
  'Material civil litigation',
  'Aggregate amount involved in rupees',
];
function notScoredSlots(): KeyNotScored[] {
  return [
    { id: 'objects.summary', value: '', file: '', page: null, evidence: '' },
    { id: 'objects.freshIssueUse', value: { columns: ['Object', 'Amount in rupees'], rows: [['', null]] }, file: '', page: null, evidence: '' },
    { id: 'risk.litigation', value: { columns: LITIGATION_COLUMNS, rows: [['', null, null, null, null, null, null]] }, file: '', page: null, evidence: '' },
    { id: 'strengths', value: [''], file: '', page: null, evidence: '' },
  ];
}
/** Ids the notScored section may hold: strengths, and the public tables and free texts of the catalog. */
export function notScoredIds(): string[] {
  const internal = (d: FieldDef) => d.confidentiality === 'CONFIDENTIAL' || d.confidentiality === 'RESTRICTED';
  return ['strengths', ...FIELDS.filter((d) => !internal(d) && (d.unit === 'TABLE' || d.compare === 'none')).map((d) => d.key)];
}

// ---------------------------------------------------------------------------------------------
// The template
// ---------------------------------------------------------------------------------------------

/**
 * A period id the engine can make: FY2026, or 1 to 12 months to the end of a month (3M2026-06;
 * twelve months to 31 March are FY). Checked before periodFromKey, which fails on a month 00 or 13.
 */
function isPeriodKey(p: string | null | undefined): p is string {
  return !!p && /^(?:FY\d{4}|(?:[1-9]|1[0-2])M\d{4}-(?:0[1-9]|1[0-2]))$/.test(p) && !/^12M\d{4}-03$/.test(p) && periodFromKey(p)?.key === p;
}

/** The periods given for the statement figures, checked and in order: the years, then the part-years. */
export function readPeriods(list: string[]): { periods: string[]; warnings: string[] } {
  const periods: string[] = [];
  const warnings: string[] = [];
  for (const raw of list.map((s) => s.trim()).filter(Boolean)) {
    const p = isPeriodKey(raw) ? periodFromKey(raw) : null;
    if (!p) throw new TemplateError(`"${raw}" is not a period. Write FY2026 for the year to 31 March 2026, or 3M2026-06 for the three months to 30 June 2026.`);
    if (periods.includes(raw)) throw new TemplateError(`${raw} is given twice.`);
    if (p.kind === 'STUB' && ((+p.endDate.slice(5, 7) - 3 + 12) % 12 || 12) !== p.months) warnings.push(`${raw} does not start on 1 April: check that it is the period the RHP shows.`);
    periods.push(raw);
  }
  if (!periods.some((k) => periodFromKey(k)?.kind === 'FY')) throw new TemplateError('Give at least one fiscal year with --periods (for example FY2024,FY2025,FY2026,3M2026-06).');
  const kind = (k: string) => (periodFromKey(k)?.kind === 'FY' ? 0 : 1);
  periods.sort((a, b) => kind(a) - kind(b) || comparePeriods(a, b));
  return { periods, warnings };
}

/** About ten calculations people can work out from the public documents alone, as the engine defines them (src/engine/calc/metrics.ts). */
export function calculationSlots(periods: string[]): KeyCalculation[] {
  const years = periods.filter((p) => periodFromKey(p)?.kind === 'FY');
  const L = years[years.length - 1];
  const F = years[0];
  const prior = `FY${+L.slice(2) - 1}`;
  const out: KeyCalculation[] = [
    { id: 'mcapAtCap', expr: '', note: 'post-issue equity shares x cap price' },
    { id: 'peAtCap', expr: '', note: `cap price / diluted EPS ${L}` },
    { id: 'pbAtCap', expr: '', note: `post-issue equity shares x cap price / total equity at the end of ${L}` },
    { id: 'offerSizeAtCap', expr: '', note: 'offer shares x cap price - employee reservation shares x employee discount' },
    { id: `ebitda@${L}`, expr: '', note: `profit before exceptional items and tax + finance costs + depreciation and amortisation - other income, ${L}` },
    { id: `ebitdaMargin@${L}`, expr: '', note: `EBITDA / revenue from operations x 100, ${L}` },
    { id: `patMargin@${L}`, expr: '', note: `profit after tax / total income x 100, ${L}` },
  ];
  if (years.includes(prior)) out.push({ id: `revenueGrowth@${L}`, expr: '', note: `(revenue ${L} / revenue ${prior} - 1) x 100` });
  if (F !== L) out.push({ id: 'revenueCagr', expr: '', note: `(Math.pow(revenue ${L} / revenue ${F}, 1 / ${+L.slice(2) - +F.slice(2)}) - 1) x 100` });
  out.push({ id: 'anchorAmount', expr: '', note: 'anchor shares x anchor price' });
  return out;
}

export interface TemplateOptions {
  /** the periods of the restated statements: FY2024, FY2025, FY2026, 3M2026-06 */
  periods: string[];
  board?: Board;
  /** share counts the documents give only at the cap and the floor */
  priceDependent?: string[];
  /** add the calculation slots (for two of the six IPOs) */
  calculations?: boolean;
}

function emptyValue(def: FieldDef): KeyField['value'] {
  if (def.unit === 'LIST') return [''];
  return def.unit === 'TEXT' || def.unit === 'DATE' ? '' : null;
}

/** An empty answer key: every value holdout can score, each with empty slots. */
export function makeTemplate(o: TemplateOptions): { key: AnswerKey; warnings: string[] } {
  const board = o.board ?? 'MAINBOARD';
  if (board !== 'MAINBOARD' && board !== 'SME') throw new TemplateError('The board is MAINBOARD or SME.');
  const { periods, warnings } = readPeriods(o.periods);
  const ids = templateIds(periods, board);
  const pd = new Set(o.priceDependent ?? []);
  for (const id of pd)
    if (!mayDependOnPrice(id) || !ids.includes(id))
      throw new TemplateError(`${id} cannot be a price-dependent value. These can: ${ids.filter(mayDependOnPrice).join(', ')}.`);
  const empty = { file: '', page: null, evidence: '' };
  const key: AnswerKey = {
    caseId: '',
    scenario: 'pre-bid',
    appraisalDate: '',
    note: '',
    review: { writtenBy: '', writtenOn: '', checkedBy: '', checkedOn: '' },
    fields: ids.filter((id) => !pd.has(id)).map((id) => ({ id, value: emptyValue(FIELD_MAP[splitFieldId(id).key]), ...empty })),
    priceDependent: ids.filter((id) => pd.has(id)).map((id) => ({ id, atCap: null, atFloor: null, ...empty })),
    ...(o.calculations ? { calculations: calculationSlots(periods) } : {}),
    notScored: notScoredSlots(),
  };
  return { key, warnings };
}

/** One value to a line, so a person can fill in or delete a whole line. */
function oneLine(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(oneLine).join(', ')}]`;
  if (x && typeof x === 'object') return `{ ${Object.entries(x).map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`).join(', ')} }`;
  return JSON.stringify(x);
}

/** The draft as text: JSON with one entry of each list to a line. */
export function draftText(key: AnswerKey): string {
  const entries = Object.entries(key);
  const lines = ['{'];
  entries.forEach(([k, v], i) => {
    const comma = i < entries.length - 1 ? ',' : '';
    if (Array.isArray(v) && v.length) {
      lines.push(`  ${JSON.stringify(k)}: [`);
      v.forEach((x, j) => lines.push(`    ${oneLine(x)}${j < v.length - 1 ? ',' : ''}`));
      lines.push(`  ]${comma}`);
    } else lines.push(`  ${JSON.stringify(k)}: ${oneLine(v)}${comma}`);
  });
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Where a draft may be written
// ---------------------------------------------------------------------------------------------

const RESERVED = new Set(['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`])]);
const NAME_RULE = 'A case name is 3 to 40 characters: small letters, digits and single hyphens, starting with a letter (for example acme or acme-sme).';
const isCaseName = (name: unknown): name is string => typeof name === 'string' && name.length >= 3 && name.length <= 40 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name);

/** Engine files the leak test reads (tests/leak.test.ts), with their text. */
const sourceCache = new Map<string, { file: string; text: string }[]>();
function engineSources(root: string): { file: string; text: string }[] {
  let out = sourceCache.get(root);
  if (out) return out;
  const walk = (dir: string): string[] =>
    !fs.existsSync(dir)
      ? []
      : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p);
          return /\.(?:tsx?|m?js|json)$/.test(e.name) && !/package(?:-lock)?\.json$/.test(e.name) ? [p] : [];
        });
  out = ['src/engine', 'api/src'].flatMap((d) => walk(path.join(root, d))).map((f) => ({ file: path.relative(root, f).replaceAll('\\', '/'), text: fs.readFileSync(f, 'utf8') }));
  sourceCache.set(root, out);
  return out;
}

/** Where a pattern occurs in the engine files: "file:line". */
function engineMentions(root: string, re: RegExp): string[] {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  return engineSources(root).flatMap((s) => [...s.text.matchAll(g)].map((m) => `${s.file}:${s.text.slice(0, m.index).split('\n').length}`));
}

/** What is wrong with a name for a new case; empty when it can be used. */
export function caseNameProblems(root: string, name: string): string[] {
  if (!isCaseName(name)) return [NAME_RULE];
  const out: string[] = [];
  if (RESERVED.has(name)) out.push(`"${name}" is a reserved device name on Windows. Choose another name.`);
  const taken = (dir: string, suffix: string) => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.toLowerCase() === `${name}${suffix}`);
  if (taken(path.join(root, 'data', 'gold'), '.json')) out.push(`data/gold/${name}.json already exists: that case has an answer key. Choose an IPO not used before, or another name.`);
  if (taken(path.join(root, 'data', 'cases'), '.case.json')) out.push(`data/cases/${name}.case.json already exists: choose another name.`);
  const seen = engineMentions(root, new RegExp(`(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])`, 'i'));
  if (seen.length) out.push(`"${name}" appears in engine code (${seen.slice(0, 3).join(', ')}), so the leak test would fail once the answer key is in data/gold/. Choose a longer or different name.`);
  return out;
}

const within = (p: string, dir: string) => {
  const a = p.toLowerCase();
  const b = dir.toLowerCase();
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
};

/**
 * The absolute path of a draft, once it is sure to be a plain file directly in
 * <root>/data/gold-drafts/: never in data/gold/ (also not through "..", a symbolic link, or a
 * spelling that differs only in capitals on a disk that ignores them), never a symbolic or hard link.
 * With create, a missing data/gold-drafts/ is made.
 */
export function safeDraftPath(root: string, file: string, create = false): string {
  const abs = path.resolve(root, file);
  const refuse = (why: string): never => {
    throw new TemplateError(`Refused: ${path.relative(root, abs) || abs} ${why}. A draft is written only as data/gold-drafts/<case>.json.`);
  };
  const realRoot = fs.realpathSync(root);
  const goldHere = path.resolve(root, 'data', 'gold');
  if (within(abs, goldHere) || within(abs, path.join(realRoot, 'data', 'gold'))) refuse('is in data/gold/, which people fill only by moving a checked draft');
  const dir = path.resolve(root, 'data', 'gold-drafts');
  if (path.dirname(abs) !== dir || !/^[a-z][a-z0-9-]*\.json$/.test(path.basename(abs))) refuse('is not a case file directly in data/gold-drafts/');
  const data = fs.lstatSync(path.join(root, 'data'), { throwIfNoEntry: false });
  if (!data || data.isSymbolicLink() || !data.isDirectory()) refuse('has no data/ folder of its own (missing, or a symbolic link)');
  let d = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (d && (d.isSymbolicLink() || !d.isDirectory())) refuse('is in a data/gold-drafts that is a symbolic link or not a folder');
  if (!d && create) {
    fs.mkdirSync(dir);
    d = fs.lstatSync(dir);
  }
  if (d) {
    const realDir = fs.realpathSync(dir);
    if (realDir !== path.join(realRoot, 'data', 'gold-drafts')) refuse('leads outside data/gold-drafts/');
    const gold = fs.existsSync(goldHere) ? fs.realpathSync(goldHere) : null;
    if (gold && within(realDir, gold)) refuse('leads into data/gold/');
  }
  const f = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (f && (f.isSymbolicLink() || !f.isFile())) refuse('is a symbolic link or not a plain file');
  // a hard link is a second name of one file, which may be an answer key in data/gold/
  if (f && f.nlink > 1) refuse('is a hard link: the same file has another name, perhaps in data/gold/');
  return abs;
}

/** The draft of a case, for writing: the name is checked first. */
export function draftPath(root: string, name: string, create = false): string {
  const problems = caseNameProblems(root, name);
  if (problems.length) throw new TemplateError(problems.join('\n'));
  return safeDraftPath(root, path.join('data', 'gold-drafts', `${name}.json`), create);
}

function writeNew(file: string, text: string, force: boolean): void {
  const c = fs.constants;
  let fd: number;
  try {
    // never through a symbolic link, and never over a draft unless asked
    fd = fs.openSync(file, c.O_WRONLY | c.O_CREAT | (force ? c.O_TRUNC : c.O_EXCL) | (c.O_NOFOLLOW ?? 0), 0o644);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new TemplateError(`data/gold-drafts/${path.basename(file)} already exists and may hold values people wrote. Give --force only to start that draft again.`);
    if (code === 'ELOOP') throw new TemplateError(`Refused: data/gold-drafts/${path.basename(file)} is a symbolic link.`);
    throw e;
  }
  try {
    fs.writeFileSync(fd, text);
  } finally {
    fs.closeSync(fd);
  }
}

export interface WriteOptions extends TemplateOptions {
  name: string;
  /** the repository (tests give a folder of their own) */
  root?: string;
  force?: boolean;
}

/** Write the empty answer key of a case to data/gold-drafts/<name>.json, and nowhere else. */
export function writeDraft(o: WriteOptions): { file: string; warnings: string[] } {
  const root = o.root ?? ROOT;
  draftPath(root, o.name); // the name and the place, before anything is made
  const { key, warnings } = makeTemplate(o);
  const file = draftPath(root, o.name, true);
  writeNew(file, draftText(key), !!o.force);
  if (!fs.existsSync(path.join(root, 'data', 'sources', o.name))) warnings.push(`data/sources/${o.name}/ does not exist yet: put the documents there before filling in the draft.`);
  return { file, warnings };
}

// ---------------------------------------------------------------------------------------------
// The check before a draft is moved to data/gold/
// ---------------------------------------------------------------------------------------------

export interface CheckResult {
  /** what must be put right before the draft is moved */
  problems: string[];
  /** what a person should look at again */
  warnings: string[];
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isBlank = (x: unknown): boolean => x === null || x === undefined || (typeof x === 'string' && !x.trim()) || (Array.isArray(x) && x.every(isBlank));
const isText = (x: unknown): x is string => typeof x === 'string' && !!x.trim();
function isIsoDate(x: unknown): x is string {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
}

/** The calculations the engine makes: key, and whether one is made for each period. */
let metricKeyCache: Map<string, boolean> | null = null;
function metricKeys(): Map<string, boolean> {
  if (metricKeyCache) return metricKeyCache;
  const { metrics } = computeMetrics({}, { annual: ['FY2025', 'FY2026'], stub: ['3M2026-06'], latestAnnual: 'FY2026' }, DEFAULT_PARAMS);
  metricKeyCache = new Map(Object.values(metrics).map((m) => [m.key, m.period !== null]));
  // made only when the case has a listed peer table
  metricKeyCache.set('peerPeAvgComputed', false);
  return metricKeyCache;
}

/** What is wrong with a calculation id; null when the engine makes that calculation. */
function calcIdProblem(id: string): string | null {
  const { key, period } = splitFieldId(id);
  const perPeriod = metricKeys().get(key);
  if (perPeriod === undefined) return 'is not a calculation the engine makes (see the list in the checklist)';
  if (perPeriod && !isPeriodKey(period)) return 'needs a period, for example @FY2026';
  if (!perPeriod && period) return 'takes no period';
  return null;
}

/** What is wrong with the arithmetic of a calculation; null when it is plain arithmetic on figures. */
function exprProblem(expr: string): string | null {
  const bare = expr.replace(/Math\.(?:floor|pow)\(/g, '(');
  if (!/^[0-9.+\-*/(),\s]+$/.test(bare) || /\/\/|\/\*|\*\//.test(expr)) return 'may hold only figures, + - * / ( ), Math.floor(...) and Math.pow(a, b)';
  if ((expr.match(/,/g) ?? []).length !== (expr.match(/Math\.pow\(/g) ?? []).length) return 'has a comma outside Math.pow: write figures without commas (1234567, not 12,34,567)';
  if (/(?:^|[^\d.])0\d/.test(expr)) return 'has a figure that starts with 0: write 7, not 07';
  try {
    const v: unknown = Function(`"use strict"; return (${expr})`)();
    return typeof v === 'number' && Number.isFinite(v) ? null : 'does not work out to a number';
  } catch {
    return 'is not complete arithmetic (check the brackets)';
  }
}

/** What is wrong with a value for a field; null when it has the form holdout compares. */
function valueProblem(def: FieldDef, v: unknown): string | null {
  switch (def.unit) {
    case 'SHARES':
    case 'COUNT':
      return Number.isInteger(v) && (v as number) >= 0 ? null : 'must be a whole number of 0 or more, without quotes or commas';
    case 'INR':
    case 'INR_PER_SHARE':
    case 'PCT':
    case 'TIMES':
    case 'DAYS':
      return typeof v === 'number' && Number.isFinite(v) ? null : 'must be a number, without quotes, commas or unit';
    case 'DATE':
      return isIsoDate(v) ? null : 'must be a real date written YYYY-MM-DD';
    case 'LIST': {
      if (!Array.isArray(v) || !v.length || !v.every(isText)) return 'must be a list of names: ["first", "second"], with no empty name';
      const words = LIST_WORDS[def.key];
      if (words && !v.every((x) => words.includes(x.trim()))) return `may hold only ${words.join(' and ')}`;
      if (new Set(v.map((x) => x.trim().toLowerCase())).size !== v.length) return 'has the same name twice';
      return null;
    }
    case 'TEXT': {
      if (!isText(v)) return 'must be a text in quotes';
      const words = WORDS[def.key];
      if (words && !words.some((w) => w.toLowerCase() === v.trim().toLowerCase())) return `must be one of: ${words.join(' / ')}`;
      const form = FORMS[def.key];
      if (form && !form[0].test(v.trim())) return `must be ${form[1]}`;
      return null;
    }
    default:
      return 'cannot be scored';
  }
}

function tableProblem(v: unknown): string | null {
  if (!isObject(v) || !Array.isArray(v.columns) || !Array.isArray(v.rows)) return 'must be a table: { "columns": [...], "rows": [[...]] }';
  const cols = v.columns as unknown[];
  if (!cols.length || !cols.every(isText)) return 'has an empty column name';
  const rows = v.rows as unknown[];
  if (!rows.length) return 'has no rows';
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== cols.length) return `has a row without ${cols.length} cells`;
    if (!r.every((c) => isText(c) || (typeof c === 'number' && Number.isFinite(c)))) return 'has an empty cell: write 0 for nil or "-", or the words printed';
  }
  return null;
}

/** The names of the files in data/sources/<case>/, with how often each occurs. */
function sourceNames(root: string, caseName: string): Map<string, number> | null {
  const dir = path.join(root, 'data', 'sources', caseName);
  if (!fs.existsSync(dir)) return null;
  const names = new Map<string, number>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.isFile()) names.set(e.name, (names.get(e.name) ?? 0) + 1);
    }
  };
  walk(dir);
  return names;
}

// the rules of tests/leak.test.ts, so that a draft that would fail it is caught before it is moved

/** The words that tell one firm from another (as tests/leak.test.ts builds them). */
function namePattern(name: string): RegExp | null {
  const bare = name.replace(/\s*\(P\)/gi, ' ').replace(/\b(?:Private|Pvt\.?|Limited|Ltd\.?|LLP)\b/gi, ' ').trim();
  const words = [...bare.matchAll(/[A-Za-z0-9]+/g)];
  const long = words.filter((w) => w[0].length >= 3);
  if (!long.length) return null;
  const end = long.length >= 2 ? long[1].index + long[1][0].length : bare.length;
  const kept = [...bare.slice(0, end).matchAll(/[A-Za-z0-9]+/g)].map((w) => w[0]);
  if (kept.join('').length < 6) return null;
  return new RegExp(`(?<![A-Za-z0-9])${kept.join('[^A-Za-z0-9]{0,4}')}(?![A-Za-z0-9])`, 'i');
}
const significant = (digits: string) => digits.replace(/[^0-9]/g, '').replace(/^0+/, '').replace(/0+$/, '');

function leakProblems(root: string, fields: KeyField[], prices: KeyPriceDependent[]): string[] {
  const out: string[] = [];
  const NAMED = new Set(['issuer.name', 'issue.brlms', 'issue.registrar', 'issue.marketMaker']);
  for (const f of fields) {
    if (NAMED.has(f.id))
      for (const name of (Array.isArray(f.value) ? f.value : [f.value]).filter(isText)) {
        const re = namePattern(name);
        const at = re ? engineMentions(root, re) : [];
        if (at.length) out.push(`${f.id}: a name in it also appears in engine code (${at.slice(0, 3).join(', ')}), so the leak test would fail. Tell the team before moving the draft.`);
      }
    if (f.id === 'issuer.cin' && isText(f.value) && /^[A-Za-z0-9]+$/.test(f.value)) {
      const at = engineMentions(root, new RegExp(f.value, 'i'));
      if (at.length) out.push(`issuer.cin: it appears in engine code (${at.slice(0, 3).join(', ')}), so the leak test would fail.`);
    }
  }
  const figures = new Map<string, string>();
  const note = (v: unknown, id: string) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const s = significant(Math.abs(v).toFixed(4));
    if (s.length >= 5 && !figures.has(s)) figures.set(s, id);
  };
  for (const f of fields) note(f.value, f.id);
  for (const p of prices) {
    note(p.atCap, `${p.id} at the cap`);
    note(p.atFloor, `${p.id} at the floor`);
  }
  if (figures.size) {
    const NUMBER = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d[\d_]*(?:\.\d+)?/g;
    for (const s of engineSources(root))
      for (const m of s.text.matchAll(NUMBER)) {
        const id = figures.get(significant(m[0]));
        if (id) out.push(`${id}: the same figure is written in engine code (${s.file}:${s.text.slice(0, m.index).split('\n').length}), so the leak test would fail. Tell the team before moving the draft.`);
      }
  }
  return out;
}

/**
 * Check a filled answer key before it is moved from data/gold-drafts/ to data/gold/. A draft with
 * an empty slot, a value of the wrong form, an id holdout cannot score, a file not among the
 * case's documents or a missing second check is refused. The findings name fields, never values.
 */
export function checkAnswerKey(key: unknown, o: { caseName: string; root?: string }): CheckResult {
  const root = o.root ?? ROOT;
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!isObject(key)) return { problems: ['The file must hold one JSON object { ... }.'], warnings };
  for (const k of Object.keys(key)) if (!TOP_KEYS.includes(k)) problems.push(`"${k}" is not part of an answer key: remove it.`);
  for (const k of TOP_REQUIRED) if (!(k in key)) problems.push(`"${k}" is missing.`);

  // the case
  if (!(typeof key.caseId === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-(?:sme-)?ipo-\d{4}$/.test(key.caseId)))
    problems.push('caseId must be the company words, then -ipo-2026 (or -sme-ipo-2026 for an SME issue), in small letters with hyphens.');
  else {
    const slug = key.caseId.split('-')[0];
    const casesDir = path.join(root, 'data', 'cases');
    for (const f of fs.existsSync(casesDir) ? fs.readdirSync(casesDir).filter((x) => x.endsWith('.case.json')) : []) {
      try {
        const other = JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8')) as { caseId?: unknown };
        if (typeof other.caseId === 'string' && other.caseId.split('-')[0] === slug && f !== `${o.caseName}.case.json`)
          warnings.push(`caseId starts with the same word as the case in data/cases/${f}: the web app would put both in public/cases/${slug}/. Use another first word.`);
      } catch {
        // an unreadable case file is not this draft's problem
      }
    }
  }
  if (key.scenario !== 'pre-bid') problems.push('scenario must be "pre-bid".');
  if (!isIsoDate(key.appraisalDate)) problems.push('appraisalDate must be the anchor allocation date, written YYYY-MM-DD.');
  if (!isText(key.note)) problems.push('note is empty: write how the values were read (units, periods, what was left out and why).');
  if ('review' in key && !isObject(key.review)) problems.push('review must be { "writtenBy": "", "writtenOn": "", "checkedBy": "", "checkedOn": "" }.');
  else if (isObject(key.review)) {
    const r = key.review;
    for (const k of Object.keys(r)) if (!REVIEW_KEYS.includes(k)) problems.push(`review: "${k}" is not part of it.`);
    if (!isText(r.writtenBy) || !isText(r.checkedBy)) problems.push('review: write the initials of the person who wrote the values (writtenBy) and of the person who checked each one on its page (checkedBy).');
    else if (r.writtenBy.trim().toLowerCase() === r.checkedBy.trim().toLowerCase()) problems.push('review: the values must be checked by a second person, not by the one who wrote them.');
    if (!isIsoDate(r.writtenOn) || !isIsoDate(r.checkedOn)) problems.push('review: writtenOn and checkedOn are dates written YYYY-MM-DD.');
    else if (r.checkedOn < r.writtenOn) problems.push('review: checkedOn is before writtenOn.');
  }

  /** how a finding names an entry: by its id, else by its place in the list */
  const label = (list: string, e: unknown, i: number) => (isObject(e) && isText(e.id) ? `${e.id} (${list})` : `${list}, entry ${i + 1}`);
  const sources = sourceNames(root, o.caseName);
  if (!sources) problems.push(`data/sources/${o.caseName}/ does not exist: the cited files must be there.`);
  /** file, page and evidence of an entry */
  const citation = (where: string, e: Record<string, unknown>) => {
    if (typeof e.file === 'string' && e.file.trim()) {
      if (/[\\/]/.test(e.file)) problems.push(`${where}: file is the file name only, without folders.`);
      else if (sources && !sources.has(e.file)) problems.push(`${where}: file is not the name of a file in data/sources/${o.caseName}/ (check spaces, capitals and the extension).`);
      else if ((sources?.get(e.file) ?? 0) > 1) problems.push(`${where}: two files in data/sources/${o.caseName}/ have this name: rename one of them first.`);
    }
    if (!isBlank(e.page) && !(Number.isInteger(e.page) && (e.page as number) >= 1)) problems.push(`${where}: page is the page number of the PDF file (1 for its first page), a whole number.`);
    if (!isBlank(e.evidence) && typeof e.evidence !== 'string') problems.push(`${where}: evidence is the printed line, in quotes.`);
  };
  const emptySlots = (where: string, e: Record<string, unknown>, slots: string[]) => {
    const empty = slots.filter((s) => isBlank(e[s]));
    if (empty.length) problems.push(`${where}: ${empty.join(', ')} ${empty.length > 1 ? 'are' : 'is'} empty. Fill ${empty.length > 1 ? 'them' : 'it'} in from the page, or delete the line if the documents do not give the value.`);
  };

  // the values
  const fields: KeyField[] = [];
  const seen = new Set<string>();
  const scorable = new Set([...templateIds(['FY2000'], 'MAINBOARD'), ...templateIds(['FY2000'], 'SME')].map((id) => splitFieldId(id).key));
  if (!Array.isArray(key.fields) || !key.fields.length) problems.push('fields must be a list of values [ ... ].');
  else
    key.fields.forEach((e: unknown, i: number) => {
      const where = label('fields', e, i);
      if (!isObject(e)) return problems.push(`${where}: must be { "id": ..., "value": ..., "file": ..., "page": ..., "evidence": ... }.`);
      for (const k of Object.keys(e)) if (!FIELD_KEYS.includes(k)) problems.push(`${where}: "${k}" is not part of a value.`);
      const id = typeof e.id === 'string' ? e.id : '';
      const { key: k, period } = splitFieldId(id);
      const def = FIELD_MAP[k];
      if (!def) return problems.push(`${where}: the id is not a field of the catalog (src/engine/catalog/fields.ts).`);
      if (!scorable.has(k)) return problems.push(`${where}: holdout cannot score this field (${whyNotScored(def) ?? 'not for this board'}); delete the line.`);
      if (def.periodic && !isPeriodKey(period)) return problems.push(`${where}: a statement figure needs its period, for example @FY2026.`);
      if (def.periodic && def.periods === 'annual' && periodFromKey(period!)?.kind !== 'FY') return problems.push(`${where}: this figure is for whole years only.`);
      if (!def.periodic && period) return problems.push(`${where}: this value takes no period.`);
      if (seen.has(id)) problems.push(`${where}: the same id is given twice.`);
      seen.add(id);
      emptySlots(where, e, ['value', 'file', 'page', 'evidence']);
      if (!isBlank(e.value)) {
        const bad = valueProblem(def, e.value);
        if (bad) problems.push(`${where}: value ${bad}.`);
      }
      if (e.accept !== undefined) {
        if (!Array.isArray(e.accept) || !e.accept.length) problems.push(`${where}: accept is a list of other right readings, or is left out.`);
        else if (e.accept.some((a) => valueProblem(def, a))) problems.push(`${where}: each reading in accept must have the form of the value.`);
      }
      if (e.image !== undefined && e.image !== true) problems.push(`${where}: image is true, or is left out.`);
      if (e.derived !== undefined && !isText(e.derived)) problems.push(`${where}: derived says how the value was added up, or is left out.`);
      citation(where, e);
      fields.push(e as unknown as KeyField);
    });

  // values that depend on the final price
  const prices: KeyPriceDependent[] = [];
  if (!Array.isArray(key.priceDependent)) problems.push('priceDependent must be a list [ ... ], empty when no value depends on the price.');
  else
    key.priceDependent.forEach((e: unknown, i: number) => {
      const where = label('priceDependent', e, i);
      if (!isObject(e)) return problems.push(`${where}: must be { "id": ..., "atCap": ..., "atFloor": ..., "file": ..., "page": ..., "evidence": ... }.`);
      for (const k of Object.keys(e)) if (!PRICE_KEYS.includes(k)) problems.push(`${where}: "${k}" is not part of a price-dependent value.`);
      const id = typeof e.id === 'string' ? e.id : '';
      if (!mayDependOnPrice(id)) return problems.push(`${where}: only an offer's share counts can be price-dependent.`);
      if (seen.has(id)) problems.push(`${where}: the id is also in fields (or given twice): keep it in one place.`);
      seen.add(id);
      emptySlots(where, e, ['atCap', 'atFloor', 'file', 'page', 'evidence']);
      for (const s of ['atCap', 'atFloor'])
        if (!isBlank(e[s]) && !(Number.isInteger(e[s]) && (e[s] as number) >= 0)) problems.push(`${where}: ${s} must be a whole number of shares.`);
      if (Number.isInteger(e.atCap) && e.atCap === e.atFloor) problems.push(`${where}: atCap and atFloor are the same, so the value does not depend on the price: put it in fields.`);
      citation(where, e);
      prices.push(e as unknown as KeyPriceDependent);
    });

  // calculations worked out by hand
  if (key.calculations !== undefined) {
    if (!Array.isArray(key.calculations)) problems.push('calculations must be a list [ ... ], or be left out.');
    else {
      const ids = new Set<string>();
      key.calculations.forEach((e: unknown, i: number) => {
        const where = label('calculations', e, i);
        if (!isObject(e)) return problems.push(`${where}: must be { "id": ..., "expr": ..., "note": ... }.`);
        for (const k of Object.keys(e)) if (!CALC_KEYS.includes(k)) problems.push(`${where}: "${k}" is not part of a calculation.`);
        const id = typeof e.id === 'string' ? e.id : '';
        const badId = calcIdProblem(id);
        if (badId) problems.push(`${where}: the id ${badId}.`);
        if (ids.has(id)) problems.push(`${where}: the same calculation is given twice.`);
        ids.add(id);
        if (!isText(e.expr)) problems.push(`${where}: expr is empty. Write the arithmetic, or delete the line.`);
        else {
          const bad = exprProblem(e.expr);
          if (bad) problems.push(`${where}: expr ${bad}.`);
        }
        if (e.note !== undefined && typeof e.note !== 'string') problems.push(`${where}: note is a text, or is left out.`);
      });
    }
  }

  // values for a later scorer
  if (key.notScored !== undefined) {
    if (!Array.isArray(key.notScored)) problems.push('notScored must be a list [ ... ], or be left out.');
    else {
      const allowed = notScoredIds();
      const ids = new Set<string>();
      key.notScored.forEach((e: unknown, i: number) => {
        const where = label('notScored', e, i);
        if (!isObject(e)) return problems.push(`${where}: must be { "id": ..., "value": ..., "file": ..., "page": ..., "evidence": ... }.`);
        for (const k of Object.keys(e)) if (!NOT_SCORED_KEYS.includes(k)) problems.push(`${where}: "${k}" is not part of a value.`);
        const id = typeof e.id === 'string' ? e.id : '';
        if (!allowed.includes(id)) return problems.push(`${where}: notScored holds only ${allowed.join(', ')}.`);
        if (ids.has(id)) problems.push(`${where}: the same id is given twice.`);
        ids.add(id);
        const table = isObject(e.value);
        emptySlots(where, e, table ? ['file', 'page', 'evidence'] : ['value', 'file', 'page', 'evidence']);
        if (table) {
          const bad = tableProblem(e.value);
          if (bad) problems.push(`${where}: the table ${bad}.`);
        } else if (!isBlank(e.value) && !(isText(e.value) || (Array.isArray(e.value) && e.value.every(isText))))
          problems.push(`${where}: value is a text, or a list of texts with no empty one.`);
        citation(where, e);
      });
    }
  }

  // what a person should look at again
  const anchor = fields.find((f) => f.id === 'anchor.date');
  if (anchor && isIsoDate(anchor.value) && isIsoDate(key.appraisalDate) && anchor.value !== key.appraisalDate)
    warnings.push('appraisalDate is not the anchor.date value: earlier rounds used the anchor allocation date.');
  for (const f of fields) {
    const def = FIELD_MAP[splitFieldId(f.id).key];
    if (def?.unit === 'PCT' && typeof f.value === 'number' && f.value !== 0 && Math.abs(f.value) < 1)
      warnings.push(`${f.id}: below 1. A percentage is written as a percent number (12.5 for 12.5%), not as a fraction.`);
    if (def?.unit === 'INR' && typeof f.value === 'number' && /\.\d{3}/.test(String(Math.abs(f.value))))
      warnings.push(`${f.id}: has paise below 1/100 of a rupee: check the scale was applied (crore 1,00,00,000; million 10,00,000; lakh 1,00,000).`);
  }
  const periodsUsed = [...new Set(fields.map((f) => splitFieldId(f.id).period).filter((p): p is string => !!p))];
  const byKey = new Map<string, string[]>();
  for (const f of fields) {
    const { key: k, period } = splitFieldId(f.id);
    if (period) byKey.set(k, [...(byKey.get(k) ?? []), period]);
  }
  for (const [k, ps] of byKey) {
    const want = periodsUsed.filter((p) => FIELD_MAP[k].periods !== 'annual' || periodFromKey(p)?.kind === 'FY');
    if (ps.length < want.length) warnings.push(`${k}: given for some periods only. Key a row for every period the RHP prints, or say in the note why not.`);
  }
  // the new fields this round is asked to cover
  const inFields = new Set(fields.map((f) => f.id));
  const inNotScored = new Set(Array.isArray(key.notScored) ? key.notScored.map((e: unknown) => (isObject(e) ? e.id : null)) : []);
  for (const id of ['rating.longTerm', 'risk.contingentLiabilities'])
    if (!inFields.has(id)) warnings.push(`${id} is not given: the round asks for it. Leave it out only if the RHP has none, and say so in the note.`);
  for (const id of ['objects.summary', 'risk.litigation', 'strengths'])
    if (!inNotScored.has(id)) warnings.push(`${id} is not in notScored: the round asks for it. Leave it out only if the RHP has none, and say so in the note.`);
  problems.push(...leakProblems(root, fields, prices));
  return { problems, warnings };
}

// ---------------------------------------------------------------------------------------------
// The guide (--list)
// ---------------------------------------------------------------------------------------------

/** What each value of the template means, for the people who fill it in. */
export function fieldGuide(board: Board = 'MAINBOARD'): string[] {
  const L = [
    `Values in the template for a ${board === 'SME' ? 'SME' : 'Mainboard'} IPO${board === 'SME' ? '' : ' (--board SME adds the market maker)'}.`,
    'A statement figure has one line for each period given: <id>@FY2026, <id>@3M2026-06. A figure printed in brackets is negative.',
    'Write 0 only where the document prints a zero or nil. Delete a line the documents do not give.',
    '',
  ];
  for (const d of scoredFields(board)) {
    const rule = WORDS[d.key] ? `one of: ${WORDS[d.key].join(' / ')}` : LIST_WORDS[d.key] ? `a list of: ${LIST_WORDS[d.key].join(', ')}` : FORMS[d.key]?.[1] ?? UNIT_HELP[d.unit];
    const id = d.periodic ? `${d.key}@${d.periods === 'annual' ? '<year>' : '<period>'}` : d.key;
    L.push(`${id}: ${d.label} [${d.mandatory}]. ${rule[0].toUpperCase()}${rule.slice(1)}.${d.description ? ` ${d.description}` : ''}${mayDependOnPrice(d.key) ? ' Can be price-dependent.' : ''}`);
  }
  L.push('', 'Not in the template, because holdout cannot score them on a new IPO yet:');
  for (const d of FIELDS) {
    const why = whyNotScored(d);
    if (why && d.group !== 'policy' && d.group !== 'exposure') L.push(`${d.key}: ${why}.`);
  }
  L.push('pol.* and exp.*: read from the synthetic policy and exposure files, which are the same in every case.');
  L.push('', `In notScored, kept for a later scorer: ${notScoredIds().join(', ')}.`);
  L.push('', 'Calculations (--calculations): plain arithmetic on printed figures in rupees, with + - * / ( ), Math.floor(...) and Math.pow(a, b).');
  L.push(`The engine makes these: ${[...metricKeys()].map(([k, per]) => (per ? `${k}@<period>` : k)).join(', ')}.`);
  return L;
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

const USAGE = [
  'usage: npx tsx scripts/gold-template.ts --case <name> --periods FY2024,FY2025,FY2026,3M2026-06 [--board SME] [--price-dependent <id>,<id>] [--calculations] [--force]',
  '       npx tsx scripts/gold-template.ts --check <name>',
  '       npx tsx scripts/gold-template.ts --list [--board SME]',
].join('\n');

const VALUE_OPTIONS = ['case', 'periods', 'board', 'price-dependent', 'check'];
const FLAG_OPTIONS = ['calculations', 'force', 'list'];

/** The options given: each a known one, given once, with a value after each that takes one. */
function readArgs(argv: string[]): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith('--') ? a.slice(2) : '';
    const takesValue = VALUE_OPTIONS.includes(name);
    if (!takesValue && !FLAG_OPTIONS.includes(name)) throw new TemplateError(`Unknown option ${a}.\n${USAGE}`);
    if (out.has(name)) throw new TemplateError(`${a} is given twice.`);
    if (!takesValue) out.set(name, true);
    else {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new TemplateError(`${a} needs a value.\n${USAGE}`);
      out.set(name, v);
    }
  }
  return out;
}

/**
 * Where a draft stops being JSON, without quoting it: the parser's own message can quote a value.
 * When the message gives no place, the first line of the draft's layout (one entry, or one
 * "name": value, to a line) that does not read by itself.
 */
export function jsonErrorPlace(text: string, message: string): string {
  const lc = /line (\d+) column (\d+)/.exec(message);
  if (lc) return ` near line ${lc[1]}, column ${lc[2]}`;
  const pos = /position (\d+)/.exec(message);
  if (pos) {
    const before = text.slice(0, +pos[1]).split('\n');
    return ` near line ${before.length}, column ${before[before.length - 1].length + 1}`;
  }
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim().replace(/,$/, '');
    const named = /^"(?:[^"\\]|\\.)*"\s*:\s*(.*)$/.exec(t);
    const part = named ? named[1] : t;
    if (!/^\{.*\}$/.test(part) && !(named && part && !/^[[{]/.test(part))) continue;
    try {
      JSON.parse(part);
    } catch {
      return ` on line ${i + 1}`;
    }
  }
  return '';
}

/** The command; root is the repository (tests give a folder of their own). */
export function main(argv: string[], root = ROOT): number {
  try {
    const args = readArgs(argv);
    const flag = (name: string) => args.has(name);
    const option = (name: string) => {
      const v = args.get(name);
      return typeof v === 'string' ? v : undefined;
    };
    const board = (option('board') ?? 'MAINBOARD').toUpperCase();
    if (board !== 'MAINBOARD' && board !== 'SME') throw new TemplateError('--board takes MAINBOARD or SME.');
    if (flag('list')) {
      console.log(fieldGuide(board).join('\n'));
      return 0;
    }
    if (flag('check')) {
      const name = option('check');
      if (!isCaseName(name)) throw new TemplateError(`${NAME_RULE}\n${USAGE}`);
      const file = safeDraftPath(root, path.join('data', 'gold-drafts', `${name}.json`));
      if (!fs.existsSync(file)) throw new TemplateError(`There is no draft data/gold-drafts/${name}.json.`);
      const text = fs.readFileSync(file, 'utf8');
      let key: unknown;
      try {
        key = JSON.parse(text);
      } catch (e) {
        console.error(`data/gold-drafts/${name}.json is not valid JSON${jsonErrorPlace(text, (e as Error).message)}. Look for a missing comma, an extra comma before ] or }, or a missing quote.`);
        return 1;
      }
      const r = checkAnswerKey(key, { caseName: name, root });
      for (const w of r.warnings) console.log(`look again: ${w}`);
      for (const p of r.problems) console.log(`PUT RIGHT: ${p}`);
      console.log(
        r.problems.length
          ? `\n${r.problems.length} problem${r.problems.length > 1 ? 's' : ''}: data/gold-drafts/${name}.json is not ready. Do not move it to data/gold/.`
          : `\nNo problems${r.warnings.length ? ` (${r.warnings.length} to look at again)` : ''}: data/gold-drafts/${name}.json can be moved to data/gold/${name}.json.`,
      );
      return r.problems.length ? 1 : 0;
    }
    const name = option('case');
    const periods = option('periods');
    if (!name || !periods) {
      console.error(USAGE);
      return 2;
    }
    const { file, warnings } = writeDraft({
      root,
      name,
      periods: periods.split(','),
      board,
      priceDependent: (option('price-dependent') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      calculations: flag('calculations'),
      force: flag('force'),
    });
    const key = JSON.parse(fs.readFileSync(file, 'utf8')) as AnswerKey;
    for (const w of warnings) console.log(`note: ${w}`);
    console.log(`Wrote ${path.relative(root, file)}: ${key.fields.length} values, ${key.priceDependent.length} price-dependent, ${key.calculations?.length ?? 0} calculations, ${key.notScored?.length ?? 0} not scored yet.`);
    console.log(`Fill it in, then run: npx tsx scripts/gold-template.ts --check ${name}`);
    return 0;
  } catch (e) {
    if (e instanceof TemplateError) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
}

/** Run as a command only, not when a test imports the file. */
const runDirectly = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (runDirectly) process.exitCode = main(process.argv.slice(2));
