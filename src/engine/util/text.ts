// Text normalisation, fuzzy label matching and sentence handling.

/** Lower-case, unify quotes/dashes, drop footnote marks and punctuation, collapse spaces. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[–—−]/g, '-')
    // "Profit/(Loss) before tax", "(Loss)/Profit for the year": the loss alternative adds nothing
    .replace(/\s*\/\s*\(\s*loss\s*\)/g, ' ')
    .replace(/\(\s*loss\s*\)\s*\/\s*/g, ' ')
    .replace(/&/g, ' and ')
    // "Non - Current", "Non Current", "Non- current": one word, "non-current". A caption that
    // negates a word ("Total Non - Current liabilities") is not that word's own caption.
    .replace(/\bnon(?:\s*-\s*|\s+)(?=[a-z])/g, 'non-')
    .replace(/[*#^$†‡§¶@~]/g, ' ')
    .replace(/\((\d|[ivx]+|[a-z])\)/g, ' ') // (1) (ii) (a) markers
    .replace(/^\s*(?:[ivx]{1,5}|[a-h]|\d{1,2})\)\s*/, ' ') // "i) Borrowings", "a) Loans"
    .replace(/\((?:[ivx]+\s*=\s*)?[ivx]+(?:\s*[-+]\s*[ivx]+)+\)/g, ' ') // "(VII=V-VI)", "(III = I-II)": statement line arithmetic
    .replace(/[^a-z0-9%/+.\- ]+/g, ' ')
    .replace(/(^|\s)[-.]+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// "s" is what is left of a possessive once the apostrophe is dropped ("Shareholder's Fund")
const STOP = new Set(['the', 'of', 'a', 'an', 'for', 'and', 'to', 'in', 'on', 'from', 'by', 'as', 'at', 'with', 'our', 'its', 'year', 'period', 's']);

/**
 * One spelling per word: US and UK forms, one number for words that statement captions print
 * both ways ("Cost of Material Consumed", "Exceptional Item", "Change in Inventories",
 * "Property, Plant and Equipments", "Total Equity & Liability", "Total Shareholder's Fund"), and
 * "taxation" or "taxes" for "tax" ("Profit Before Taxation", "Net Profit after taxes").
 */
const SAME_WORD: Record<string, string> = {
  amortization: 'amortisation',
  capitalization: 'capitalisation',
  utilization: 'utilisation',
  expenses: 'expense',
  materials: 'material',
  items: 'item',
  changes: 'change',
  equipments: 'equipment',
  liabilities: 'liability',
  shareholders: 'shareholder',
  funds: 'fund',
  taxation: 'tax',
  taxes: 'tax',
};

/** An annexure line reference printed after a caption: "Financial Charges II.VI", "- Basic II.X". */
const ANNEXURE_REF = /^[ivx]{1,4}\.(?:[ivx]{1,5}|\d{1,2})$/;

export function tokens(s: string): string[] {
  return norm(s)
    .split(' ')
    // "Depreciation/Amortization/Impairment" lists three or more words; two ("Debt/Equity") is a ratio
    .flatMap((t) => (/^[a-z]+(?:\/[a-z]+){2,}$/.test(t) ? t.split('/') : [t]))
    .filter((t) => !ANNEXURE_REF.test(t))
    // "Generated/(Used)" leaves "generated/" once the brackets are dropped
    .map((t) => t.replace(/^[-./]+|[-./]+$/g, ''))
    .map((t) => SAME_WORD[t] ?? t)
    // a lone sign left by line arithmetic ("TOTAL ASSETS (A)+(B)") is not a word
    .filter((t) => t.length > 0 && !STOP.has(t) && !/^[+/]+$/.test(t));
}

/**
 * Similarity between a table label and a target phrase, 0..1.
 * Rewards covering all target tokens; penalises extra label tokens lightly.
 */
export function labelScore(label: string, target: string): number {
  const a = tokens(label);
  const b = tokens(target);
  if (!a.length || !b.length) return 0;
  const na = norm(label);
  const nb = norm(target);
  if (na === nb) return 1;
  // distinct words, so a repeated word ("cash and cash equivalents") cannot push precision past 1
  const setA = new Set(a);
  const setB = new Set(b);
  let hit = 0;
  for (const t of setB) if (setA.has(t)) hit++;
  const recall = hit / setB.size;
  const precision = hit / setA.size;
  if (recall < 1) return recall * 0.6 * precision;
  return 0.7 + 0.3 * precision;
}

export interface LabelSpec {
  any: string[]; // phrases, best score wins
  not?: string[]; // reject when the label contains any of these (normalised substring)
  minScore?: number;
}

export function matchLabel(label: string, spec: LabelSpec): number {
  const nl = norm(label);
  if (spec.not && spec.not.some((n) => nl.includes(norm(n)))) return 0;
  let best = 0;
  for (const p of spec.any) best = Math.max(best, labelScore(label, p));
  // small tolerance: 0.7 + 0.3 * (1/3) is 0.7999... in floating point, not 0.8
  return best >= (spec.minScore ?? 0.85) - 1e-9 ? best : 0;
}

/** Split prose into sentences, keeping abbreviations common in offer documents intact. */
export function splitSentences(text: string): string[] {
  const protectedText = text
    .replace(/\s+/g, ' ')
    .replace(/\b(Ltd|Pvt|No|Rs|Co|Inc|Mr|Ms|Dr|i\.e|e\.g|viz|approx|vs|Sr|St)\./gi, (m) => m.replace('.', '<dot>'))
    .replace(/(\d)\.(\d)/g, '$1<dot>$2');
  const parts = protectedText.split(/(?<=[.!?])\s+(?=[A-Z“"(])/);
  return parts.map((p) => p.replace(/<dot>/g, '.').trim()).filter((p) => p.length > 0);
}

export function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1).trimEnd() + '…';
}

/** Collapse whitespace and fix hyphenation splits produced by PDF text extraction. */
export function cleanProse(s: string): string {
  return s
    .replace(/ /g, ' ')
    .replace(/(\w)- (\w)/g, '$1$2')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(And|Of|The|For|In|On|To|A|An)\b/g, (m) => m.toLowerCase())
    .replace(/^./, (m) => m.toUpperCase());
}

export function uniq<T>(xs: T[]): T[] {
  return Array.from(new Set(xs));
}

export function slug(s: string): string {
  return norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Join fragments as sentences: each ends with exactly one full stop (or the ? or ! it already
 * has), with a space between them. Empty fragments are dropped.
 */
export function sentences(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? '').trim())
    .filter((p) => p.length > 0)
    .map((p) => (/[!?]$/.test(p) ? p : `${p.replace(/[.;,:\s]+$/, '')}.`))
    .join(' ');
}

/** "1 value", "3 values". */
/** A phrase as it reads inside a sentence: a leading capital is lowered unless it starts an acronym ("OCR"). */
export function lcFirst(t: string): string {
  return /^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
