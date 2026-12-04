// Text normalisation, fuzzy label matching and sentence handling.

/** Lower-case, unify quotes/dashes, drop footnote marks and punctuation, collapse spaces. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[–—−]/g, '-')
    .replace(/&/g, ' and ')
    .replace(/[*#^$†‡§¶@~]/g, ' ')
    .replace(/\((\d|[ivx]+|[a-z])\)/g, ' ') // (1) (ii) (a) markers
    .replace(/[^a-z0-9%/+.\- ]+/g, ' ')
    .replace(/(^|\s)[-.]+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP = new Set(['the', 'of', 'a', 'an', 'for', 'and', 'to', 'in', 'on', 'from', 'by', 'as', 'at', 'with', 'our', 'its', 'year', 'period']);

export function tokens(s: string): string[] {
  return norm(s)
    .split(' ')
    .map((t) => t.replace(/^[-.]+|[-.]+$/g, ''))
    .filter((t) => t.length > 0 && !STOP.has(t));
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
  const setA = new Set(a);
  let hit = 0;
  for (const t of b) if (setA.has(t)) hit++;
  const recall = hit / b.length;
  const precision = hit / a.length;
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
  return best >= (spec.minScore ?? 0.85) ? best : 0;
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
